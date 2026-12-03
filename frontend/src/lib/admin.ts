import { axiosInstance } from '@/api/axios.ts';

const BASE = '/api/admin/extensions/dev.caloptreyx.mcplugins';

export interface AdminSettings {
  curseforgeConfigured: boolean;
  blockedProjects: string[];
  recommendedProjects: string[];
}

interface RawAdminSettings {
  curseforge_configured: boolean;
  blocked_projects?: string[];
  recommended_projects?: string[];
}

const toSettings = (settings: RawAdminSettings): AdminSettings => ({
  curseforgeConfigured: settings.curseforge_configured,
  blockedProjects: settings.blocked_projects ?? [],
  recommendedProjects: settings.recommended_projects ?? [],
});

export async function getAdminSettings(): Promise<AdminSettings> {
  const { data } = await axiosInstance.get(`${BASE}/settings`);
  return toSettings(data.settings);
}

/** Stores `apiKey` as the CurseForge key; an empty string removes it. */
export async function saveCurseforgeKey(apiKey: string): Promise<AdminSettings> {
  const { data } = await axiosInstance.put(`${BASE}/settings`, { curseforge_api_key: apiKey });
  return toSettings(data.settings);
}

/** Saves the blocked and recommended plugin policy lists without touching the stored CurseForge API key. */
export async function savePolicySettings(policy: {
  blockedProjects: string[];
  recommendedProjects: string[];
}): Promise<AdminSettings> {
  const { data } = await axiosInstance.put(`${BASE}/settings`, {
    blocked_projects: policy.blockedProjects,
    recommended_projects: policy.recommendedProjects,
  });
  return toSettings(data.settings);
}

/** Checks `apiKey` against CurseForge, or the stored key when it is omitted. */
export async function verifyCurseforgeKey(apiKey?: string): Promise<void> {
  await axiosInstance.post(`${BASE}/curseforge/verify`, { api_key: apiKey || undefined });
}
