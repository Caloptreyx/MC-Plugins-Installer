import { AxiosError } from 'axios';
import { axiosInstance, getHttpStatus } from '@/api/axios.ts';
import createDirectory from '@/api/server/files/createDirectory.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getFileUploadUrl from '@/api/server/files/getFileUploadUrl.ts';
import type { PluginLoader } from './loaders.ts';
import { fileFor, type PluginVersion, type VersionFile } from './catalog.ts';
import { DISABLED_SUFFIX, isAllowedDownload, isValidJarName, temporaryUploadName } from './fileRules.ts';
import { deleteInPlugins, type InstalledPlugin, PLUGINS_DIRECTORY, renameInPlugins } from './plugins.ts';
import { listDirectory } from './serverFiles.ts';
import { forgetInstalled, replacePinnedJar, updateInstalled } from './stateFile.ts';

// Installs run in the browser through the panel's own file routes (pull, rename, delete, upload); after every pull or
// upload this extension's backend verifies the new file (strict checksum for Modrinth/CurseForge/Hangar, or ZIP/JAR
// header check for SpigotMC) and undoes the install when verification fails.

export type InstallErrorKind =
  /** The version has no jar for this platform. */
  | 'noFile'
  /** No direct download (CurseForge "Manual download", Hangar/SpigotMC "External download"). */
  | 'notDownloadable'
  /** The file name or download host is not allowed. */
  | 'unsafeFile'
  /** The source gave no checksum, so the download can't be verified. */
  | 'noChecksum'
  /** Another file already has the target name. */
  | 'exists'
  /** The downloaded file failed verification (checksum mismatch or invalid jar); it was removed again. */
  | 'mismatch'
  /** Like `mismatch`, but the bad file could not be removed. */
  | 'mismatchLeft'
  /** The uploaded jar isn't the expected CurseForge file. */
  | 'uploadMismatch'
  /** Core's pull limit; `seconds` until the next pull is allowed. */
  | 'rateLimited'
  /** The new jar is in place, but the replaced one could not be deleted (two copies stop the plugin loading). */
  | 'oldNotRemoved'
  /** The new jar is in place, but the backup of the replaced one is left over. */
  | 'backupLeft'
  /** The switch failed and the old jar could not be put back from its backup. */
  | 'restoreFailed';

export class InstallError extends Error {
  readonly kind: InstallErrorKind;
  readonly file: string;
  readonly seconds: number;
  /** The underlying failure (e.g. the pull's HTTP error) when the install was rolled back. */
  readonly cause: unknown;

  constructor(kind: InstallErrorKind, file = '', options: { seconds?: number; cause?: unknown } = {}) {
    super(`${kind}${file ? `: ${file}` : ''}`);
    this.kind = kind;
    this.file = file;
    this.seconds = options.seconds ?? 0;
    this.cause = options.cause;
  }
}

type VerificationSpec =
  | { algorithm: 'sha1' | 'sha256' | 'sha512' | 'curseforge'; value: string }
  | { algorithm: 'jar'; value?: undefined };

interface VerifyResult {
  matches: boolean;
  sha256: string | null;
}

/** The strongest verification supported for `file`: strict checksum when published, or `jar` magic check for Spiget. */
function verificationSpec(source: PluginVersion['source'], file: VersionFile): VerificationSpec | null {
  if (file.hashes.sha512) return { algorithm: 'sha512', value: file.hashes.sha512 };
  if (file.hashes.sha256) return { algorithm: 'sha256', value: file.hashes.sha256 };
  if (file.fingerprint) return { algorithm: 'curseforge', value: file.fingerprint };
  if (file.hashes.sha1) return { algorithm: 'sha1', value: file.hashes.sha1 };
  if (source === 'spiget') return { algorithm: 'jar' };
  return null;
}

/** Asks this extension's backend whether `fileName` in `plugins/` passes checksum or JAR verification. */
async function verifyFile(uuid: string, fileName: string, spec: VerificationSpec): Promise<VerifyResult> {
  const { data } = await axiosInstance.post(`/api/client/servers/${uuid}/mcplugins/verify`, {
    file: fileName,
    algorithm: spec.algorithm,
    expected: spec.value,
  });
  return {
    matches: data.matches === true,
    sha256: typeof data.sha256 === 'string' ? data.sha256.toLowerCase() : null,
  };
}

function rateLimitSeconds(error: unknown): number | null {
  if (getHttpStatus(error) !== 429) return null;
  const header = error instanceof AxiosError ? Number(error.response?.headers?.['retry-after']) : Number.NaN;
  return Number.isFinite(header) && header > 0 ? header : 60;
}

/** Rewrites core's 429 as an `InstallError` with the wait time; other errors pass through. */
function asRateLimit(error: unknown): unknown {
  const seconds = rateLimitSeconds(error);
  return seconds === null ? error : new InstallError('rateLimited', '', { seconds, cause: error });
}

async function pull(uuid: string, url: string, name: string) {
  try {
    await axiosInstance.post(`/api/client/servers/${uuid}/files/pull`, {
      root: PLUGINS_DIRECTORY,
      url,
      name,
      foreground: true,
    });
  } catch (error) {
    throw asRateLimit(error);
  }
}

async function ensurePluginsDirectory(uuid: string): Promise<string[]> {
  const entries = await listDirectory(uuid, PLUGINS_DIRECTORY);
  if (entries === null) {
    await createDirectory(uuid, '/', PLUGINS_DIRECTORY.slice(1));
    return [];
  }
  return entries.map((entry) => entry.name);
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Puts a new jar at `target` with `put` (which leaves either a verified file or nothing), replacing `replacing`:
 * - same name: the old jar is renamed to `<name>.backup` first and restored when `put` fails;
 * - other name: the old jar is deleted only after the new one is verified, and a failed delete is reported by name.
 */
async function placeSafely(
  uuid: string,
  target: string,
  replacing: InstalledPlugin | null,
  existing: string[],
  put: (target: string) => Promise<void>,
) {
  const taken = (name: string) => existing.some((entry) => sameName(entry, name));

  if (replacing && sameName(replacing.fileName, target)) {
    const backup = `${replacing.fileName}.backup`;
    if (taken(backup)) throw new InstallError('exists', backup);
    await renameInPlugins(uuid, replacing.fileName, backup);
    try {
      await put(replacing.fileName);
    } catch (error) {
      try {
        await renameInPlugins(uuid, backup, replacing.fileName);
      } catch {
        throw new InstallError('restoreFailed', backup, { cause: error });
      }
      throw error;
    }
    await deleteInPlugins(uuid, backup).catch(() => {
      throw new InstallError('backupLeft', backup);
    });
    return;
  }

  if (taken(target)) throw new InstallError('exists', target);
  await put(target);
  if (replacing) {
    await deleteInPlugins(uuid, replacing.fileName).catch(() => {
      throw new InstallError('oldNotRemoved', replacing.fileName);
    });
  }
}

/** Removes a file that failed verification; `false` when it couldn't be removed. */
const discard = (uuid: string, name: string) =>
  deleteFiles(uuid, PLUGINS_DIRECTORY, [name]).then(
    ({ deleted }) => deleted > 0,
    () => false,
  );

function targetName(file: VersionFile, replacing: InstalledPlugin | null) {
  return replacing && !replacing.enabled ? `${file.filename}${DISABLED_SUFFIX}` : file.filename;
}

/** After a Hangar or Spiget install (or replacing one), atomically update install records & keep pins aligned. */
async function rememberRecordedInstall(
  uuid: string,
  version: PluginVersion,
  file: VersionFile,
  replacing: InstalledPlugin | null,
  verifiedSha256: string | null,
) {
  try {
    const remove = replacing?.record ? [replacing.record.file] : [];
    const sha256 = file.hashes.sha256 ?? verifiedSha256;
    const add =
      (version.source === 'hangar' || version.source === 'spiget') && sha256
        ? {
            ...(version.source === 'spiget' ? { source: 'spiget' as const } : {}),
            file: file.filename,
            sha256,
            project: version.projectId,
            version: version.id,
          }
        : null;
    if (remove.length > 0 || add) {
      await updateInstalled(uuid, { remove, add });
    }
    if (replacing && replacing.jarName.toLowerCase() !== file.filename.toLowerCase()) {
      await replacePinnedJar(uuid, replacing.jarName, file.filename);
    }
  } catch {
    // Without the record the jar still works; it just shows as unidentified.
  }
}

/** The installable file of `version` for `loader`, or the reason it can't be installed. */
function installableFile(version: PluginVersion, loader: PluginLoader | null): VersionFile {
  const file = fileFor(version, loader);
  if (!file) throw new InstallError('noFile');
  if (!file.url) throw new InstallError('notDownloadable', file.filename);
  if (!isValidJarName(file.filename) || !isAllowedDownload(version.source, file.url)) {
    throw new InstallError('unsafeFile', file.filename);
  }
  return file;
}

const isPartialInstallError = (error: unknown) =>
  error instanceof InstallError && (error.kind === 'oldNotRemoved' || error.kind === 'backupLeft');

/**
 * Downloads `version` into the plugins folder, verifies it and, when `replacing` is given (update, switch version),
 * swaps it for the old jar, keeping the old jar's enabled/disabled state. Returns the new file name.
 */
export async function installPluginVersion(
  uuid: string,
  version: PluginVersion,
  loader: PluginLoader | null,
  replacing: InstalledPlugin | null,
): Promise<string> {
  const file = installableFile(version, loader);
  const spec = verificationSpec(version.source, file);
  if (!spec) throw new InstallError('noChecksum', file.filename);
  const url = file.url!;

  const existing = await ensurePluginsDirectory(uuid);
  const target = targetName(file, replacing);
  let verifiedSha256: string | null = null;

  try {
    await placeSafely(uuid, target, replacing, existing, async (name) => {
      await pull(uuid, url, name);
      let result: VerifyResult;
      try {
        result = await verifyFile(uuid, name, spec);
      } catch (error) {
        await discard(uuid, name);
        throw asRateLimit(error);
      }
      if (!result.matches) {
        throw new InstallError((await discard(uuid, name)) ? 'mismatch' : 'mismatchLeft', name);
      }
      verifiedSha256 = result.sha256;
    });
  } catch (error) {
    if (isPartialInstallError(error)) {
      await rememberRecordedInstall(uuid, version, file, replacing, verifiedSha256);
    }
    throw error;
  }

  await rememberRecordedInstall(uuid, version, file, replacing, verifiedSha256);
  return target;
}

/**
 * Installs a jar the user downloaded from CurseForge themselves: it is uploaded under a temporary name, its CurseForge
 * fingerprint is checked against the expected file, and only then renamed into place.
 */
export async function installUploadedJar(
  uuid: string,
  version: PluginVersion,
  upload: File,
  replacing: InstalledPlugin | null,
): Promise<string> {
  const file = version.file;
  if (!file || !isValidJarName(file.filename)) throw new InstallError('noFile');
  const spec: VerificationSpec | null = file.fingerprint
    ? { algorithm: 'curseforge', value: file.fingerprint }
    : file.hashes.sha1
      ? { algorithm: 'sha1', value: file.hashes.sha1 }
      : null;
  if (!spec) throw new InstallError('noChecksum', file.filename);

  const existing = await ensurePluginsDirectory(uuid);
  const temporary = temporaryUploadName();

  const { url } = await getFileUploadUrl(uuid, PLUGINS_DIRECTORY);
  const form = new FormData();
  form.append('files', upload, temporary);
  await axiosInstance.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' } });

  let result: VerifyResult;
  try {
    result = await verifyFile(uuid, temporary, spec);
  } catch (error) {
    await discard(uuid, temporary);
    throw asRateLimit(error);
  }
  if (!result.matches) {
    await discard(uuid, temporary);
    throw new InstallError('uploadMismatch', upload.name);
  }

  const cleanupReplacedRecord = async () => {
    if (replacing?.record) {
      await forgetInstalled(uuid, [replacing.record.file]).catch(() => undefined);
    }
    if (replacing && replacing.jarName.toLowerCase() !== file.filename.toLowerCase()) {
      await replacePinnedJar(uuid, replacing.jarName, file.filename).catch(() => undefined);
    }
  };

  const target = targetName(file, replacing);
  try {
    await placeSafely(uuid, target, replacing, existing, (name) => renameInPlugins(uuid, temporary, name));
  } catch (error) {
    if (isPartialInstallError(error)) {
      await cleanupReplacedRecord();
    } else {
      await discard(uuid, temporary);
    }
    throw error;
  }
  await cleanupReplacedRecord();
  return target;
}

export interface JarUploadResult {
  uploaded: string[];
  invalid: string[];
  failed: { file: string; error: unknown }[];
}

/**
 * Validates and uploads one or more `.jar` files directly into `/plugins` via Wings upload URL.
 * Invalid filenames are rejected client-side via `isValidJarName`.
 */
export async function uploadPluginJars(uuid: string, files: readonly File[]): Promise<JarUploadResult> {
  const uploaded: string[] = [];
  const invalid: string[] = [];
  const failed: { file: string; error: unknown }[] = [];

  const validFiles: File[] = [];
  for (const file of files) {
    if (!isValidJarName(file.name)) {
      invalid.push(file.name);
    } else {
      validFiles.push(file);
    }
  }
  if (validFiles.length === 0) return { uploaded, invalid, failed };

  await ensurePluginsDirectory(uuid);
  const { url } = await getFileUploadUrl(uuid, PLUGINS_DIRECTORY);

  for (const file of validFiles) {
    try {
      const form = new FormData();
      form.append('files', file, file.name);
      await axiosInstance.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' } });
      uploaded.push(file.name);
    } catch (error) {
      failed.push({ file: file.name, error });
    }
  }

  return { uploaded, invalid, failed };
}
