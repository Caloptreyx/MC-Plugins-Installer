import { faArrowUpRightFromSquare, faCheck, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Group, Stack } from '@mantine/core';
import { useQueries } from '@tanstack/react-query';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { PluginLoader } from '../lib/loaders.ts';
import type { InstalledPlugin } from '../lib/plugins.ts';
import { getProject, hangarPlatformFor, type PluginSource, type PluginVersion, projectKey } from '../lib/catalog.ts';
import { safeHref } from '../lib/fileRules.ts';
import { pluginQueryKeys } from '../lib/queries.ts';
import { useExtTranslations } from '../translations.ts';

export interface DependencyRow {
  /** `null` for dependencies outside the source (Hangar external links). */
  projectId: string | null;
  name: string;
  kind: 'required' | 'incompatible';
  /** Installed and enabled. */
  installed: boolean;
  /** Installed on disk, but `.disabled` (not active). */
  disabled: boolean;
  externalUrl: string | null;
}

/**
 * Required and incompatible dependencies of `version` on `loader` (Hangar lists them per platform), deduplicated and
 * excluding self-dependencies, with their names and active/disabled install status.
 */
export function useDependencies(
  source: PluginSource,
  version: PluginVersion | null,
  loader: PluginLoader | null,
  byProject: Map<string, InstalledPlugin>,
): DependencyRow[] {
  const uuid = useServerStore((state) => state.server.uuid);
  const platform = hangarPlatformFor(loader);

  const seen = new Set<string>();
  const dependencies = (version?.dependencies ?? []).filter((dependency) => {
    if (dependency.kind === 'optional') return false;
    if (dependency.platform !== null && dependency.platform !== platform) return false;
    if (dependency.projectId && version && dependency.projectId === version.projectId) return false;
    const dedupKey = `${dependency.kind}:${dependency.projectId ?? dependency.name?.trim().toLowerCase() ?? ''}`;
    if (seen.has(dedupKey)) return false;
    seen.add(dedupKey);
    return true;
  });

  const projects = useQueries({
    queries: dependencies.map((dependency) => ({
      queryKey: pluginQueryKeys.project(source, dependency.projectId ?? ''),
      queryFn: () => getProject(source, uuid, dependency.projectId!),
      enabled: !!dependency.projectId && !dependency.name,
      staleTime: 5 * 60 * 1000,
    })),
  });

  return dependencies.map((dependency, index) => {
    const existing = dependency.projectId ? byProject.get(projectKey(source, dependency.projectId)) : undefined;
    return {
      projectId: dependency.projectId,
      name: dependency.name ?? projects[index]?.data?.title ?? dependency.projectId ?? '',
      kind: dependency.kind === 'incompatible' ? 'incompatible' : 'required',
      installed: !!existing && existing.enabled,
      disabled: !!existing && !existing.enabled,
      externalUrl: dependency.externalUrl,
    };
  });
}

interface Props {
  rows: DependencyRow[];
  /** Project ids the user unticked. */
  skipped: Set<string>;
  onToggle: (projectId: string, install: boolean) => void;
}

/** Lists required dependencies (ticked to be installed too unless already present) and installed incompatible plugins. */
export default function DependencyList({ rows, skipped, onToggle }: Props) {
  const { t: tExt } = useExtTranslations();

  const required = rows.filter((row) => row.kind === 'required');
  const conflicts = rows.filter((row) => row.kind === 'incompatible' && row.installed);
  if (required.length === 0 && conflicts.length === 0) return null;

  return (
    <Stack gap='xs'>
      {required.length > 0 && (
        <Stack gap={6}>
          <Text size='sm' fw={500}>
            {tExt('pages.server.plugins.install.dependencies.title', {})}
          </Text>
          {required.map((row, index) => {
            const key = row.projectId ?? `${row.name}-${index}`;
            if (row.installed) {
              return (
                <Group key={key} gap='xs' wrap='nowrap'>
                  <FontAwesomeIcon icon={faCheck} />
                  <Text size='sm'>{row.name}</Text>
                  <Badge size='xs' color='green' variant='light'>
                    {tExt('pages.server.plugins.status.installed', {})}
                  </Badge>
                </Group>
              );
            }
            if (row.disabled) {
              return (
                <Group key={key} gap='xs' wrap='wrap'>
                  <FontAwesomeIcon icon={faTriangleExclamation} />
                  <Text size='sm'>
                    {tExt('pages.server.plugins.install.dependencies.disabled', { plugin: row.name })}
                  </Text>
                  <Badge size='xs' color='yellow' variant='light'>
                    {tExt('pages.server.plugins.status.disabled', {})}
                  </Badge>
                </Group>
              );
            }
            if (row.projectId) {
              return (
                <Checkbox
                  key={key}
                  label={tExt('pages.server.plugins.install.dependencies.alsoInstall', { plugin: row.name })}
                  checked={!skipped.has(row.projectId)}
                  onChange={(event) => onToggle(row.projectId!, event.currentTarget.checked)}
                />
              );
            }
            const externalHref = safeHref(row.externalUrl);
            return (
              <Group key={key} gap='xs' wrap='nowrap'>
                <Text size='sm'>
                  {tExt('pages.server.plugins.install.dependencies.external', { plugin: row.name })}
                </Text>
                {externalHref && (
                  <Anchor href={externalHref} target='_blank' rel='noopener noreferrer' size='sm'>
                    <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
                  </Anchor>
                )}
              </Group>
            );
          })}
        </Stack>
      )}
      {conflicts.length > 0 && (
        <Alert color='yellow' icon={faTriangleExclamation}>
          <Text size='sm'>
            {tExt('pages.server.plugins.install.dependencies.incompatible', {
              list: conflicts.map((row) => row.name).join(', '),
            })}
          </Text>
        </Alert>
      )}
    </Stack>
  );
}
