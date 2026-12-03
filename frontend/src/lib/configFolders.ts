// Pure module (no panel imports): also loaded by the node tests in tests/.

/** Strips `.jar` and common trailing version/platform suffixes from a plugin jar filename. */
export function jarStem(jarName: string): string {
  const withoutExt = jarName.replace(/\.jar$/i, '');
  // Strip trailing platform/version tags like `-Bukkit-5.4.1`, `-1.20.4`, `_v2.3`, `-Paper-3.0-SNAPSHOT`.
  return withoutExt
    .replace(
      /[-_ ](?:v?\d[\d.a-zA-Z+-]*|bukkit|spigot|paper|purpur|folia|velocity|bungee(?:cord)?|waterfall|universal|mc[\d.]+).*$/i,
      '',
    )
    .trim();
}

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface ConfigFolderCandidate {
  jarName: string;
  project?: {
    title: string;
    slug: string;
  } | null;
}

/**
 * Matches an installed plugin to a subdirectory inside `plugins/` (case-insensitive exact match first, then
 * alphanumeric normalized match on title, slug, raw jar stem, and stripped jar stem).
 */
export function matchConfigFolder(plugin: ConfigFolderCandidate, directories: readonly string[]): string | null {
  if (directories.length === 0) return null;

  const rawStem = plugin.jarName.replace(/\.jar$/i, '').trim();
  const strippedStem = jarStem(plugin.jarName);

  const candidates = [plugin.project?.title, plugin.project?.slug, rawStem, strippedStem].filter(
    (value): value is string => !!value && value.trim().length > 0,
  );

  // Pass 1: case-insensitive exact name match.
  for (const candidate of candidates) {
    const lower = candidate.trim().toLowerCase();
    const match = directories.find((dir) => dir.toLowerCase() === lower);
    if (match) return match;
  }

  // Pass 2: alphanumeric normalized match (e.g. `LuckPerms` <-> `luck-perms`, `EssentialsX` <-> `EssentialsX`).
  for (const candidate of candidates) {
    const norm = normalize(candidate);
    if (norm.length < 2) continue;
    const match = directories.find((dir) => normalize(dir) === norm);
    if (match) return match;
  }

  // Pass 3: prefix match for well-known naming patterns (e.g. `EssentialsX` jar/project -> `Essentials` folder).
  const dirNorms = directories.map((dir) => ({ dir, norm: normalize(dir) })).filter((entry) => entry.norm.length >= 4);
  for (const candidate of candidates) {
    const norm = normalize(candidate);
    if (norm.length < 5) continue;
    const match = dirNorms.find(({ norm: dirNorm }) => norm === `${dirNorm}x` || norm.startsWith(`${dirNorm}bukkit`));
    if (match) return match.dir;
  }

  return null;
}
