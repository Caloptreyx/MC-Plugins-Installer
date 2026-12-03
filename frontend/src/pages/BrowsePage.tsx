import {
  faBoxOpen,
  faDownload,
  faFilterCircleXmark,
  faMagnifyingGlass,
  faStar,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Group, SimpleGrid, Skeleton, Stack } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import Button from '@/elements/buttons/Button.tsx';
import { ServerCan } from '@/elements/Can.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import { Pagination } from '@/elements/data-display/Table.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import Select from '@/elements/input/Select.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import ConditionalTooltip from '@/elements/overlays/ConditionalTooltip.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerStore } from '@/stores/server.ts';
import InstallPluginModal from '../components/InstallPluginModal.tsx';
import PluginCard from '../components/PluginCard.tsx';
import PluginIcon from '../components/PluginIcon.tsx';
import PluginsLayout from '../components/PluginsLayout.tsx';
import ProviderMark from '../components/ProviderMark.tsx';
import { useErrorMessage } from '../components/useErrorMessage.ts';
import { useLoaderOptions } from '../components/useLoaderOptions.ts';
import {
  getProject,
  hangarPlatformFor,
  isPluginSource,
  PLUGIN_SOURCES,
  type PluginSource,
  type PluginSummary,
  projectKey,
  type SearchSort,
  searchPlugins,
  spigetSupportsLoader,
} from '../lib/catalog.ts';
import { HANGAR_CATEGORIES, type HangarCategory } from '../lib/hangar.ts';
import { isPluginLoader, isProxyLoader, loaderLabel, runsOn } from '../lib/loaders.ts';
import { isProjectBlocked, parsePolicyEntry } from '../lib/policy.ts';
import {
  pluginQueryKeys,
  useCategories,
  useDetection,
  useGameVersions,
  useInstalledPlugins,
  usePluginConfig,
} from '../lib/queries.ts';
import { markRestartNeeded } from '../lib/restartBanner.ts';
import { pluginDetailsUrl } from '../lib/routes.ts';
import { useExtTranslations } from '../translations.ts';

const PER_PAGE = 18;
/** Hangar pages hold at most 25 results. */
const HANGAR_PER_PAGE = 24;

const SORTS: SearchSort[] = ['relevance', 'downloads', 'follows', 'newest', 'updated'];

const isHangarCategory = (value: string): value is HangarCategory =>
  (HANGAR_CATEGORIES as readonly string[]).includes(value);

export default function BrowsePage() {
  const { t: tExt } = useExtTranslations();
  const server = useServerStore((state) => state.server);
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const [params, setParams] = useSearchParams();
  const detection = useDetection();
  const pluginConfig = usePluginConfig();
  const { byProject } = useInstalledPlugins();
  const { data: gameVersions = [] } = useGameVersions();

  const curseforgeEnabled = pluginConfig.curseforgeEnabled;
  const blockedProjects = pluginConfig.blockedProjects;
  const recommendedProjects = pluginConfig.recommendedProjects;

  const requestedSource = params.get('source');
  const waitingForCurseforge = requestedSource === 'curseforge' && pluginConfig.isPending;
  const source: PluginSource =
    isPluginSource(requestedSource) && (requestedSource !== 'curseforge' || curseforgeEnabled || pluginConfig.isPending)
      ? requestedSource
      : 'modrinth';
  const { data: categories = [] } = useCategories(source, !waitingForCurseforge);

  const detectedLoader = detection.data?.loader ?? null;
  const loaderOptions = useLoaderOptions(detectedLoader);
  const detectedVersion = detection.data?.versionApplicable ? (detection.data.minecraftVersion?.value ?? null) : null;
  const canMatch = !!detectedLoader || !!detectedVersion;
  // Filtering by the detected server is the default; `match=0` turns it off.
  const matchServer = canMatch && params.get('match') !== '0';
  const requestedLoader = params.get('loader');
  const loader = matchServer
    ? detectedLoader
    : requestedLoader && isPluginLoader(requestedLoader)
      ? requestedLoader
      : null;
  // Proxies run plugins for every Minecraft version.
  const versionFilter = !loader || !isProxyLoader(loader);
  const gameVersion = !versionFilter ? null : matchServer ? detectedVersion : params.get('version');
  const category = params.get('category');
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1);
  const query = params.get('q') ?? '';
  const requestedSort = params.get('sort') as SearchSort | null;
  // Relevance only means something for a search term; otherwise show the most popular plugins.
  const sort: SearchSort =
    requestedSort && SORTS.includes(requestedSort) ? requestedSort : query ? 'relevance' : 'downloads';

  const [search, setSearch] = useState(query);
  const [debouncedSearch] = useDebouncedValue(search, 350);
  const lastQuery = useRef(query);
  // The target outlives the open flag so the modal content stays intact during its close animation.
  const [installTarget, setInstallTarget] = useState<PluginSummary | null>(null);
  const [installOpen, setInstallOpen] = useState(false);

  const update = (patch: Record<string, string | null>, resetPage = true) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
        }
        if (resetPage) next.delete('page');
        return next;
      },
      { replace: true },
    );
  };

  // Sync local search input when `?q=` changes externally (e.g. browser back/forward).
  useEffect(() => {
    if (query !== lastQuery.current) {
      lastQuery.current = query;
      setSearch(query);
    }
  }, [query]);

  useEffect(() => {
    if (debouncedSearch === search && debouncedSearch !== query) {
      lastQuery.current = debouncedSearch;
      update({ q: debouncedSearch });
    }
  }, [debouncedSearch, search, query]);

  // Show recommended strip when no user search/category/page filters are active.
  const showRecommended = !query && !category && page === 1 && recommendedProjects.length > 0;
  const recommendedRefs = useMemo(
    () =>
      showRecommended
        ? recommendedProjects
            .map(parsePolicyEntry)
            .filter(
              (entry): entry is NonNullable<ReturnType<typeof parsePolicyEntry>> =>
                entry !== null && (entry.source !== 'curseforge' || curseforgeEnabled),
            )
            .slice(0, 12)
        : [],
    [showRecommended, recommendedProjects, curseforgeEnabled],
  );
  const recommendedQueries = useQueries({
    queries: recommendedRefs.map((entry) => ({
      queryKey: pluginQueryKeys.project(entry.source, entry.id),
      queryFn: () => getProject(entry.source, server.uuid, entry.id),
      staleTime: 5 * 60 * 1000,
    })),
  });
  const recommendedItems = recommendedQueries
    .map((q) => q.data)
    .filter((item): item is NonNullable<typeof item> => !!item && !isProjectBlocked(blockedProjects, item));

  // CurseForge only has "Bukkit Plugins"; Hangar has Paper/Velocity/Waterfall; Spiget targets Bukkit/Spigot/Paper/Folia/BungeeCord/Waterfall.
  const unsupportedLoader =
    loader &&
    ((source === 'curseforge' && !runsOn(['bukkit'], loader)) ||
      (source === 'hangar' && !hangarPlatformFor(loader)) ||
      (source === 'spiget' && !spigetSupportsLoader(loader)))
      ? loader
      : null;

  const searchParams = {
    query,
    loader,
    gameVersion,
    category,
    sort,
    page,
    perPage: source === 'hangar' ? HANGAR_PER_PAGE : PER_PAGE,
  };

  const results = useQuery({
    queryKey: pluginQueryKeys.search(source, searchParams),
    queryFn: () => searchPlugins(source, server.uuid, searchParams),
    placeholderData: keepPreviousData,
    // Wait for detection (and CurseForge availability when requested) before firing the first search.
    enabled: !detection.isPending && !waitingForCurseforge && !unsupportedLoader,
  });

  const hasFilters = !!(query || loader || gameVersion || category);

  const categoryLabel = (id: string, name: string) =>
    source === 'hangar' && isHangarCategory(id) ? tExt(`pages.server.plugins.hangarCategories.${id}`, {}) : name;

  const sortLabel = (value: SearchSort) =>
    value === 'follows'
      ? tExt(`pages.server.plugins.browse.sort.follows.${source}`, {})
      : tExt(`pages.server.plugins.browse.sort.${value}`, {});

  return (
    <PluginsLayout tab='browse'>
      <Stack gap='md'>
        <Card p='md'>
          <Stack gap='sm'>
            <Group gap='sm' wrap='wrap'>
              <SegmentedControl
                value={source}
                onChange={(value) => update({ source: value === 'modrinth' ? null : value, category: null })}
                data={PLUGIN_SOURCES.map((value) => ({
                  value,
                  disabled: value === 'curseforge' && !curseforgeEnabled,
                  label: (
                    <ConditionalTooltip
                      enabled={value === 'curseforge' && !curseforgeEnabled}
                      label={tExt('pages.server.plugins.browse.curseforgeDisabled', {})}
                    >
                      <ProviderMark source={value} />
                    </ConditionalTooltip>
                  ),
                }))}
              />
              <TextInput
                style={{ flex: 1, minWidth: 220 }}
                placeholder={tExt('pages.server.plugins.browse.searchPlaceholder', {})}
                leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Select
                w={190}
                aria-label={tExt('pages.server.plugins.browse.sortLabel', {})}
                value={sort}
                onChange={(value) => update({ sort: value })}
                data={SORTS.map((value) => ({ value, label: sortLabel(value) }))}
              />
            </Group>

            <Group gap='sm' wrap='wrap' align='center'>
              <Select
                w={170}
                clearable
                aria-label={tExt('pages.server.plugins.browse.loaderLabel', {})}
                placeholder={tExt('pages.server.plugins.common.anyLoader', {})}
                value={loader}
                disabled={matchServer}
                onChange={(value) => update({ loader: value })}
                data={loaderOptions}
              />
              {versionFilter && (
                <Select
                  w={170}
                  clearable
                  searchable
                  aria-label={tExt('pages.server.plugins.browse.gameVersionLabel', {})}
                  placeholder={tExt('pages.server.plugins.common.anyVersion', {})}
                  value={gameVersion}
                  disabled={matchServer}
                  onChange={(value) => update({ version: value })}
                  data={
                    gameVersion && !gameVersions.includes(gameVersion) ? [gameVersion, ...gameVersions] : gameVersions
                  }
                />
              )}
              <Select
                w={190}
                clearable
                searchable
                aria-label={tExt('pages.server.plugins.browse.categoryLabel', {})}
                placeholder={tExt('pages.server.plugins.browse.anyCategory', {})}
                value={category}
                onChange={(value) => update({ category: value })}
                data={categories.map((option) => ({ value: option.id, label: categoryLabel(option.id, option.name) }))}
              />
              {canMatch && (
                <ConditionalTooltip
                  enabled
                  label={tExt('pages.server.plugins.browse.matchServerHint', {
                    loader: detectedLoader
                      ? loaderLabel(detectedLoader)
                      : tExt('pages.server.plugins.common.anyLoader', {}),
                    version: detectedVersion ?? tExt('pages.server.plugins.common.anyVersion', {}),
                  })}
                >
                  <Switch
                    label={tExt('pages.server.plugins.browse.matchServer', {})}
                    checked={matchServer}
                    onChange={(event) => update({ match: event.currentTarget.checked ? null : '0' })}
                  />
                </ConditionalTooltip>
              )}
              {hasFilters && (
                <Button
                  variant='subtle'
                  color='gray'
                  leftSection={<FontAwesomeIcon icon={faFilterCircleXmark} />}
                  onClick={() => {
                    setSearch('');
                    update({ q: null, loader: null, version: null, category: null, match: '0' });
                  }}
                >
                  {tExt('pages.server.plugins.browse.clearFilters', {})}
                </Button>
              )}
            </Group>
          </Stack>
        </Card>

        {showRecommended && recommendedItems.length > 0 && (
          <Card p='md'>
            <Stack gap='sm'>
              <Group gap='xs'>
                <FontAwesomeIcon icon={faStar} />
                <Text fw={600} size='sm'>
                  {tExt('pages.server.plugins.browse.recommendedTitle', {})}
                </Text>
              </Group>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing='sm'>
                {recommendedItems.map((plugin) => {
                  const existing = byProject.get(projectKey(plugin.source, plugin.id)) ?? null;
                  return (
                    <Card
                      key={`rec-${plugin.source}-${plugin.id}`}
                      p='sm'
                      hoverable
                      onClick={() => navigate(pluginDetailsUrl(server.uuidShort, plugin.source, plugin.id))}
                    >
                      <Group justify='space-between' wrap='nowrap' gap='sm'>
                        <Group gap='sm' wrap='nowrap' style={{ minWidth: 0, flex: 1 }}>
                          <PluginIcon url={plugin.iconUrl} name={plugin.title} size={36} />
                          <Stack gap={2} style={{ minWidth: 0 }}>
                            <Text fw={600} size='sm' truncate>
                              {plugin.title}
                            </Text>
                            <Text size='xs' c='dimmed' component='div'>
                              <ProviderMark source={plugin.source} />
                            </Text>
                          </Stack>
                        </Group>
                        {existing ? (
                          <Badge color={existing.enabled ? 'green' : 'gray'} variant='light' size='xs'>
                            {existing.enabled
                              ? tExt('pages.server.plugins.status.installed', {})
                              : tExt('pages.server.plugins.status.disabled', {})}
                          </Badge>
                        ) : (
                          <ServerCan action='files.create'>
                            <Button
                              size='compact-xs'
                              variant='light'
                              leftSection={<FontAwesomeIcon icon={faDownload} />}
                              onClick={(event) => {
                                event.stopPropagation();
                                setInstallTarget(plugin);
                                setInstallOpen(true);
                              }}
                            >
                              {tExt('pages.server.plugins.actions.install', {})}
                            </Button>
                          </ServerCan>
                        )}
                      </Group>
                    </Card>
                  );
                })}
              </SimpleGrid>
            </Stack>
          </Card>
        )}

        {unsupportedLoader ? (
          <Alert
            color='yellow'
            icon={faTriangleExclamation}
            title={tExt('pages.server.plugins.browse.unsupported.title', {})}
          >
            <Text size='sm'>
              {source === 'curseforge'
                ? tExt('pages.server.plugins.browse.unsupported.curseforge', {
                    loader: loaderLabel(unsupportedLoader),
                  })
                : source === 'spiget'
                  ? tExt('pages.server.plugins.browse.unsupported.spiget', {
                      loader: loaderLabel(unsupportedLoader),
                    })
                  : tExt('pages.server.plugins.browse.unsupported.hangar', {
                      loader: loaderLabel(unsupportedLoader),
                    })}
            </Text>
          </Alert>
        ) : results.error ? (
          <Alert color='red' icon={faTriangleExclamation}>
            {errorMessage(results.error)}
          </Alert>
        ) : !results.data ? (
          <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }}>
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} height={176} radius='md' />
            ))}
          </SimpleGrid>
        ) : results.data.total === 0 || results.data.data.length === 0 ? (
          <>
            <EmptyState
              icon={faBoxOpen}
              title={tExt('pages.server.plugins.browse.empty.title', {})}
              description={tExt('pages.server.plugins.browse.empty.description', {})}
            />
            {results.data.total > 0 && (
              <Group justify='flex-end'>
                <Pagination data={results.data} onPageSelect={(next) => update({ page: String(next) }, false)} />
              </Group>
            )}
          </>
        ) : (
          <>
            <Group justify='space-between'>
              <Text size='sm' c='dimmed'>
                {tExt('pages.server.plugins.browse.total', { count: results.data.total.toLocaleString() })}
              </Text>
              <Pagination data={results.data} onPageSelect={(next) => update({ page: String(next) }, false)} />
            </Group>
            <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} style={{ opacity: results.isPlaceholderData ? 0.6 : 1 }}>
              {results.data.data.map((plugin) => (
                <PluginCard
                  key={`${plugin.source}-${plugin.id}`}
                  plugin={plugin}
                  installed={byProject.get(projectKey(plugin.source, plugin.id)) ?? null}
                  blocked={isProjectBlocked(blockedProjects, plugin)}
                  onOpen={() => navigate(pluginDetailsUrl(server.uuidShort, plugin.source, plugin.id))}
                  onInstall={() => {
                    setInstallTarget(plugin);
                    setInstallOpen(true);
                  }}
                />
              ))}
            </SimpleGrid>
            <Group justify='flex-end'>
              <Pagination data={results.data} onPageSelect={(next) => update({ page: String(next) }, false)} />
            </Group>
          </>
        )}
      </Stack>

      <InstallPluginModal
        opened={installOpen}
        onClose={() => setInstallOpen(false)}
        project={{
          source: installTarget?.source ?? source,
          id: installTarget?.id ?? '',
          slug: installTarget?.slug ?? '',
          author: installTarget?.author,
          title: installTarget?.title ?? '',
          iconUrl: installTarget?.iconUrl ?? null,
        }}
        installed={installTarget ? (byProject.get(projectKey(installTarget.source, installTarget.id)) ?? null) : null}
        onInstalled={() => markRestartNeeded(server.uuid)}
      />
    </PluginsLayout>
  );
}
