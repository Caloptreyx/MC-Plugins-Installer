// Pure module (no panel imports): also loaded by the node tests in tests/.
import { isPluginSource, type PluginSource } from './catalogRules.ts';

const SIMPLE_ID = /^[a-z0-9_.-]+$/;
const HANGAR_ID = /^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)?$/;
const MAX_ID_LEN = 128;

export interface PolicyEntry {
  source: PluginSource;
  id: string;
}

/** Validates and parses a `source:id` admin policy entry (case-insensitive). */
export function parsePolicyEntry(raw: string): PolicyEntry | null {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(':');
  if (colon <= 0) return null;
  const source = trimmed.slice(0, colon).trim().toLowerCase();
  const id = trimmed
    .slice(colon + 1)
    .trim()
    .toLowerCase();
  if (!isPluginSource(source)) return null;
  if (!id || id.length > MAX_ID_LEN) return null;
  const pattern = source === 'hangar' ? HANGAR_ID : SIMPLE_ID;
  if (!pattern.test(id)) return null;
  return { source, id };
}

/** Normalizes a policy entry into canonical lowercase `source:id` format, or `null` if invalid. */
export function normalizePolicyEntry(raw: string): string | null {
  const parsed = parsePolicyEntry(raw);
  return parsed ? `${parsed.source}:${parsed.id}` : null;
}

export interface PolicyProjectRef {
  source: PluginSource;
  id: string;
  slug?: string | null;
  author?: string | null;
}

/**
 * Whether `project` is matched by any normalized entry in `blockedProjects`
 * (checks `source:id`, `source:slug`, and for Hangar also `hangar:author/slug`).
 */
export function isProjectBlocked(blockedProjects: readonly string[], project: PolicyProjectRef): boolean {
  if (blockedProjects.length === 0) return false;
  const keys = new Set<string>([`${project.source}:${project.id.toLowerCase()}`]);
  if (project.slug) {
    keys.add(`${project.source}:${project.slug.toLowerCase()}`);
    if (project.source === 'hangar' && project.author) {
      keys.add(`hangar:${project.author.toLowerCase()}/${project.slug.toLowerCase()}`);
    }
  }
  return blockedProjects.some((entry) => keys.has(entry.trim().toLowerCase()));
}
