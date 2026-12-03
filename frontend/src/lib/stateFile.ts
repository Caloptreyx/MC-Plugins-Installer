import { getHttpStatus } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import statFiles from '@/api/server/files/statFiles.ts';
import {
  applyInstalledChange,
  applyPinnedChange,
  EMPTY_STATE,
  type InstalledRecord,
  parseStateFile,
  renamePinnedEntry,
  serializeStateFile,
  STATE_FILE_MAX_BYTES,
  STATE_FILE_NAME,
  STATE_FILE_PATH,
  type SoftwareOverride,
  type StateFile,
  type StateFileProblem,
} from './stateFormat.ts';

export interface StateFileRead {
  state: StateFile;
  /** Whether the file exists. */
  present: boolean;
  problem: StateFileProblem | null;
}

/** Per-server promise queue serializing read-modify-write operations on `.mc-plugins-installer.json`. */
const writeQueues = new Map<string, Promise<void>>();

function serializeWrite<T>(uuid: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(uuid) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  writeQueues.set(uuid, tail);
  void tail.finally(() => {
    if (writeQueues.get(uuid) === tail) writeQueues.delete(uuid);
  });
  return run;
}

/** Reads `/.mc-plugins-installer.json` (needs `files.read-content`); checks file size before downloading. */
export async function readStateFile(uuid: string): Promise<StateFileRead> {
  try {
    const entries = await statFiles(uuid, '/', [STATE_FILE_NAME]);
    const entry = entries.find((item) => item.name === STATE_FILE_NAME) ?? entries[0];
    if (!entry) return { state: EMPTY_STATE, present: false, problem: null };
    if (entry.directory || !entry.file) return { state: EMPTY_STATE, present: true, problem: 'invalid' };
    if (entry.size > STATE_FILE_MAX_BYTES) return { state: EMPTY_STATE, present: true, problem: 'too_large' };
  } catch (error) {
    const status = getHttpStatus(error);
    if (status === 404) return { state: EMPTY_STATE, present: false, problem: null };
    // Older Wings versions without /files/stat fall through to getFileContent below.
    if (status !== 405 && status !== 501) throw error;
  }

  let blob: Blob;
  try {
    blob = await getFileContent(uuid, STATE_FILE_PATH);
  } catch (error) {
    if (getHttpStatus(error) === 404) return { state: EMPTY_STATE, present: false, problem: null };
    throw error;
  }
  if (blob.size > STATE_FILE_MAX_BYTES) return { state: EMPTY_STATE, present: true, problem: 'too_large' };
  return { ...parseStateFile(await blob.text()), present: true };
}

async function writeStateFile(uuid: string, state: StateFile) {
  const content = serializeStateFile(state);
  if (content === null) {
    await deleteFiles(uuid, '/', [STATE_FILE_NAME]).catch((error) => {
      if (getHttpStatus(error) !== 404) throw error;
    });
  } else {
    await saveFileContent(uuid, STATE_FILE_PATH, content);
  }
}

/** Saves (or with `null` clears) the manual server software override, keeping install records and pins. */
export function saveOverride(uuid: string, override: SoftwareOverride | null) {
  return serializeWrite(uuid, async () => {
    const { state } = await readStateFile(uuid);
    await writeStateFile(uuid, {
      ...state,
      override,
      setAt: override ? new Date().toISOString() : null,
    });
  });
}

/**
 * Atomically removes and/or records Hangar/Spiget install entries in one serialized read-modify-write.
 * Refuses to overwrite a corrupt or oversized state file so automatic background writes never discard user data.
 */
export function updateInstalled(uuid: string, change: { remove?: readonly string[]; add?: InstalledRecord | null }) {
  return serializeWrite(uuid, async () => {
    const { state, problem } = await readStateFile(uuid);
    if (problem !== null) return;
    const installed = applyInstalledChange(state.installed, change);
    const unchanged =
      installed.length === state.installed.length &&
      installed.every(
        (entry, index) =>
          (entry.source ?? 'hangar') === (state.installed[index]?.source ?? 'hangar') &&
          entry.file === state.installed[index]?.file &&
          entry.sha256 === state.installed[index]?.sha256 &&
          entry.project === state.installed[index]?.project &&
          entry.version === state.installed[index]?.version,
      );
    if (!unchanged) await writeStateFile(uuid, { ...state, installed });
  });
}

/** Remembers a Hangar or Spiget install (replacing any record for the same jar name, case-insensitively). */
export function recordInstalled(uuid: string, record: InstalledRecord) {
  return updateInstalled(uuid, { add: record });
}

/** Drops the records of jars that were removed or replaced (case-insensitively). */
export function forgetInstalled(uuid: string, files: string[]) {
  if (files.length === 0) return Promise.resolve();
  return updateInstalled(uuid, { remove: files });
}

/** Pins or unpins a plugin jar (or `source:id` key) in `.mc-plugins-installer.json`. */
export function setPluginPinned(uuid: string, entry: string, pin: boolean) {
  return serializeWrite(uuid, async () => {
    const { state, problem } = await readStateFile(uuid);
    if (problem !== null) return;
    const pinned = applyPinnedChange(state.pinned, entry, pin);
    const unchanged =
      pinned.length === state.pinned.length && pinned.every((item, index) => item === state.pinned[index]);
    if (!unchanged) await writeStateFile(uuid, { ...state, pinned });
  });
}

/** Updates a pinned jar filename when a pinned plugin is manually switched to a differently-named jar. */
export function replacePinnedJar(uuid: string, oldJarName: string, newJarName: string) {
  return serializeWrite(uuid, async () => {
    const { state, problem } = await readStateFile(uuid);
    if (problem !== null) return;
    const pinned = renamePinnedEntry(state.pinned, oldJarName, newJarName);
    const unchanged =
      pinned.length === state.pinned.length && pinned.every((item, index) => item === state.pinned[index]);
    if (!unchanged) await writeStateFile(uuid, { ...state, pinned });
  });
}
