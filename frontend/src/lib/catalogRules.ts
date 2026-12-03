// Pure module (no panel imports): also loaded by the node tests in tests/.
import { isProxyLoader, type PluginLoader, runsOn } from './loaders.ts';

/** Where a plugin is published. Modrinth, Hangar and SpigotMC are always available; CurseForge needs an admin-set API key. */
export type PluginSource = 'modrinth' | 'curseforge' | 'hangar' | 'spiget';

export const PLUGIN_SOURCES: PluginSource[] = ['modrinth', 'curseforge', 'hangar', 'spiget'];

export const SOURCE_LABELS: Record<PluginSource, string> = {
  modrinth: 'Modrinth',
  curseforge: 'CurseForge',
  hangar: 'Hangar',
  spiget: 'SpigotMC',
};

export const isPluginSource = (value: string | null | undefined): value is PluginSource =>
  value === 'modrinth' || value === 'curseforge' || value === 'hangar' || value === 'spiget';

export type VersionChannel = 'release' | 'beta' | 'alpha';

export type SearchSort = 'relevance' | 'downloads' | 'follows' | 'newest' | 'updated';

export interface PluginSummary {
  source: PluginSource;
  id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  iconUrl: string | null;
  downloads: number;
  /** Modrinth followers, CurseForge thumbs-up, Hangar stars or SpigotMC likes. */
  follows: number;
  /** Display names of content categories. */
  categories: string[];
  updated: string | null;
  /** The plugin's page on its source site. */
  url: string;
  /** Plugin loaders the plugin is published for (Modrinth ids). */
  loaders: string[];
  /** Minecraft releases the plugin supports, newest first. */
  gameVersions: string[];
}

export interface PluginProject extends PluginSummary {
  body: string;
  /** Modrinth and Hangar write Markdown, CurseForge and SpigotMC HTML. */
  bodyFormat: 'markdown' | 'html';
  license: string | null;
  links: { label: string; url: string }[];
}

export interface FileHashes {
  sha1?: string;
  sha256?: string;
  sha512?: string;
}

export interface VersionFile {
  /** Direct download from an allow-listed host; `null` when the file can't be installed from here. */
  url: string | null;
  /** Versions hosted elsewhere ("External download"): only a link for the user. */
  externalUrl: string | null;
  filename: string;
  size: number;
  hashes: FileHashes;
  /** CurseForge (murmur2) fingerprint as a decimal string. */
  fingerprint: string | null;
}

/** Hangar platforms that have their own download per version. */
export type HangarPlatform = 'paper' | 'velocity' | 'waterfall';

export type DependencyKind = 'required' | 'optional' | 'incompatible';

export interface VersionDependency {
  /** Project id on the same source; `null` when the dependency lives elsewhere (Hangar external links). */
  projectId: string | null;
  /** Name when the source gives one (Hangar). */
  name: string | null;
  kind: DependencyKind;
  externalUrl: string | null;
  /** Hangar dependencies apply to one platform. */
  platform: HangarPlatform | null;
}

export interface PluginVersion {
  source: PluginSource;
  id: string;
  projectId: string;
  name: string;
  versionNumber: string;
  channel: VersionChannel;
  loaders: string[];
  gameVersions: string[];
  downloads: number;
  published: string;
  /** Release notes when already provided by the source (Modrinth, Hangar, Spiget); CurseForge loads on demand. */
  changelog?: string | null;
  changelogFormat?: 'markdown' | 'html';
  /** The jar this version installs (Hangar: the Paper one, else the first platform), `null` when it has none. */
  file: VersionFile | null;
  /** Hangar: one file per platform. */
  platformFiles: Partial<Record<HangarPlatform, VersionFile>> | null;
  dependencies: VersionDependency[];
}

export interface CategoryOption {
  id: string;
  name: string;
}

export interface SearchParams {
  query: string;
  /** The server platform to match; its compatible loaders are searched (Modrinth) or its platform (Hangar). */
  loader: PluginLoader | null;
  gameVersion: string | null;
  category: string | null;
  sort: SearchSort;
  page: number;
  perPage: number;
}

/** Stable key of a project across sources. */
export const projectKey = (source: PluginSource, id: string) => `${source}:${id}`;

/** The Hangar platform whose download runs on `loader` (`null`: Hangar has nothing for it). */
export function hangarPlatformFor(loader: PluginLoader | null): HangarPlatform | null {
  switch (loader) {
    case null:
    case 'paper':
    case 'purpur':
    case 'folia':
      return 'paper';
    case 'velocity':
      return 'velocity';
    case 'waterfall':
    case 'bungeecord':
      return 'waterfall';
    default:
      return null;
  }
}

/** Whether SpigotMC (Spiget) resources can target `loader` (Bukkit/Spigot/Paper/Folia/BungeeCord/Waterfall). */
export function spigetSupportsLoader(loader: PluginLoader | null): boolean {
  switch (loader) {
    case null:
    case 'paper':
    case 'purpur':
    case 'spigot':
    case 'bukkit':
    case 'folia':
    case 'bungeecord':
    case 'waterfall':
      return true;
    default:
      return false;
  }
}

/** The file of `version` to install on a server running `loader`. */
export function fileFor(version: PluginVersion, loader: PluginLoader | null): VersionFile | null {
  if (!version.platformFiles) return version.file;
  const platform = hangarPlatformFor(loader);
  return platform ? (version.platformFiles[platform] ?? null) : null;
}

/** How a version's file can be installed: directly, by uploading it ("Manual download"), only via a link, or not at all. */
export type FileAvailability = 'download' | 'manual' | 'external' | 'none';

export function fileAvailability(source: PluginSource, file: VersionFile | null): FileAvailability {
  if (!file) return 'none';
  if (file.url) return 'download';
  if (file.externalUrl) return 'external';
  // CurseForge files whose authors disallow third-party downloads can still be uploaded by hand.
  return source === 'curseforge' && file.fingerprint ? 'manual' : 'none';
}

/**
 * Whether `supported` includes `targetVersion`. SpigotMC's `testedVersions` dropdown lists `major.minor` (e.g. `1.21`)
 * rather than patch releases (`1.21.4`), so Spiget also matches the `major.minor` prefix and empty lists.
 */
export function matchesGameVersion(source: PluginSource, supported: readonly string[], targetVersion: string): boolean {
  if (supported.includes(targetVersion)) return true;
  if (source !== 'spiget') return false;
  if (supported.length === 0) return true;
  const parts = targetVersion.split('.');
  if (parts.length >= 2) {
    const majorMinor = `${parts[0]}.${parts[1]}`;
    if (supported.includes(majorMinor)) return true;
  }
  return false;
}

/** Versions that run on `loader` (when known) and list `gameVersion` (when given and not a proxy). */
export const compatibleVersions = (
  versions: PluginVersion[],
  loader: PluginLoader | null,
  gameVersion: string | null,
) =>
  versions.filter(
    (version) =>
      (!loader || runsOn(version.loaders, loader)) &&
      (!gameVersion ||
        (loader !== null && isProxyLoader(loader)) ||
        matchesGameVersion(version.source, version.gameVersions, gameVersion)),
  );

/** The newest installable release among `candidates` (newest first), then the newest installable pre-release, then the newest. */
export function preferredVersion(candidates: PluginVersion[], loader: PluginLoader | null) {
  const installable = candidates.filter(
    (version) => fileAvailability(version.source, fileFor(version, loader)) === 'download',
  );
  return installable.find((version) => version.channel === 'release') ?? installable[0] ?? candidates[0] ?? null;
}

/** Extracts the leading semantic major version number (e.g. `v2.1.0` -> 2, `worldedit-7.3.0` -> 7). */
export function extractMajorVersion(version: string | null | undefined): number | null {
  if (!version) return null;
  const trimmed = version.trim();
  const match = /(?:^|[^0-9])v?(\d+)\.\d+/.exec(trimmed);
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(major) ? major : null;
}

/** Whether updating from `fromVersion` to `toVersion` crosses a major version boundary (e.g. `1.x` -> `2.x`). */
export function isMajorVersionJump(
  fromVersion: string | null | undefined,
  toVersion: string | null | undefined,
): boolean {
  const fromMajor = extractMajorVersion(fromVersion);
  const toMajor = extractMajorVersion(toVersion);
  return fromMajor !== null && toMajor !== null && toMajor > fromMajor;
}
