import type { PluginSource, PluginVersion, SearchParams } from './catalogRules.ts';
import * as curseforge from './curseforge.ts';
import * as hangar from './hangar.ts';
import * as modrinth from './modrinth.ts';
import * as spiget from './spiget.ts';

export * from './catalogRules.ts';

export const searchPlugins = (source: PluginSource, serverUuid: string, params: SearchParams) => {
  switch (source) {
    case 'modrinth':
      return modrinth.searchPlugins(params);
    case 'curseforge':
      return curseforge.searchPlugins(serverUuid, params);
    case 'hangar':
      return hangar.searchPlugins(serverUuid, params);
    case 'spiget':
      return spiget.searchPlugins(serverUuid, params);
  }
};

export const getProject = (source: PluginSource, serverUuid: string, id: string) => {
  switch (source) {
    case 'modrinth':
      return modrinth.getProject(id);
    case 'curseforge':
      return curseforge.getProject(serverUuid, id);
    case 'hangar':
      return hangar.getProject(serverUuid, id);
    case 'spiget':
      return spiget.getProject(serverUuid, id);
  }
};

/** Every version of a project, newest first. */
export const getProjectVersions = (source: PluginSource, serverUuid: string, id: string) => {
  switch (source) {
    case 'modrinth':
      return modrinth.getProjectVersions(id);
    case 'curseforge':
      return curseforge.getProjectVersions(serverUuid, id);
    case 'hangar':
      return hangar.getProjectVersions(serverUuid, id);
    case 'spiget':
      return spiget.getProjectVersions(serverUuid, id);
  }
};

export const getCategories = (source: PluginSource, serverUuid: string) => {
  switch (source) {
    case 'modrinth':
      return modrinth.getPluginCategories();
    case 'curseforge':
      return curseforge.getCategories(serverUuid);
    case 'hangar':
      return Promise.resolve(hangar.CATEGORIES);
    case 'spiget':
      return spiget.getCategories(serverUuid);
  }
};

/** Fetches a version's changelog (uses embedded changelog when already present; loads CurseForge changelogs on demand). */
export async function getVersionChangelog(
  serverUuid: string,
  version: PluginVersion,
): Promise<{ content: string; format: 'markdown' | 'html' }> {
  if (version.source === 'curseforge') {
    const html = await curseforge.getFileChangelog(serverUuid, version.projectId, version.id);
    return { content: html, format: 'html' };
  }
  return {
    content: version.changelog ?? '',
    format: version.changelogFormat ?? (version.source === 'spiget' ? 'html' : 'markdown'),
  };
}
