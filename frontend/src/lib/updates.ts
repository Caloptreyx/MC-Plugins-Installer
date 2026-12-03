import type { InstalledPlugin } from './plugins.ts';
import { fileAvailability, fileFor, type PluginSource, type PluginVersion, projectKey } from './catalog.ts';
import { compatibleLoaders } from './loaders.ts';
import { latestVersions } from './modrinth.ts';
import { isPluginPinned } from './stateFormat.ts';
import { isNewer, newestCandidate, type UpdateTarget } from './updates-core.ts';

export type { UpdateTarget } from './updates-core.ts';

export interface UpdateCheckResult {
  updates: Map<string, PluginVersion>;
  /** Providers that failed to respond during the update check. */
  failedSources: PluginSource[];
}

/**
 * Newer versions of identified, unpinned plugins, keyed by file name: Modrinth through its update lookup by SHA-1,
 * CurseForge from the fingerprint match's latest files, Hangar and Spiget from the project's versions. A provider
 * outage does not abort checks for the other providers.
 */
export async function findUpdates(
  plugins: InstalledPlugin[],
  target: UpdateTarget,
  pinned: readonly string[] = [],
): Promise<UpdateCheckResult> {
  const updates = new Map<string, PluginVersion>();
  const failedSources: PluginSource[] = [];

  const eligible = plugins.filter((plugin) => {
    const key = plugin.project ? projectKey(plugin.project.source, plugin.project.id) : null;
    return !isPluginPinned(pinned, plugin.jarName, key);
  });

  const modrinth = eligible.filter((plugin) => plugin.version?.source === 'modrinth' && plugin.sha1);
  if (modrinth.length > 0) {
    try {
      const latest = await latestVersions(
        modrinth.map((plugin) => plugin.sha1!),
        compatibleLoaders(target.loader),
        target.gameVersion ? [target.gameVersion] : [],
        target.channels,
      );
      for (const plugin of modrinth) {
        const candidate = latest.get(plugin.sha1!);
        if (
          candidate &&
          fileAvailability(candidate.source, fileFor(candidate, target.loader)) !== 'none' &&
          isNewer(candidate, plugin.version!)
        ) {
          updates.set(plugin.fileName, candidate);
        }
      }
    } catch {
      failedSources.push('modrinth');
    }
  }

  for (const plugin of eligible) {
    if (!plugin.latestFiles) continue;
    const source = plugin.version?.source ?? plugin.project?.source;
    if (!source || source === 'modrinth') continue;
    // Hangar/Spiget plugins whose installed version is older than the fetched window have `plugin.version === null`
    // while `plugin.record` still holds the installed version id.
    if (!plugin.version && !((source === 'hangar' || source === 'spiget') && plugin.record)) continue;
    const candidate = newestCandidate(plugin.version, plugin.latestFiles, target, plugin.record?.version);
    if (candidate) updates.set(plugin.fileName, candidate);
  }

  return { updates, failedSources };
}
