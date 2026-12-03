import type { PluginLoader } from './loaders.ts';
// Pure module (no panel imports): also loaded by the node tests in tests/.
import { hangarPlatformFor, type PluginSource, type PluginVersion, projectKey } from './catalogRules.ts';
import { jarStem } from './configFolders.ts';

export interface DependencyCheckPlugin {
  fileName: string;
  jarName: string;
  enabled: boolean;
  version: PluginVersion | null;
  project: {
    source: PluginSource;
    id: string;
    slug: string;
    title: string;
  } | null;
}

export interface ResolvedDependencyMeta {
  title: string;
  slug: string;
  iconUrl: string | null;
}

export interface MissingDependency {
  source: PluginSource;
  projectId: string | null;
  name: string;
  slug: string | null;
  iconUrl: string | null;
  externalUrl: string | null;
  /** `'missing'` when absent from the server, `'disabled'` when installed on disk as `.jar.disabled`. */
  status: 'missing' | 'disabled';
  disabledPluginFileName: string | null;
}

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function pluginNormalizedNames(plugin: DependencyCheckPlugin): Set<string> {
  const names = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (!value) return;
    const norm = normalize(value);
    if (norm.length >= 2) names.add(norm);
  };
  add(plugin.project?.title);
  add(plugin.project?.slug);
  add(plugin.jarName.replace(/\.jar$/i, ''));
  add(jarStem(plugin.jarName));
  return names;
}

function matchesInstalledPlugin(
  plugin: DependencyCheckPlugin,
  source: PluginSource,
  projectId: string | null,
  candidateNames: readonly string[],
): boolean {
  if (projectId && plugin.project && plugin.project.source === source && plugin.project.id === projectId) {
    return true;
  }
  if (candidateNames.length === 0) return false;
  const installedNames = pluginNormalizedNames(plugin);
  for (const name of candidateNames) {
    const norm = normalize(name);
    if (norm.length >= 2 && installedNames.has(norm)) return true;
  }
  return false;
}

/**
 * Collects unique `(source, projectId)` pairs for required dependencies of enabled plugins whose `name` is not already
 * present on the dependency entry and that are not already satisfied by an exact `source:projectId` match.
 */
export function unresolvedDependencyRefs(
  plugins: readonly DependencyCheckPlugin[],
  loader: PluginLoader | null,
): { source: PluginSource; projectId: string }[] {
  const platform = hangarPlatformFor(loader);
  const enabledKeys = new Set(
    plugins
      .filter((plugin) => plugin.enabled && plugin.project)
      .map((plugin) => projectKey(plugin.project!.source, plugin.project!.id)),
  );

  const seen = new Set<string>();
  const refs: { source: PluginSource; projectId: string }[] = [];

  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.version) continue;
    for (const dep of plugin.version.dependencies) {
      if (dep.kind !== 'required') continue;
      if (dep.platform !== null && platform !== null && dep.platform !== platform) continue;
      if (!dep.projectId || dep.projectId === plugin.version.projectId) continue;
      const key = projectKey(plugin.version.source, dep.projectId);
      if (enabledKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      refs.push({ source: plugin.version.source, projectId: dep.projectId });
    }
  }
  return refs;
}

/**
 * Inspects installed **enabled** plugins' required dependencies against the server's currently installed plugins,
 * cross-matching by `(source, projectId)`, slug, title, and normalized jar stem.
 * Returns a map of `plugin.fileName -> MissingDependency[]` (only including plugins with >= 1 missing/disabled dep).
 */
export function findMissingDependencies(
  plugins: readonly DependencyCheckPlugin[],
  loader: PluginLoader | null,
  resolvedProjects?: ReadonlyMap<string, ResolvedDependencyMeta>,
): Map<string, MissingDependency[]> {
  const platform = hangarPlatformFor(loader);
  const enabledPlugins = plugins.filter((plugin) => plugin.enabled);
  const disabledPlugins = plugins.filter((plugin) => !plugin.enabled);
  const result = new Map<string, MissingDependency[]>();

  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.version || plugin.version.dependencies.length === 0) continue;

    const source = plugin.version.source;
    const seen = new Set<string>();
    const missing: MissingDependency[] = [];

    for (const dep of plugin.version.dependencies) {
      if (dep.kind !== 'required') continue;
      if (dep.platform !== null && platform !== null && dep.platform !== platform) continue;
      if (dep.projectId && dep.projectId === plugin.version.projectId) continue;

      const dedupKey = dep.projectId ? `id:${dep.projectId}` : `name:${dep.name?.trim().toLowerCase() ?? ''}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const resolved = dep.projectId ? resolvedProjects?.get(projectKey(source, dep.projectId)) : undefined;
      const candidateNames = [dep.name, resolved?.title, resolved?.slug].filter(
        (value): value is string => !!value && value.trim().length > 0,
      );

      if (enabledPlugins.some((other) => matchesInstalledPlugin(other, source, dep.projectId, candidateNames))) {
        continue;
      }

      const disabledMatch = disabledPlugins.find((other) =>
        matchesInstalledPlugin(other, source, dep.projectId, candidateNames),
      );

      const displayName = resolved?.title ?? dep.name ?? dep.projectId ?? 'Unknown dependency';
      missing.push({
        source,
        projectId: dep.projectId,
        name: displayName,
        slug: resolved?.slug ?? null,
        iconUrl: resolved?.iconUrl ?? null,
        externalUrl: dep.externalUrl,
        status: disabledMatch ? 'disabled' : 'missing',
        disabledPluginFileName: disabledMatch?.fileName ?? null,
      });
    }

    if (missing.length > 0) {
      result.set(plugin.fileName, missing);
    }
  }

  return result;
}
