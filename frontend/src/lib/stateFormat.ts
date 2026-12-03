// Pure module (no panel imports): also loaded by the node tests in tests/.
import { isSoftware, type Software } from './software.ts';

/** This extension's own file in the server root: the manual override, install records and pinned plugins. */
export const STATE_FILE_NAME = '.mc-plugins-installer.json';
export const STATE_FILE_PATH = `/${STATE_FILE_NAME}`;
/** Larger files are ignored (the install list keeps it well below this). */
export const STATE_FILE_MAX_BYTES = 64 * 1024;

export interface SoftwareOverride {
  software: Software;
  minecraftVersion: string | null;
  loaderVersion: string | null;
}

export type RecordedSource = 'hangar' | 'spiget';

/** A jar installed from a source without hash lookup (Hangar or SpigotMC): recognised again by this record. */
export interface InstalledRecord {
  /** Source of the record; omitted in older files (which are always Hangar). */
  source?: RecordedSource;
  /** Jar name in `plugins/` (without `.disabled`). */
  file: string;
  /** Lowercase hex SHA-256 of the jar. */
  sha256: string;
  /** Source project id. */
  project: string;
  /** Source version id. */
  version: string;
}

export interface StateFile {
  override: SoftwareOverride | null;
  /** RFC 3339 time the override was set. */
  setAt: string | null;
  installed: InstalledRecord[];
  /** Lowercased jar filenames (or `source:id` project keys) whose updates should be ignored. */
  pinned: string[];
}

export type StateFileProblem = 'invalid' | 'too_large';

export const EMPTY_STATE: StateFile = { override: null, setAt: null, installed: [], pinned: [] };

const optionalString = (value: unknown, max = 64): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : null;

const HEX_64 = /^[0-9a-f]{64}$/;

function parseRecord(value: unknown): InstalledRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const file = optionalString(record.file, 255);
  const sha256 = optionalString(record.sha256)?.toLowerCase() ?? null;
  const project = optionalString(record.project);
  const version = optionalString(record.version);
  if (!file || !sha256 || !HEX_64.test(sha256) || !project || !version) return null;
  const rawSource = record.source;
  const source: RecordedSource | undefined =
    rawSource === undefined || rawSource === 'hangar' ? undefined : rawSource === 'spiget' ? 'spiget' : undefined;
  if (rawSource !== undefined && rawSource !== 'hangar' && rawSource !== 'spiget') return null;
  return source ? { source, file, sha256, project, version } : { file, sha256, project, version };
}

function parsePinned(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const pinned: string[] = [];
  for (const item of value) {
    const entry = optionalString(item, 255)?.toLowerCase();
    if (entry && !seen.has(entry)) {
      seen.add(entry);
      pinned.push(entry);
    }
  }
  return pinned;
}

/**
 * Reads the state file. An override with an unknown software id makes the whole override invalid (it is ignored and
 * reported); broken install records and invalid pinned entries are dropped one by one.
 */
export function parseStateFile(raw: string): { state: StateFile; problem: StateFileProblem | null } {
  if (raw.length > STATE_FILE_MAX_BYTES) return { state: EMPTY_STATE, problem: 'too_large' };

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { state: EMPTY_STATE, problem: 'invalid' };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { state: EMPTY_STATE, problem: 'invalid' };
  const data = json as Record<string, unknown>;

  let problem: StateFileProblem | null = null;
  let override: SoftwareOverride | null = null;
  if (data.override !== undefined && data.override !== null) {
    const value = data.override as Record<string, unknown>;
    if (typeof value === 'object' && isSoftware(value.software)) {
      override = {
        software: value.software,
        minecraftVersion: optionalString(value.minecraftVersion),
        loaderVersion: optionalString(value.loaderVersion),
      };
    } else {
      problem = 'invalid';
    }
  }

  const installed = Array.isArray(data.installed)
    ? data.installed.map(parseRecord).filter((record): record is InstalledRecord => record !== null)
    : [];

  const pinned = parsePinned(data.pinned);

  return {
    state: { override, setAt: override ? optionalString(data.setAt) : null, installed, pinned },
    problem,
  };
}

/** `null` when nothing is left to store (the file is then removed). */
export function serializeStateFile(state: StateFile): string | null {
  const pinned = state.pinned ?? [];
  if (!state.override && state.installed.length === 0 && pinned.length === 0) return null;
  const data: Record<string, unknown> = {};
  if (state.override) {
    data.override = state.override;
    data.setAt = state.setAt ?? new Date().toISOString();
  }
  if (state.installed.length > 0) data.installed = state.installed;
  if (pinned.length > 0) data.pinned = pinned;
  return `${JSON.stringify(data, null, 2)}\n`;
}

const sameFile = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Applies an atomic removal and/or addition to `installed` using case-insensitive jar name matching. */
export function applyInstalledChange(
  installed: readonly InstalledRecord[],
  change: { remove?: readonly string[]; add?: InstalledRecord | null },
): InstalledRecord[] {
  const remove = change.remove ?? [];
  const filtered = installed.filter(
    (entry) =>
      !remove.some((file) => sameFile(entry.file, file)) && (!change.add || !sameFile(entry.file, change.add.file)),
  );
  return change.add ? [...filtered, change.add] : filtered;
}

/** Whether a plugin matches any entry in `pinned` (by lowercased jar name or optional `source:id` key). */
export function isPluginPinned(pinned: readonly string[], jarName: string, projectKey?: string | null): boolean {
  if (pinned.length === 0) return false;
  const jar = jarName.trim().toLowerCase();
  const key = projectKey?.trim().toLowerCase() ?? null;
  return pinned.some((entry) => entry === jar || (key !== null && entry === key));
}

/** Adds or removes a normalized entry from `pinned` (preserving order and deduplicating). */
export function applyPinnedChange(pinned: readonly string[], entry: string, pin: boolean): string[] {
  const normalized = entry.trim().toLowerCase();
  if (!normalized) return [...pinned];
  const filtered = pinned.filter((item) => item !== normalized);
  return pin ? [...filtered, normalized] : filtered;
}

/** Moves a jar-filename pin entry when a pinned plugin is manually switched to a new jar filename. */
export function renamePinnedEntry(pinned: readonly string[], oldJarName: string, newJarName: string): string[] {
  const oldKey = oldJarName.trim().toLowerCase();
  const newKey = newJarName.trim().toLowerCase();
  if (!oldKey || !newKey || oldKey === newKey || !pinned.includes(oldKey)) return [...pinned];
  const next = pinned.filter((item) => item !== oldKey && item !== newKey);
  next.push(newKey);
  return next;
}
