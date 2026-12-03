import { faClock, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Center, Divider, Group, ScrollArea, Stack } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import FormattedTimestamp from '@/elements/time/FormattedTimestamp.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerStore } from '@/stores/server.ts';
import { getVersionChangelog, isMajorVersionJump, type PluginVersion } from '../lib/catalog.ts';
import { pluginQueryKeys } from '../lib/queries.ts';
import RichText from '../pages/details/RichText.tsx';
import { useExtTranslations } from '../translations.ts';
import ChannelBadge from './ChannelBadge.tsx';
import { useErrorMessage } from './useErrorMessage.ts';

interface Props {
  opened: boolean;
  onClose: () => void;
  pluginName: string;
  currentVersion?: string | null;
  version: PluginVersion | null;
}

/** Displays a plugin version's release notes, channel badge, publish date and major-version warning. */
export default function ChangelogModal({ opened, onClose, pluginName, currentVersion, version }: Props) {
  const { t: tExt } = useExtTranslations();
  const uuid = useServerStore((state) => state.server.uuid);
  const errorMessage = useErrorMessage();

  const needsFetch = opened && !!version && version.source === 'curseforge';
  const fetched = useQuery({
    queryKey: version ? pluginQueryKeys.changelog(version.source, version.projectId, version.id) : ['noop'],
    queryFn: () => getVersionChangelog(uuid, version!),
    enabled: needsFetch,
    staleTime: 5 * 60 * 1000,
  });

  const majorJump = !!version && isMajorVersionJump(currentVersion, version.versionNumber);
  const content = needsFetch ? (fetched.data?.content ?? '') : (version?.changelog ?? '');
  const format: 'markdown' | 'html' = needsFetch
    ? (fetched.data?.format ?? 'html')
    : (version?.changelogFormat ?? (version?.source === 'spiget' ? 'html' : 'markdown'));

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size='lg'
      title={
        version
          ? tExt('pages.server.plugins.changelog.title', {
              plugin: pluginName,
              version: version.versionNumber,
            })
          : pluginName
      }
    >
      {version && (
        <Stack gap='md'>
          <Group gap='sm' wrap='wrap' align='center'>
            <Text size='sm' ff='monospace' fw={600}>
              {version.versionNumber}
            </Text>
            <ChannelBadge channel={version.channel} />
            {majorJump && (
              <Tooltip label={tExt('pages.server.plugins.changelog.majorJumpHint', {})}>
                <Badge color='orange' variant='light' size='sm'>
                  {tExt('pages.server.plugins.changelog.majorJump', {})}
                </Badge>
              </Tooltip>
            )}
            <Text size='xs' c='dimmed' component='span'>
              <FontAwesomeIcon icon={faClock} /> {tExt('pages.server.plugins.changelog.published', {})}:{' '}
              <FormattedTimestamp timestamp={version.published} />
            </Text>
          </Group>

          <Divider />

          {needsFetch && fetched.isPending ? (
            <Center py='lg'>
              <Spinner />
            </Center>
          ) : needsFetch && fetched.isError ? (
            <Alert color='red' icon={faTriangleExclamation}>
              {errorMessage(fetched.error)}
            </Alert>
          ) : content.trim() ? (
            <ScrollArea.Autosize mah={420} offsetScrollbars>
              <RichText content={content} format={format} />
            </ScrollArea.Autosize>
          ) : (
            <Text size='sm' c='dimmed'>
              {tExt('pages.server.plugins.changelog.empty', {})}
            </Text>
          )}

          <ModalFooter>
            <Button variant='default' onClick={onClose}>
              {tExt('pages.server.plugins.actions.close', {})}
            </Button>
          </ModalFooter>
        </Stack>
      )}
    </Modal>
  );
}
