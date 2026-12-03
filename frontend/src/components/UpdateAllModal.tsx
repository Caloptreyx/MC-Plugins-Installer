import { faArrowUp, faFileLines, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Group, Stack } from '@mantine/core';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import createBackup from '@/api/server/backups/createBackup.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Switch from '@/elements/input/Switch.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import type { PluginLoader } from '../lib/loaders.ts';
import { fileAvailability, fileFor, isMajorVersionJump, type PluginVersion } from '../lib/catalog.ts';
import { InstallError, installPluginVersion } from '../lib/install.ts';
import { type InstalledPlugin, pluginDisplayName } from '../lib/plugins.ts';
import { useExtTranslations } from '../translations.ts';
import ChangelogModal from './ChangelogModal.tsx';
import { useErrorMessage } from './useErrorMessage.ts';

interface Props {
  opened: boolean;
  onClose: () => void;
  updates: { plugin: InstalledPlugin; version: PluginVersion }[];
  loader: PluginLoader;
  onDone: (anyUpdated: boolean) => void;
}

type Outcome = { state: 'done' } | { state: 'failed'; message: string };

/**
 * Review step before updating several plugins: the user can preview changelogs, optionally create a pre-update backup,
 * and pick which plugins to update one at a time (stopping cleanly on core's pull rate limit).
 */
export default function UpdateAllModal({ opened, onClose, updates, loader, onDone }: Props) {
  const { t: tExt } = useExtTranslations();
  const server = useServerStore((state) => state.server);
  const uuid = server.uuid;
  const errorMessage = useErrorMessage();
  const canCreate = useServerCan('files.create');
  const canUpdate = useServerCan('files.update');
  const canDelete = useServerCan('files.delete');
  const canCreateBackup = useServerCan('backups.create') && server.featureLimits.backups !== 0;

  // Snapshot the updates list when opened so refreshing after a partial run doesn't remove rows mid-modal.
  const [rows] = useState(updates);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>(new Map());
  const [running, setRunning] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const [backupBeforeUpdate, setBackupBeforeUpdate] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [backupDone, setBackupDone] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [changelogTarget, setChangelogTarget] = useState<{
    pluginName: string;
    currentVersion: string | null;
    version: PluginVersion;
  } | null>(null);

  const rowStatus = (plugin: InstalledPlugin, version: PluginVersion) => {
    const file = fileFor(version, loader);
    const availability = fileAvailability(version.source, file);
    const replacingSameName = !!file && plugin.jarName.toLowerCase() === file.filename.toLowerCase();
    const missingUpdatePerm = replacingSameName && !canUpdate;
    const canInstall = availability === 'download' && canCreate && canDelete && !missingUpdatePerm;
    return { availability, missingUpdatePerm, canInstall };
  };

  const selected = rows.filter(
    ({ plugin, version }) =>
      rowStatus(plugin, version).canInstall && !skipped.has(plugin.fileName) && !outcomes.has(plugin.fileName),
  );

  const run = async () => {
    setRunning(true);
    setStopped(null);
    setBackupError(null);

    if (canCreateBackup && backupBeforeUpdate && !backupDone) {
      setCreatingBackup(true);
      try {
        await createBackup(uuid, { name: 'Before plugin updates', ignoredFiles: [] });
        setBackupDone(true);
      } catch (error) {
        setBackupError(tExt('pages.server.plugins.updateAll.backupFailed', { error: httpErrorToHuman(error) }));
        setCreatingBackup(false);
        setRunning(false);
        return;
      }
      setCreatingBackup(false);
    }

    let anyUpdated = false;
    for (const { plugin, version } of selected) {
      try {
        await installPluginVersion(uuid, version, loader, plugin);
        anyUpdated = true;
        setOutcomes((current) => new Map(current).set(plugin.fileName, { state: 'done' }));
      } catch (error) {
        const message = errorMessage(error);
        if (error instanceof InstallError && error.kind === 'rateLimited') {
          // Do not record a permanent failure so the user can retry this plugin right away once the limit resets.
          setStopped(message);
          break;
        }
        if (error instanceof InstallError && (error.kind === 'oldNotRemoved' || error.kind === 'backupLeft')) {
          anyUpdated = true;
        }
        setOutcomes((current) => new Map(current).set(plugin.fileName, { state: 'failed', message }));
      }
    }
    setRunning(false);
    onDone(anyUpdated);
  };

  return (
    <>
      <Modal
        opened={opened}
        onClose={running ? () => undefined : onClose}
        closeOnClickOutside={!running}
        closeOnEscape={!running}
        withCloseButton={!running}
        size='lg'
        title={tExt('pages.server.plugins.updateAll.title', {})}
      >
        <Stack gap='sm'>
          <Text size='sm'>{tExt('pages.server.plugins.updateAll.description', {})}</Text>

          {canCreateBackup && (
            <Switch
              disabled={running || backupDone}
              checked={backupBeforeUpdate}
              onChange={(event) => setBackupBeforeUpdate(event.currentTarget.checked)}
              label={tExt('pages.server.plugins.updateAll.createBackup', {})}
              description={tExt('pages.server.plugins.updateAll.createBackupDescription', {})}
            />
          )}

          {creatingBackup && (
            <Alert color='blue' variant='light'>
              <Group gap='sm' wrap='nowrap'>
                <Spinner size={16} />
                <Text size='sm'>{tExt('pages.server.plugins.updateAll.creatingBackup', {})}</Text>
              </Group>
            </Alert>
          )}

          {backupError && (
            <Alert color='red' icon={faTriangleExclamation}>
              <Text size='sm'>{backupError}</Text>
            </Alert>
          )}

          {rows.map(({ plugin, version }) => {
            const outcome = outcomes.get(plugin.fileName);
            const { availability, missingUpdatePerm, canInstall } = rowStatus(plugin, version);
            const majorJump = isMajorVersionJump(plugin.version?.versionNumber, version.versionNumber);
            const name = pluginDisplayName(plugin);

            return (
              <Group key={plugin.fileName} justify='space-between' wrap='nowrap' gap='xs'>
                <Group gap='xs' wrap='nowrap' style={{ minWidth: 0, flex: 1 }}>
                  <Checkbox
                    disabled={!canInstall || running || !!outcome}
                    checked={canInstall && !skipped.has(plugin.fileName)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSkipped((current) => {
                        const next = new Set(current);
                        if (checked) next.delete(plugin.fileName);
                        else next.add(plugin.fileName);
                        return next;
                      });
                    }}
                    label={tExt('pages.server.plugins.updateAll.row', {
                      plugin: name,
                      from: plugin.version?.versionNumber ?? plugin.fileName,
                      to: version.versionNumber,
                    })}
                    description={outcome?.state === 'failed' ? outcome.message : undefined}
                  />
                  {majorJump && (
                    <Tooltip label={tExt('pages.server.plugins.changelog.majorJumpHint', {})}>
                      <Badge color='orange' variant='light' size='xs'>
                        {tExt('pages.server.plugins.changelog.majorJump', {})}
                      </Badge>
                    </Tooltip>
                  )}
                </Group>
                <Group gap='xs' wrap='nowrap'>
                  <Tooltip label={tExt('pages.server.plugins.actions.viewChangelog', {})}>
                    <ActionIcon
                      size='sm'
                      variant='subtle'
                      color='gray'
                      aria-label={tExt('pages.server.plugins.actions.viewChangelog', {})}
                      onClick={() =>
                        setChangelogTarget({
                          pluginName: name,
                          currentVersion: plugin.version?.versionNumber ?? null,
                          version,
                        })
                      }
                    >
                      <FontAwesomeIcon icon={faFileLines} />
                    </ActionIcon>
                  </Tooltip>
                  {outcome?.state === 'done' ? (
                    <Badge color='green' variant='light' size='sm'>
                      {tExt('pages.server.plugins.updateAll.updated', {})}
                    </Badge>
                  ) : outcome?.state === 'failed' ? (
                    <Badge color='red' variant='light' size='sm'>
                      {tExt('pages.server.plugins.updateAll.failed', {})}
                    </Badge>
                  ) : !canInstall ? (
                    availability === 'download' && missingUpdatePerm ? (
                      <Badge color='red' variant='light' size='sm'>
                        {tExt('pages.server.plugins.updateAll.noUpdatePermission', {})}
                      </Badge>
                    ) : availability === 'none' ? (
                      <Badge color='gray' variant='light' size='sm'>
                        {tExt('pages.server.plugins.availability.none', {})}
                      </Badge>
                    ) : (
                      <Badge color='orange' variant='light' size='sm'>
                        {tExt(
                          `pages.server.plugins.availability.${availability === 'external' ? 'external' : 'manual'}`,
                          {},
                        )}
                      </Badge>
                    )
                  ) : null}
                </Group>
              </Group>
            );
          })}
          {stopped && (
            <Alert color='yellow' icon={faTriangleExclamation}>
              {stopped}
            </Alert>
          )}
          <ModalFooter>
            <Button
              leftSection={<FontAwesomeIcon icon={faArrowUp} />}
              loading={running}
              disabled={selected.length === 0}
              onClick={run}
            >
              {creatingBackup
                ? tExt('pages.server.plugins.updateAll.creatingBackup', {})
                : tExt('pages.server.plugins.updateAll.start', { count: selected.length })}
            </Button>
            <Button variant='default' disabled={running} onClick={onClose}>
              {tExt('pages.server.plugins.actions.close', {})}
            </Button>
          </ModalFooter>
        </Stack>
      </Modal>

      <ChangelogModal
        opened={changelogTarget !== null}
        onClose={() => setChangelogTarget(null)}
        pluginName={changelogTarget?.pluginName ?? ''}
        currentVersion={changelogTarget?.currentVersion}
        version={changelogTarget?.version ?? null}
      />
    </>
  );
}
