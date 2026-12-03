import { z } from 'zod';
import { axiosInstance } from '@/api/axios.ts';
import { parseFromApi, parsePaginationFromApi } from '@/lib/serialization/api-transform.ts';
import type { CategoryOption, PluginProject, PluginSummary, PluginVersion, SearchParams } from './catalogRules.ts';
import { isAllowedDownload } from './fileRules.ts';

// SpigotMC (Spiget v2) is reached through this extension's backend, which caches it, rate limits it, and only passes
// on direct .jar downloads from Spiget's own CDN.

const base = (serverUuid: string) => `/api/client/servers/${serverUuid}/mcplugins/spiget`;

const summarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  author: z.string(),
  iconUrl: z.string().nullable(),
  downloads: z.number(),
  follows: z.number(),
  categories: z.array(z.string()),
  updated: z.string().nullable(),
  url: z.string(),
  gameVersions: z.array(z.string()),
  loaders: z.array(z.string()),
  directDownload: z.boolean(),
  external: z.boolean(),
  premium: z.boolean(),
});

const projectSchema = z.object({
  summary: summarySchema,
  body: z.string(),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
});

const versionSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  versionNumber: z.string(),
  channel: z.enum(['release', 'beta', 'alpha']),
  loaders: z.array(z.string()),
  gameVersions: z.array(z.string()),
  downloads: z.number(),
  published: z.string(),
  changelog: z.string().nullable().optional(),
  file: z
    .object({
      url: z.string().nullable(),
      externalUrl: z.string().nullable(),
      filename: z.string(),
      size: z.number(),
    })
    .nullable(),
});

const categorySchema = z.object({ id: z.string(), name: z.string() });

const toSummary = (summary: z.infer<typeof summarySchema>): PluginSummary => ({
  source: 'spiget',
  id: summary.id,
  slug: summary.slug,
  title: summary.title,
  description: summary.description,
  author: summary.author,
  iconUrl: summary.iconUrl,
  downloads: summary.downloads,
  follows: summary.follows,
  categories: summary.categories,
  updated: summary.updated,
  url: summary.url,
  loaders: summary.loaders,
  gameVersions: summary.gameVersions,
});

function toVersion(version: z.infer<typeof versionSchema>): PluginVersion {
  return {
    source: 'spiget',
    id: version.id,
    projectId: version.projectId,
    name: version.name,
    versionNumber: version.versionNumber,
    channel: version.channel,
    loaders: version.loaders,
    gameVersions: version.gameVersions,
    downloads: version.downloads,
    published: version.published,
    changelog: version.changelog ?? null,
    changelogFormat: 'html',
    file: version.file && {
      url: version.file.url && isAllowedDownload('spiget', version.file.url) ? version.file.url : null,
      externalUrl: version.file.externalUrl,
      filename: version.file.filename,
      size: version.file.size,
      hashes: {},
      fingerprint: null,
    },
    platformFiles: null,
    dependencies: [],
  };
}

export async function searchPlugins(serverUuid: string, params: SearchParams): Promise<Pagination<PluginSummary>> {
  const { data } = await axiosInstance.get(`${base(serverUuid)}/search`, {
    params: {
      query: params.query || undefined,
      category: params.category ?? undefined,
      sort: params.sort,
      page: params.page,
      per_page: params.perPage,
    },
  });
  const page = parsePaginationFromApi(summarySchema, data.plugins);
  return { ...page, data: page.data.map(toSummary) };
}

export async function getProject(serverUuid: string, id: string): Promise<PluginProject> {
  const { data } = await axiosInstance.get(`${base(serverUuid)}/projects/${encodeURIComponent(id)}`);
  const project = parseFromApi(projectSchema, data.project);
  return {
    ...toSummary(project.summary),
    body: project.body,
    bodyFormat: 'html',
    license: null,
    links: project.links,
  };
}

export async function getProjectVersions(serverUuid: string, id: string): Promise<PluginVersion[]> {
  const { data } = await axiosInstance.get(`${base(serverUuid)}/projects/${encodeURIComponent(id)}/versions`);
  return data.versions.map((version: unknown) => toVersion(parseFromApi(versionSchema, version)));
}

export async function getCategories(serverUuid: string): Promise<CategoryOption[]> {
  const { data } = await axiosInstance.get(`${base(serverUuid)}/categories`);
  return data.categories.map((category: unknown) => parseFromApi(categorySchema, category));
}
