// Pure module (no panel imports): also loaded by the node tests in tests/.
import {
  fileAvailability,
  fileFor,
  matchesGameVersion,
  type PluginVersion,
  type VersionChannel,
} from './catalogRules.ts';
import { isProxyLoader, type PluginLoader, runsOn } from './loaders.ts';

export interface UpdateTarget {
  loader: PluginLoader;
  /** `null` on proxies or when the Minecraft version is unknown: any version. */
  gameVersion: string | null;
  channels: VersionChannel[];
}

export const isNewer = (candidate: PluginVersion, current: PluginVersion) =>
  candidate.id !== current.id && Date.parse(candidate.published) > Date.parse(current.published);

/**
 * The newest candidate that runs on the target, has a usable download/manual/external file (not `'none'`), and is
 * newer than `current` (or, when `current` is `null` because an installed Hangar/Spiget version fell off the newest
 * fetched versions, any matching candidate whose id differs from `installedVersionId`).
 */
export function newestCandidate(
  current: PluginVersion | null,
  candidates: PluginVersion[],
  target: UpdateTarget,
  installedVersionId?: string | null,
): PluginVersion | null {
  const checkGameVersion = !!target.gameVersion && !isProxyLoader(target.loader);
  return (
    candidates
      .filter(
        (candidate) =>
          target.channels.includes(candidate.channel) &&
          runsOn(candidate.loaders, target.loader) &&
          (!checkGameVersion || matchesGameVersion(candidate.source, candidate.gameVersions, target.gameVersion!)) &&
          fileAvailability(candidate.source, fileFor(candidate, target.loader)) !== 'none' &&
          (current ? isNewer(candidate, current) : candidate.id !== installedVersionId),
      )
      .sort((a, b) => Date.parse(b.published) - Date.parse(a.published))[0] ?? null
  );
}
