import {
  faArrowsRotate,
  faArrowUp,
  faArrowUpRightFromSquare,
  faBoxOpen,
  faCheck,
  faCircleInfo,
  faCodeBranch,
  faCompass,
  faDownload,
  faEllipsisVertical,
  faFileLines,
  faFolderOpen,
  faMagnifyingGlass,
  faPowerOff,
  faThumbtack,
  faTrash,
  faTriangleExclamation,
  faUpload,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Anchor, Stack } from '@mantine/core';
import { useQueries } from '@tanstack/react-query';
import { type DragEvent, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Table, {
  TableData,
  TableRow,
  TableSelectionCell,
  tableSelectionHeader,
} from '@/elements/data-display/Table.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Menu from '@/elements/overlays/Menu.tsx';
import Popover from '@/elements/overlays/Popover.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import ChangelogModal from '../components/ChangelogModal.tsx';
import ChannelBadge from '../components/ChannelBadge.tsx';
import InstallPluginModal, { type InstallTarget } from '../components/InstallPluginModal.tsx';
import PluginIcon from '../components/PluginIcon.tsx';
import PluginsLayout from '../components/PluginsLayout.tsx';
import ProviderMark from '../components/ProviderMark.tsx';
import UpdateAllModal from '../components/UpdateAllModal.tsx';
import { useErrorMessage } from '../components/useErrorMessage.ts';
import {
  fileAvailability,
  fileFor,
  getProject,
  isMajorVersionJump,
  type PluginVersion,
  projectKey,
  SOURCE_LABELS,
  type VersionChannel,
} from '../lib/catalog.ts';
import { matchConfigFolder } from '../lib/configFolders.ts';
import {
  findMissingDependencies,
  type MissingDependency,
  type ResolvedDependencyMeta,
  unresolvedDependencyRefs,
} from '../lib/dependencies.ts';
import { safeHref } from '../lib/fileRules.ts';
import { uploadPluginJars } from '../lib/install.ts';
import { loaderLabel, runsOn } from '../lib/loaders.ts';
import {
  deletePlugin,
  duplicateFiles,
  type InstalledPlugin,
  pluginDisplayName,
  setPluginEnabled,
} from '../lib/plugins.ts';
import {
  pluginQueryKeys,
  useCurseforgeEnabled,
  useDetection,
  useInstalledPlugins,
  usePluginUpdates,
  useRefreshInstalledPlugins,
} from '../lib/queries.ts';
import { markRestartNeeded } from '../lib/restartBanner.ts';
import { pluginDetailsUrl, pluginsUrl } from '../lib/routes.ts';
import { setPluginPinned } from '../lib/stateFile.ts';
import { isPluginPinned } from '../lib/stateFormat.ts';
import { useExtTranslations } from '../translations.ts';

const PER_PAGE = 25;

type StatusFilter = 'all' | 'enabled' | 'disabled' | 'updates' | 'issues';

const RELEASES: VersionChannel[] = ['release'];
const ALL_CHANNELS: VersionChannel[] = ['release', 'beta', 'alpha'];

export default function ManagePage() {
  const { t: tExt, tReact } = useExtTranslations();
  const server = useServerStore((state) => state.server);
  const navigate = useNavigate();
  const { addToast } = useToast();
  const errorMessage = useErrorMessage();
  const installed = useInstalledPlugins();
  const detection = useDetection();
  const curseforge = useCurseforgeEnabled();
  const refresh = useRefreshInstalledPlugins();
  const canReadFiles = useServerCan('files.read');
  const canRename = useServerCan('files.update');
  const canDelete = useServerCan('files.delete');
  const canCreate = useServerCan('files.create');
  const canPin = canCreate && canRename;

  const [preReleaseUpdates, setPreReleaseUpdates] = useState(false);
  const updates = usePluginUpdates(preReleaseUpdates ? ALL_CHANNELS : RELEASES);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [page, setPage] = useState(1);
  const [toggling, setToggling] = useState<string | null>(null);
  const [pinning, setPinning] = useState<string | null>(null);

  // Targets outlive their modal's open flag so the content stays intact during the close animation.
  const [switchTarget, setSwitchTarget] = useState<{ plugin: InstalledPlugin; versionId: string | null } | null>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [depInstallTarget, setDepInstallTarget] = useState<InstallTarget | null>(null);
  const [depInstallOpen, setDepInstallOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<InstalledPlugin | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [updateAllOpen, setUpdateAllOpen] = useState(false);
  const [changelogTarget, setChangelogTarget] = useState<{
    pluginName: string;
    currentVersion: string | null;
    version: PluginVersion;
  } | null>(null);

  // Bulk selection & actions state.
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);

  // Drag-and-drop & file picker `.jar` upload state.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);

  const plugins = installed.plugins ?? [];
  const directories = installed.data?.directories ?? [];
  const pinnedList = installed.data?.pinned ?? [];
  const enabledCount = plugins.filter((plugin) => plugin.enabled).length;
  const detectedLoader = detection.data?.loader ?? null;
  const duplicates = useMemo(() => duplicateFiles(plugins), [plugins]);
  const updateMap = updates.data?.updates;

  // Resolve metadata for unresolved required dependencies of enabled plugins (so we can cross-match by title/slug
  // across sources and display actionable names + one-click Install buttons).
  const depRefs = useMemo(() => unresolvedDependencyRefs(plugins, detectedLoader), [plugins, detectedLoader]);
  const depProjectQueries = useQueries({
    queries: depRefs.map((ref) => ({
      queryKey: pluginQueryKeys.project(ref.source, ref.projectId),
      queryFn: () => getProject(ref.source, server.uuid, ref.projectId),
      staleTime: 5 * 60 * 1000,
    })),
  });

  const resolvedDepProjects = useMemo(() => {
    const map = new Map<string, ResolvedDependencyMeta>();
    depRefs.forEach((ref, index) => {
      const project = depProjectQueries[index]?.data;
      if (project) {
        map.set(projectKey(ref.source, ref.projectId), {
          title: project.title,
          slug: project.slug,
          iconUrl: project.iconUrl,
        });
      }
    });
    return map;
  }, [depRefs, depProjectQueries]);

  const missingDepsMap = useMemo(
    () => findMissingDependencies(plugins, detectedLoader, resolvedDepProjects),
    [plugins, detectedLoader, resolvedDepProjects],
  );

  const configFolderMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const plugin of plugins) {
      const match = matchConfigFolder(plugin, directories);
      if (match) map.set(plugin.fileName, match);
    }
    return map;
  }, [plugins, directories]);

  const isPinned = (plugin: InstalledPlugin) =>
    isPluginPinned(
      pinnedList,
      plugin.jarName,
      plugin.project ? projectKey(plugin.project.source, plugin.project.id) : null,
    );

  const wrongPlatform = (plugin: InstalledPlugin) =>
    !!plugin.version && !!detectedLoader && !runsOn(plugin.version.loaders, detectedLoader);

  const hasIssue = (plugin: InstalledPlugin) =>
    wrongPlatform(plugin) || duplicates.has(plugin.fileName) || missingDepsMap.has(plugin.fileName);

  const issueCount = plugins.filter(hasIssue).length;

  const pendingUpdates = plugins.flatMap((plugin) => {
    const version = updateMap?.get(plugin.fileName);
    return version ? [{ plugin, version }] : [];
  });
  const failedSources = useMemo(
    () => [...new Set([...(installed.data?.failedSources ?? []), ...(updates.data?.failedSources ?? [])])],
    [installed.data?.failedSources, updates.data?.failedSources],
  );
  const updateAllNeedsRename =
    !!detectedLoader &&
    pendingUpdates.some(({ plugin, version }) => {
      const file = fileFor(version, detectedLoader);
      return (
        fileAvailability(version.source, file) === 'download' &&
        !!file &&
        plugin.jarName.toLowerCase() === file.filename.toLowerCase()
      );
    });
  const canUpdateAll = canCreate && canDelete && (!updateAllNeedsRename || canRename);

  const unknownSourceHint = curseforge.enabled
    ? tExt('pages.server.plugins.installed.unknownHintCurseforge', {})
    : tExt('pages.server.plugins.installed.unknownHint', {});

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return plugins.filter((plugin) => {
      const matchesStatus =
        status === 'all' ||
        (status === 'updates'
          ? !!updateMap?.has(plugin.fileName)
          : status === 'issues'
            ? hasIssue(plugin)
            : plugin.enabled === (status === 'enabled'));
      const matchesSearch =
        !needle ||
        pluginDisplayName(plugin).toLowerCase().includes(needle) ||
        plugin.fileName.toLowerCase().includes(needle);
      return matchesStatus && matchesSearch;
    });
  }, [plugins, search, status, updateMap, duplicates, missingDepsMap, detectedLoader]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pagination: Pagination<InstalledPlugin> = {
    total: filtered.length,
    perPage: PER_PAGE,
    page: currentPage,
    data: filtered.slice((currentPage - 1) * PER_PAGE, currentPage * PER_PAGE),
  };

  // Prune selection against existing plugins cleanly.
  const selectedPlugins = useMemo(
    () => plugins.filter((plugin) => selectedNames.has(plugin.fileName)),
    [plugins, selectedNames],
  );
  const visibleSelectedCount = pagination.data.filter((plugin) => selectedNames.has(plugin.fileName)).length;
  const allVisibleSelected = pagination.data.length > 0 && visibleSelectedCount === pagination.data.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  const toggleSelectAllVisible = (checked: boolean) => {
    setSelectedNames((current) => {
      const next = new Set(current);
      for (const plugin of pagination.data) {
        if (checked) next.add(plugin.fileName);
        else next.delete(plugin.fileName);
      }
      return next;
    });
  };

  const toggleSelectRow = (fileName: string, checked: boolean) => {
    setSelectedNames((current) => {
      const next = new Set(current);
      if (checked) next.add(fileName);
      else next.delete(fileName);
      return next;
    });
  };

  const toggle = async (plugin: InstalledPlugin, enabled: boolean) => {
    setToggling(plugin.fileName);
    try {
      await setPluginEnabled(
        server.uuid,
        plugin,
        enabled,
        plugins.map((entry) => entry.fileName),
      );
      addToast(
        enabled
          ? tExt('pages.server.plugins.installed.toast.enabled', { plugin: pluginDisplayName(plugin) })
          : tExt('pages.server.plugins.installed.toast.disabled', { plugin: pluginDisplayName(plugin) }),
        'success',
      );
      markRestartNeeded(server.uuid);
    } catch (error) {
      addToast(errorMessage(error), 'error');
    } finally {
      setToggling(null);
      await refresh();
    }
  };

  const togglePin = async (plugin: InstalledPlugin, pin: boolean) => {
    setPinning(plugin.fileName);
    try {
      const key = plugin.project ? projectKey(plugin.project.source, plugin.project.id) : null;
      // If unpinning and pinned by project key or jar name, remove matching entry cleanly.
      if (!pin && key && pinnedList.includes(key.toLowerCase())) {
        await setPluginPinned(server.uuid, key, false);
      }
      await setPluginPinned(server.uuid, plugin.jarName, pin);
      addToast(
        pin
          ? tExt('pages.server.plugins.installed.toast.pinned', { plugin: pluginDisplayName(plugin) })
          : tExt('pages.server.plugins.installed.toast.unpinned', { plugin: pluginDisplayName(plugin) }),
        'success',
      );
      await refresh();
    } catch (error) {
      addToast(errorMessage(error), 'error');
    } finally {
      setPinning(null);
    }
  };

  const remove = async (plugin: InstalledPlugin) => {
    try {
      await deletePlugin(server.uuid, plugin);
      addToast(tExt('pages.server.plugins.installed.toast.deleted', { plugin: pluginDisplayName(plugin) }), 'success');
      setDeleteOpen(false);
      markRestartNeeded(server.uuid);
    } catch (error) {
      addToast(errorMessage(error), 'error');
    } finally {
      await refresh();
    }
  };

  const runBulk = async (action: 'enable' | 'disable' | 'delete') => {
    const targets =
      action === 'enable'
        ? selectedPlugins.filter((plugin) => !plugin.enabled)
        : action === 'disable'
          ? selectedPlugins.filter((plugin) => plugin.enabled)
          : selectedPlugins;
    if (targets.length === 0) return;

    setBulkDeleteOpen(false);
    setBulkProgress({ done: 0, total: targets.length });
    const existingNames = plugins.map((entry) => entry.fileName);
    let succeeded = 0;
    let failed = 0;

    for (let i = 0; i < targets.length; i++) {
      const plugin = targets[i];
      try {
        if (action === 'delete') {
          await deletePlugin(server.uuid, plugin);
        } else {
          const enable = action === 'enable';
          await setPluginEnabled(server.uuid, plugin, enable, existingNames);
          const idx = existingNames.indexOf(plugin.fileName);
          if (idx >= 0) {
            existingNames[idx] = enable ? plugin.jarName : `${plugin.jarName}.disabled`;
          }
        }
        succeeded += 1;
      } catch {
        failed += 1;
      }
      setBulkProgress({ done: i + 1, total: targets.length });
    }

    setBulkProgress(null);
    setSelectedNames(new Set());
    if (succeeded > 0) {
      markRestartNeeded(server.uuid);
    }
    if (failed === 0) {
      addToast(tExt('pages.server.plugins.installed.bulk.toastDone', { count: succeeded }), 'success');
    } else {
      addToast(
        tExt('pages.server.plugins.installed.bulk.toastPartial', { succeeded, failed }),
        succeeded > 0 ? 'warning' : 'error',
      );
    }
    await refresh();
  };

  const handleJarUpload = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0 || !canCreate || uploading) return;
    setUploading(true);
    try {
      const result = await uploadPluginJars(server.uuid, files);
      if (result.uploaded.length > 0) {
        markRestartNeeded(server.uuid);
        addToast(
          tExt('pages.server.plugins.installed.upload.toastUploaded', { count: result.uploaded.length }),
          'success',
        );
      }
      if (result.invalid.length > 0) {
        addToast(
          tExt('pages.server.plugins.installed.upload.toastInvalid', { files: result.invalid.join(', ') }),
          'error',
        );
      }
      if (result.failed.length > 0) {
        addToast(
          tExt('pages.server.plugins.installed.upload.toastFailed', {
            files: result.failed.map((f) => `${f.file} (${errorMessage(f.error)})`).join(', '),
          }),
          'error',
        );
      }
      if (result.uploaded.length > 0) {
        await refresh();
      }
    } catch (error) {
      addToast(errorMessage(error), 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate) return;
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate) return;
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate) return;
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    if (event.dataTransfer.files.length > 0) {
      void handleJarUpload(event.dataTransfer.files);
    }
  };

  const openSwitch = (plugin: InstalledPlugin, versionId: string | null) => {
    setSwitchTarget({ plugin, versionId });
    setSwitchOpen(true);
  };

  const openDependencyInstall = (dep: MissingDependency) => {
    if (!dep.projectId) return;
    setDepInstallTarget({
      source: dep.source,
      id: dep.projectId,
      slug: dep.slug ?? dep.projectId,
      title: dep.name,
      iconUrl: dep.iconUrl,
    });
    setDepInstallOpen(true);
  };

  const openConfigFolder = (dirName: string) => {
    navigate(`/server/${server.uuidShort}/files?directory=${encodeURIComponent(`/plugins/${dirName}`)}`);
  };

  const hiddenUploadInput = (
    <input
      ref={fileInputRef}
      type='file'
      accept='.jar'
      multiple
      style={{ display: 'none' }}
      onChange={(event) => {
        if (event.target.files) void handleJarUpload(event.target.files);
      }}
    />
  );

  const dragOverlay = dragging && (
    <div className='mcpi-drop-overlay'>
      <div className='mcpi-drop-box'>
        <Stack gap='xs' align='center'>
          <FontAwesomeIcon icon={faUpload} size='2x' />
          <Text fw={600} size='lg'>
            {tExt('pages.server.plugins.installed.upload.dropTitle', {})}
          </Text>
          <Text size='sm' c='dimmed'>
            {tExt('pages.server.plugins.installed.upload.dropHint', {})}
          </Text>
        </Stack>
      </div>
    </div>
  );

  if (installed.isSuccess && plugins.length === 0 && installed.data.leftovers.length === 0) {
    return (
      <PluginsLayout tab='installed'>
        <div onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
          {hiddenUploadInput}
          {dragOverlay}
          <EmptyState
            icon={faBoxOpen}
            title={tExt('pages.server.plugins.installed.empty.title', {})}
            description={tExt('pages.server.plugins.installed.empty.description', {})}
          >
            <Group gap='sm'>
              <Button
                leftSection={<FontAwesomeIcon icon={faCompass} />}
                onClick={() => navigate(pluginsUrl(server.uuidShort))}
              >
                {tExt('pages.server.plugins.actions.browse', {})}
              </Button>
              {canCreate && (
                <Button
                  variant='default'
                  leftSection={<FontAwesomeIcon icon={faUpload} />}
                  loading={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {tExt('pages.server.plugins.actions.uploadJar', {})}
                </Button>
              )}
            </Group>
          </EmptyState>
        </div>
      </PluginsLayout>
    );
  }

  const bulkBusy = bulkProgress !== null;
  const anySelectedDisabled = selectedPlugins.some((plugin) => !plugin.enabled);
  const anySelectedEnabled = selectedPlugins.some((plugin) => plugin.enabled);

  return (
    <PluginsLayout tab='installed'>
      <div onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        {hiddenUploadInput}
        {dragOverlay}

        <Stack gap='md' mb='md'>
          {installed.data && !installed.data.hashed && (
            <Alert color='gray' variant='light' icon={faCircleInfo}>
              <Text size='sm'>{tExt('pages.server.plugins.installed.noReadContent', {})}</Text>
            </Alert>
          )}
          {installed.data && installed.data.leftovers.length > 0 && (
            <Alert
              color='yellow'
              variant='light'
              icon={faTriangleExclamation}
              title={tExt('pages.server.plugins.installed.leftovers.title', {})}
            >
              <Text size='sm'>
                {tExt('pages.server.plugins.installed.leftovers.description', {
                  list: installed.data.leftovers.join(', '),
                })}
              </Text>
            </Alert>
          )}
          {failedSources.length > 0 && (
            <Alert color='yellow' variant='light' icon={faTriangleExclamation}>
              <Text size='sm'>
                {tExt('pages.server.plugins.installed.providerOutage', {
                  providers: failedSources.map((source) => SOURCE_LABELS[source]).join(', '),
                })}
              </Text>
            </Alert>
          )}
          {updates.isError && (
            <Alert color='yellow' variant='light' icon={faTriangleExclamation}>
              {tExt('pages.server.plugins.installed.updateCheckFailed', { error: errorMessage(updates.error) })}
            </Alert>
          )}
        </Stack>

        <Group justify='space-between' mb='md' wrap='wrap'>
          <Group gap='sm' wrap='wrap'>
            <TextInput
              placeholder={tExt('pages.server.plugins.installed.searchPlaceholder', {})}
              leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
              value={search}
              onChange={(event) => {
                setSearch(event.currentTarget.value);
                setPage(1);
              }}
              w={260}
            />
            <SegmentedControl
              value={status}
              onChange={(value) => {
                setStatus(value as StatusFilter);
                setPage(1);
              }}
              data={[
                { value: 'all', label: tExt('pages.server.plugins.installed.filter.all', {}) },
                { value: 'enabled', label: tExt('pages.server.plugins.installed.filter.enabled', {}) },
                { value: 'disabled', label: tExt('pages.server.plugins.installed.filter.disabled', {}) },
                {
                  value: 'updates',
                  label: tExt('pages.server.plugins.installed.filter.updates', { count: pendingUpdates.length }),
                },
                ...(issueCount > 0 || status === 'issues'
                  ? [
                      {
                        value: 'issues',
                        label: tExt('pages.server.plugins.installed.filter.issues', { count: issueCount }),
                      },
                    ]
                  : []),
              ]}
            />
            <Switch
              label={tExt('pages.server.plugins.installed.preReleaseUpdates', {})}
              checked={preReleaseUpdates}
              onChange={(event) => setPreReleaseUpdates(event.currentTarget.checked)}
            />
          </Group>
          <Group gap='sm' wrap='wrap'>
            {installed.data && (
              <Text size='sm' c='dimmed'>
                {tExt('pages.server.plugins.installed.counts', {
                  total: plugins.length,
                  enabled: enabledCount,
                  disabled: plugins.length - enabledCount,
                })}
              </Text>
            )}
            {pendingUpdates.length > 0 && detectedLoader && (
              <Button
                variant='light'
                leftSection={<FontAwesomeIcon icon={faArrowUp} />}
                disabled={!canUpdateAll}
                onClick={() => setUpdateAllOpen(true)}
              >
                {tExt('pages.server.plugins.installed.updateAll', { count: pendingUpdates.length })}
              </Button>
            )}
            {canCreate && (
              <Button
                variant='default'
                leftSection={<FontAwesomeIcon icon={faUpload} />}
                loading={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading
                  ? tExt('pages.server.plugins.installed.upload.uploading', {})
                  : tExt('pages.server.plugins.actions.uploadJar', {})}
              </Button>
            )}
            <Button
              variant='default'
              leftSection={<FontAwesomeIcon icon={faArrowsRotate} spin={installed.isFetching || updates.isFetching} />}
              onClick={() => refresh()}
            >
              {tExt('pages.server.plugins.actions.refresh', {})}
            </Button>
            <Button
              leftSection={<FontAwesomeIcon icon={faCompass} />}
              onClick={() => navigate(pluginsUrl(server.uuidShort))}
            >
              {tExt('pages.server.plugins.actions.browse', {})}
            </Button>
          </Group>
        </Group>

        {selectedPlugins.length > 0 && (
          <Card p='xs' mb='sm'>
            <Group justify='space-between' wrap='wrap' gap='sm'>
              <Text size='sm' fw={500}>
                {bulkProgress
                  ? tExt('pages.server.plugins.installed.bulk.progress', {
                      done: bulkProgress.done,
                      total: bulkProgress.total,
                    })
                  : tExt('pages.server.plugins.installed.bulk.selected', { count: selectedPlugins.length })}
              </Text>
              <Group gap='xs' wrap='wrap'>
                {canRename && (
                  <>
                    <Button
                      size='xs'
                      variant='light'
                      color='green'
                      leftSection={<FontAwesomeIcon icon={faCheck} />}
                      disabled={bulkBusy || !anySelectedDisabled}
                      onClick={() => void runBulk('enable')}
                    >
                      {tExt('pages.server.plugins.installed.bulk.enable', {})}
                    </Button>
                    <Button
                      size='xs'
                      variant='light'
                      color='gray'
                      leftSection={<FontAwesomeIcon icon={faPowerOff} />}
                      disabled={bulkBusy || !anySelectedEnabled}
                      onClick={() => void runBulk('disable')}
                    >
                      {tExt('pages.server.plugins.installed.bulk.disable', {})}
                    </Button>
                  </>
                )}
                {canDelete && (
                  <Button
                    size='xs'
                    variant='light'
                    color='red'
                    leftSection={<FontAwesomeIcon icon={faTrash} />}
                    disabled={bulkBusy}
                    onClick={() => setBulkDeleteOpen(true)}
                  >
                    {tExt('pages.server.plugins.installed.bulk.delete', {})}
                  </Button>
                )}
                <Button
                  size='xs'
                  variant='subtle'
                  color='gray'
                  leftSection={<FontAwesomeIcon icon={faXmark} />}
                  disabled={bulkBusy}
                  onClick={() => setSelectedNames(new Set())}
                >
                  {tExt('pages.server.plugins.installed.bulk.clear', {})}
                </Button>
              </Group>
            </Group>
          </Card>
        )}

        <Table
          columns={[
            tableSelectionHeader({
              checked: allVisibleSelected,
              indeterminate: someVisibleSelected,
              onChange: toggleSelectAllVisible,
            }),
            tExt('pages.server.plugins.installed.columns.plugin', {}),
            tExt('pages.server.plugins.installed.columns.version', {}),
            tExt('pages.server.plugins.installed.columns.source', {}),
            tExt('pages.server.plugins.installed.columns.size', {}),
            tExt('pages.server.plugins.installed.columns.enabled', {}),
            '',
          ]}
          loading={installed.isPending}
          error={installed.isError ? errorMessage(installed.error) : null}
          pagination={pagination}
          onPageSelect={setPage}
          empty={
            <EmptyState
              flush
              icon={faBoxOpen}
              title={tExt('pages.server.plugins.installed.emptyFiltered.title', {})}
              description={tExt('pages.server.plugins.installed.emptyFiltered.description', {})}
            />
          }
        >
          {pagination.data.map((plugin) => {
            const update = updateMap?.get(plugin.fileName) ?? null;
            const updateFile = update ? fileFor(update, detectedLoader) : null;
            const updateAvailability = update ? fileAvailability(update.source, updateFile) : null;
            const updateSameName = !!updateFile && plugin.jarName.toLowerCase() === updateFile.filename.toLowerCase();
            const majorJump = !!update && isMajorVersionJump(plugin.version?.versionNumber, update.versionNumber);
            const pinned = isPinned(plugin);
            const missingDeps = missingDepsMap.get(plugin.fileName) ?? [];
            const configDir = configFolderMap.get(plugin.fileName) ?? null;
            const displayName = pluginDisplayName(plugin);

            return (
              <TableRow key={plugin.fileName}>
                <TableSelectionCell
                  id={`select-${plugin.fileName}`}
                  checked={selectedNames.has(plugin.fileName)}
                  disabled={bulkBusy}
                  onChange={(checked) => toggleSelectRow(plugin.fileName, checked)}
                />
                <TableData>
                  <Group gap='sm' wrap='nowrap'>
                    <PluginIcon url={plugin.project?.iconUrl} name={displayName} size={36} />
                    <div style={{ minWidth: 0 }}>
                      <Group gap={6} wrap='wrap'>
                        {plugin.project ? (
                          <Text
                            fw={500}
                            className='mcpi-link'
                            onClick={() =>
                              navigate(pluginDetailsUrl(server.uuidShort, plugin.project!.source, plugin.project!.id))
                            }
                          >
                            {displayName}
                          </Text>
                        ) : (
                          <Text fw={500}>{displayName}</Text>
                        )}
                        {pinned && (
                          <Tooltip label={tExt('pages.server.plugins.installed.pinnedHint', {})}>
                            <Badge
                              size='xs'
                              color='gray'
                              variant='light'
                              leftSection={<FontAwesomeIcon icon={faThumbtack} size='xs' />}
                            >
                              {tExt('pages.server.plugins.status.pinned', {})}
                            </Badge>
                          </Tooltip>
                        )}
                        {wrongPlatform(plugin) && (
                          <Tooltip
                            label={tExt('pages.server.plugins.installed.wrongPlatformHint', {
                              platforms: plugin.version!.loaders.map(loaderLabel).join(', '),
                              server: detectedLoader ? loaderLabel(detectedLoader) : '',
                            })}
                          >
                            <Badge size='xs' color='red' variant='light'>
                              {tExt('pages.server.plugins.installed.wrongPlatform', {})}
                            </Badge>
                          </Tooltip>
                        )}
                        {duplicates.has(plugin.fileName) && (
                          <Tooltip label={tExt('pages.server.plugins.installed.duplicateHint', {})}>
                            <Badge size='xs' color='red' variant='light'>
                              {tExt('pages.server.plugins.installed.duplicate', {})}
                            </Badge>
                          </Tooltip>
                        )}
                        {missingDeps.length > 0 && (
                          <Popover width={320} position='bottom-start' withArrow shadow='md'>
                            <Popover.Target>
                              <Badge
                                size='xs'
                                color='orange'
                                variant='light'
                                style={{ cursor: 'pointer' }}
                                leftSection={<FontAwesomeIcon icon={faTriangleExclamation} size='xs' />}
                              >
                                {tExt('pages.server.plugins.installed.missingDeps', { count: missingDeps.length })}
                              </Badge>
                            </Popover.Target>
                            <Popover.Dropdown>
                              <Stack gap='xs'>
                                <Text size='xs' fw={600}>
                                  {tExt('pages.server.plugins.installed.missingDepsTitle', {})}
                                </Text>
                                {missingDeps.map((dep, index) => {
                                  const externalHref = safeHref(dep.externalUrl);
                                  const disabledMatch = dep.disabledPluginFileName
                                    ? plugins.find((entry) => entry.fileName === dep.disabledPluginFileName)
                                    : null;
                                  return (
                                    <Group
                                      key={`${dep.source}:${dep.projectId ?? dep.name}-${index}`}
                                      justify='space-between'
                                      gap='xs'
                                      wrap='nowrap'
                                    >
                                      <Stack gap={0} style={{ minWidth: 0 }}>
                                        <Text size='xs' fw={500} truncate>
                                          {dep.name}
                                        </Text>
                                        {dep.status === 'disabled' && (
                                          <Text size='xs' c='dimmed'>
                                            {tExt('pages.server.plugins.installed.missingDepDisabled', {})}
                                          </Text>
                                        )}
                                      </Stack>
                                      {dep.status === 'disabled' && disabledMatch && canRename ? (
                                        <Button
                                          size='compact-xs'
                                          variant='light'
                                          color='green'
                                          disabled={toggling !== null}
                                          onClick={() => void toggle(disabledMatch, true)}
                                        >
                                          {tExt('pages.server.plugins.installed.missingDepEnable', {})}
                                        </Button>
                                      ) : dep.projectId && canCreate ? (
                                        <Button
                                          size='compact-xs'
                                          variant='light'
                                          leftSection={<FontAwesomeIcon icon={faDownload} />}
                                          onClick={() => openDependencyInstall(dep)}
                                        >
                                          {tExt('pages.server.plugins.actions.install', {})}
                                        </Button>
                                      ) : externalHref ? (
                                        <Anchor href={externalHref} target='_blank' rel='noopener noreferrer' size='xs'>
                                          {tExt('pages.server.plugins.installed.missingDepExternal', {})}{' '}
                                          <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
                                        </Anchor>
                                      ) : null}
                                    </Group>
                                  );
                                })}
                              </Stack>
                            </Popover.Dropdown>
                          </Popover>
                        )}
                      </Group>
                      <Text size='xs' c='dimmed'>
                        {plugin.fileName}
                      </Text>
                    </div>
                  </Group>
                </TableData>
                <TableData>
                  <Stack gap={4}>
                    {plugin.version ? (
                      <Group gap='xs' wrap='nowrap'>
                        <Text size='sm' ff='monospace'>
                          {plugin.version.versionNumber}
                        </Text>
                        {plugin.version.channel !== 'release' && <ChannelBadge channel={plugin.version.channel} />}
                      </Group>
                    ) : (
                      <Text size='sm' c='dimmed'>
                        —
                      </Text>
                    )}
                    {update && (
                      <Group gap={6} wrap='nowrap'>
                        <Button
                          size='compact-xs'
                          variant='light'
                          color={majorJump ? 'orange' : 'green'}
                          leftSection={<FontAwesomeIcon icon={faArrowUp} />}
                          disabled={!canCreate || !canDelete || (updateSameName && !canRename)}
                          onClick={() => openSwitch(plugin, update.id)}
                        >
                          {tExt('pages.server.plugins.installed.updateTo', { version: update.versionNumber })}
                        </Button>
                        <Tooltip label={tExt('pages.server.plugins.actions.viewChangelog', {})}>
                          <ActionIcon
                            size='xs'
                            variant='subtle'
                            color='gray'
                            aria-label={tExt('pages.server.plugins.actions.viewChangelog', {})}
                            onClick={() =>
                              setChangelogTarget({
                                pluginName: displayName,
                                currentVersion: plugin.version?.versionNumber ?? null,
                                version: update,
                              })
                            }
                          >
                            <FontAwesomeIcon icon={faFileLines} />
                          </ActionIcon>
                        </Tooltip>
                        {majorJump && (
                          <Tooltip label={tExt('pages.server.plugins.changelog.majorJumpHint', {})}>
                            <Badge size='xs' color='orange' variant='light'>
                              {tExt('pages.server.plugins.changelog.majorJump', {})}
                            </Badge>
                          </Tooltip>
                        )}
                        {update.channel !== 'release' && <ChannelBadge channel={update.channel} />}
                        {(updateAvailability === 'manual' || updateAvailability === 'external') && (
                          <Badge size='xs' color='orange' variant='light'>
                            {tExt(`pages.server.plugins.availability.${updateAvailability}`, {})}
                          </Badge>
                        )}
                      </Group>
                    )}
                  </Stack>
                </TableData>
                <TableData>
                  {plugin.project ? (
                    <Text size='sm' component='div'>
                      <ProviderMark source={plugin.project.source} />
                    </Text>
                  ) : (
                    <Tooltip label={unknownSourceHint}>
                      <Badge size='sm' variant='light' color='gray'>
                        {tExt('pages.server.plugins.installed.unknown', {})}
                      </Badge>
                    </Tooltip>
                  )}
                </TableData>
                <TableData>
                  <Text size='sm'>{bytesToString(plugin.size)}</Text>
                </TableData>
                <TableData>
                  <Switch
                    checked={plugin.enabled}
                    disabled={!canRename || toggling !== null || bulkBusy}
                    onChange={(event) => void toggle(plugin, event.currentTarget.checked)}
                    aria-label={
                      plugin.enabled
                        ? tExt('pages.server.plugins.actions.disable', {})
                        : tExt('pages.server.plugins.actions.enable', {})
                    }
                  />
                </TableData>
                <TableData>
                  <Group gap='xs' justify='flex-end' wrap='nowrap'>
                    {configDir && canReadFiles && (
                      <Tooltip label={tExt('pages.server.plugins.actions.openConfig', {})}>
                        <ActionIcon
                          variant='subtle'
                          color='gray'
                          onClick={() => openConfigFolder(configDir)}
                          aria-label={tExt('pages.server.plugins.actions.openConfig', {})}
                        >
                          <FontAwesomeIcon icon={faFolderOpen} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                    <Menu shadow='md' width={190} position='bottom-end'>
                      <Menu.Target>
                        <ActionIcon
                          variant='subtle'
                          color='gray'
                          aria-label={tExt('pages.server.plugins.actions.moreActions', {})}
                        >
                          <FontAwesomeIcon icon={faEllipsisVertical} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          leftSection={<FontAwesomeIcon icon={faCodeBranch} />}
                          disabled={!plugin.project || !canCreate || !canDelete || !canRename}
                          onClick={() => openSwitch(plugin, null)}
                        >
                          {tExt('pages.server.plugins.actions.switchVersion', {})}
                        </Menu.Item>
                        {configDir && canReadFiles && (
                          <Menu.Item
                            leftSection={<FontAwesomeIcon icon={faFolderOpen} />}
                            onClick={() => openConfigFolder(configDir)}
                          >
                            {tExt('pages.server.plugins.actions.openConfig', {})}
                          </Menu.Item>
                        )}
                        <Menu.Item
                          leftSection={<FontAwesomeIcon icon={faThumbtack} />}
                          disabled={!canPin || pinning !== null}
                          onClick={() => void togglePin(plugin, !pinned)}
                        >
                          {pinned
                            ? tExt('pages.server.plugins.actions.unpinVersion', {})
                            : tExt('pages.server.plugins.actions.pinVersion', {})}
                        </Menu.Item>
                        <Menu.Divider />
                        <Menu.Item
                          color='red'
                          leftSection={<FontAwesomeIcon icon={faTrash} />}
                          disabled={!canDelete}
                          onClick={() => {
                            setDeleteTarget(plugin);
                            setDeleteOpen(true);
                          }}
                        >
                          {tExt('pages.server.plugins.actions.delete', {})}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                </TableData>
              </TableRow>
            );
          })}
        </Table>

        <InstallPluginModal
          opened={switchOpen}
          onClose={() => setSwitchOpen(false)}
          project={{
            source: switchTarget?.plugin.project?.source ?? 'modrinth',
            id: switchTarget?.plugin.project?.id ?? '',
            slug: switchTarget?.plugin.project?.slug ?? '',
            author: switchTarget?.plugin.project?.author,
            title: switchTarget ? pluginDisplayName(switchTarget.plugin) : '',
            iconUrl: switchTarget?.plugin.project?.iconUrl ?? null,
          }}
          installed={switchTarget?.plugin ?? null}
          initialVersionId={switchTarget?.versionId ?? null}
          onInstalled={() => markRestartNeeded(server.uuid)}
        />

        <InstallPluginModal
          opened={depInstallOpen}
          onClose={() => setDepInstallOpen(false)}
          project={
            depInstallTarget ?? {
              source: 'modrinth',
              id: '',
              slug: '',
              title: '',
              iconUrl: null,
            }
          }
          installed={null}
          onInstalled={() => markRestartNeeded(server.uuid)}
        />

        <ChangelogModal
          opened={changelogTarget !== null}
          onClose={() => setChangelogTarget(null)}
          pluginName={changelogTarget?.pluginName ?? ''}
          currentVersion={changelogTarget?.currentVersion}
          version={changelogTarget?.version ?? null}
        />

        {detectedLoader && (
          <UpdateAllModal
            key={updateAllOpen ? 'open' : 'closed'}
            opened={updateAllOpen}
            onClose={() => setUpdateAllOpen(false)}
            updates={pendingUpdates}
            loader={detectedLoader}
            onDone={(anyUpdated) => {
              if (anyUpdated) markRestartNeeded(server.uuid);
              refresh();
            }}
          />
        )}

        <ConfirmationModal
          opened={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          title={tExt('pages.server.plugins.installed.deleteModal.title', {})}
          confirm={tExt('pages.server.plugins.actions.delete', {})}
          onConfirmed={() => (deleteTarget ? remove(deleteTarget) : undefined)}
        >
          <Text>
            {tReact('pages.server.plugins.installed.deleteModal.content', {
              file: <b>{deleteTarget?.fileName}</b>,
            })}
          </Text>
        </ConfirmationModal>

        <ConfirmationModal
          opened={bulkDeleteOpen}
          onClose={() => setBulkDeleteOpen(false)}
          title={tExt('pages.server.plugins.installed.bulk.deleteTitle', {})}
          confirm={tExt('pages.server.plugins.actions.delete', {})}
          onConfirmed={() => runBulk('delete')}
        >
          <Text>
            {tExt('pages.server.plugins.installed.bulk.deleteContent', {
              count: selectedPlugins.length,
            })}
          </Text>
        </ConfirmationModal>
      </div>
    </PluginsLayout>
  );
}
