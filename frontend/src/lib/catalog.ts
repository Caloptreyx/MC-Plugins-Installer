import type { PluginSource, SearchParams } from './catalogRules.ts';
import * as curseforge from './curseforge.ts';
import * as hangar from './hangar.ts';
import * as modrinth from './modrinth.ts';

export * from './catalogRules.ts';

export const searchPlugins = (source: PluginSource, serverUuid: string, params: SearchParams) =>
  source === 'modrinth'
    ? modrinth.searchPlugins(params)
    : source === 'curseforge'
      ? curseforge.searchPlugins(serverUuid, params)
      : hangar.searchPlugins(serverUuid, params);

export const getProject = (source: PluginSource, serverUuid: string, id: string) =>
  source === 'modrinth'
    ? modrinth.getProject(id)
    : source === 'curseforge'
      ? curseforge.getProject(serverUuid, id)
      : hangar.getProject(serverUuid, id);

/** Every version of a project, newest first. */
export const getProjectVersions = (source: PluginSource, serverUuid: string, id: string) =>
  source === 'modrinth'
    ? modrinth.getProjectVersions(id)
    : source === 'curseforge'
      ? curseforge.getProjectVersions(serverUuid, id)
      : hangar.getProjectVersions(serverUuid, id);

export const getCategories = (source: PluginSource, serverUuid: string) =>
  source === 'modrinth'
    ? modrinth.getPluginCategories()
    : source === 'curseforge'
      ? curseforge.getCategories(serverUuid)
      : Promise.resolve(hangar.CATEGORIES);
