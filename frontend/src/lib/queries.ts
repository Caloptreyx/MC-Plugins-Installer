import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import {
  getCategories,
  getProject,
  getProjectVersions,
  type PluginSource,
  projectKey,
  type VersionChannel,
} from './catalog.ts';
import { getServerPluginConfig } from './curseforge.ts';
import { detectServer } from './detect.ts';
import { getReleaseGameVersions } from './modrinth.ts';
import { type InstalledPlugin, loadInstalledPlugins } from './plugins.ts';
import { findUpdates } from './updates.ts';

const HOUR = 60 * 60 * 1000;
const FIVE_MINUTES = 5 * 60 * 1000;

const ROOT = 'dev.caloptreyx.mcplugins';

export const pluginQueryKeys = {
  detection: (uuid: string) => [ROOT, 'server', uuid, 'detection'],
  installed: (uuid: string) => [ROOT, 'server', uuid, 'installed'],
  updates: (uuid: string) => [ROOT, 'server', uuid, 'updates'],
  curseforgeStatus: (uuid: string) => [ROOT, 'server', uuid, 'curseforge-status'],
  isCurseforgeStatusKey: (queryKey: readonly unknown[]) =>
    queryKey[0] === ROOT && queryKey[1] === 'server' && queryKey[3] === 'curseforge-status',
  search: (source: PluginSource, params: object) => [ROOT, source, 'search', params],
  project: (source: PluginSource, id: string) => [ROOT, source, 'project', id],
  versions: (source: PluginSource, id: string) => [ROOT, source, 'versions', id],
  changelog: (source: PluginSource, projectId: string, versionId: string) => [
    ROOT,
    source,
    'changelog',
    projectId,
    versionId,
  ],
  categories: (source: PluginSource) => [ROOT, source, 'categories'],
  gameVersions: () => [ROOT, 'modrinth', 'game-versions'],
};

export function useDetection() {
  const server = useServerStore((state) => state.server);
  const canReadStartup = useServerCan('startup.read');
  const canReadContent = useServerCan('files.read-content');

  return useQuery({
    queryKey: [...pluginQueryKeys.detection(server.uuid), canReadStartup, canReadContent],
    queryFn: () => detectServer(server, { canReadStartup, canReadContent }),
    staleTime: 10 * 60 * 1000,
  });
}

/** Extension runtime status and read-only admin policy (CurseForge availability, blocked & recommended plugins). */
export function usePluginConfig() {
  const uuid = useServerStore((state) => state.server.uuid);
  const query = useQuery({
    queryKey: pluginQueryKeys.curseforgeStatus(uuid),
    queryFn: () => getServerPluginConfig(uuid),
    staleTime: FIVE_MINUTES,
  });
  return {
    curseforgeEnabled: query.data?.curseforge === true,
    blockedProjects: query.data?.blockedProjects ?? [],
    recommendedProjects: query.data?.recommendedProjects ?? [],
    isPending: query.isPending,
  };
}

/** Whether CurseForge is configured; treated as unavailable while unknown or on errors. */
export function useCurseforgeEnabled() {
  const config = usePluginConfig();
  return { enabled: config.curseforgeEnabled, isPending: config.isPending };
}

export function useInstalledPlugins() {
  const uuid = useServerStore((state) => state.server.uuid);
  const curseforge = useCurseforgeEnabled();
  const detection = useDetection();
  const loader = detection.data?.loader ?? null;

  const query = useQuery({
    queryKey: [...pluginQueryKeys.installed(uuid), curseforge.enabled, loader],
    queryFn: () => loadInstalledPlugins(uuid, curseforge.enabled, loader),
    staleTime: 60 * 1000,
    // Identification depends on whether CurseForge can be asked and on the server platform (to pick the right
    // Modrinth version of a file published for several platforms), so wait until both are known.
    enabled: !curseforge.isPending && !detection.isPending,
  });

  const byProject = useMemo(() => {
    const map = new Map<string, InstalledPlugin>();
    for (const plugin of query.data?.plugins ?? []) {
      if (!plugin.project) continue;
      const key = projectKey(plugin.project.source, plugin.project.id);
      const existing = map.get(key);
      if (!existing || (plugin.enabled && !existing.enabled)) {
        map.set(key, plugin);
      }
    }
    return map;
  }, [query.data]);

  return { ...query, plugins: query.data?.plugins, byProject };
}

/** Newer versions of the installed (unpinned) plugins for the detected server, keyed by file name. */
export function usePluginUpdates(channels: VersionChannel[]) {
  const uuid = useServerStore((state) => state.server.uuid);
  const installed = useInstalledPlugins();
  const detection = useDetection();
  const loader = detection.data?.loader ?? null;
  const gameVersion = detection.data?.versionApplicable ? (detection.data.minecraftVersion?.value ?? null) : null;
  const pinned = installed.data?.pinned ?? [];

  return useQuery({
    queryKey: [...pluginQueryKeys.updates(uuid), installed.dataUpdatedAt, loader, gameVersion, channels, pinned],
    queryFn: () => findUpdates(installed.plugins ?? [], { loader: loader!, gameVersion, channels }, pinned),
    enabled: !!installed.plugins && !!loader,
    staleTime: FIVE_MINUTES,
  });
}

export function useRefreshInstalledPlugins() {
  const queryClient = useQueryClient();
  const uuid = useServerStore((state) => state.server.uuid);
  return () => queryClient.invalidateQueries({ queryKey: pluginQueryKeys.installed(uuid) });
}

export function useProject(source: PluginSource, id: string, enabled = true) {
  const uuid = useServerStore((state) => state.server.uuid);
  return useQuery({
    queryKey: pluginQueryKeys.project(source, id),
    queryFn: () => getProject(source, uuid, id),
    staleTime: FIVE_MINUTES,
    enabled: enabled && !!id,
  });
}

export function useProjectVersions(source: PluginSource, id: string, enabled = true) {
  const uuid = useServerStore((state) => state.server.uuid);
  return useQuery({
    queryKey: pluginQueryKeys.versions(source, id),
    queryFn: () => getProjectVersions(source, uuid, id),
    staleTime: FIVE_MINUTES,
    enabled: enabled && !!id,
  });
}

export function useCategories(source: PluginSource, enabled = true) {
  const uuid = useServerStore((state) => state.server.uuid);
  return useQuery({
    queryKey: pluginQueryKeys.categories(source),
    queryFn: () => getCategories(source, uuid),
    staleTime: HOUR,
    enabled,
  });
}

export const useGameVersions = () =>
  useQuery({ queryKey: pluginQueryKeys.gameVersions(), queryFn: getReleaseGameVersions, staleTime: HOUR });
