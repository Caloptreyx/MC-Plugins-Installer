import {
  faCheck,
  faFloppyDisk,
  faShieldHalved,
  faTrash,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Center } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import TitleCard from '@/elements/data-display/TitleCard.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import PasswordInput from '@/elements/input/PasswordInput.tsx';
import TagsInput from '@/elements/input/TagsInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useAdminCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { ProviderDot } from '../components/ProviderMark.tsx';
import { getAdminSettings, saveCurseforgeKey, savePolicySettings, verifyCurseforgeKey } from '../lib/admin.ts';
import { normalizePolicyEntry } from '../lib/policy.ts';
import { pluginQueryKeys } from '../lib/queries.ts';
import { useExtTranslations } from '../translations.ts';

const SETTINGS_KEY = ['dev.caloptreyx.mcplugins', 'admin', 'settings'];

/** Extension configuration page: CurseForge API key and blocked / recommended plugin policies. */
export default function AdminConfigPage() {
  const { t: tExt, tReact } = useExtTranslations();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const canRead = useAdminCan('mcplugins.read');
  const canManage = useAdminCan('mcplugins.manage');
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: getAdminSettings, enabled: canRead });

  const [apiKey, setApiKey] = useState('');
  const [blockedProjects, setBlockedProjects] = useState<string[]>([]);
  const [recommendedProjects, setRecommendedProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState<'save' | 'remove' | 'verify' | 'policies' | null>(null);

  useEffect(() => {
    if (settings.data) {
      setBlockedProjects(settings.data.blockedProjects);
      setRecommendedProjects(settings.data.recommendedProjects);
    }
  }, [settings.data]);

  if (!canRead) {
    return (
      <Alert color='yellow' icon={faTriangleExclamation}>
        {tExt('admin.curseforge.noRead', {})}
      </Alert>
    );
  }
  if (settings.isPending) {
    return (
      <Center py='lg'>
        <Spinner />
      </Center>
    );
  }
  if (settings.isError) {
    return (
      <Alert color='red' icon={faTriangleExclamation}>
        {httpErrorToHuman(settings.error)}
      </Alert>
    );
  }

  const invalidBlocked = blockedProjects.filter((entry) => normalizePolicyEntry(entry) === null);
  const invalidRecommended = recommendedProjects.filter((entry) => normalizePolicyEntry(entry) === null);
  const hasInvalidPolicy = invalidBlocked.length > 0 || invalidRecommended.length > 0;

  const invalidateServerStatus = () =>
    queryClient.invalidateQueries({
      predicate: (query) => pluginQueryKeys.isCurseforgeStatusKey(query.queryKey),
    });

  const run = async (action: 'save' | 'remove' | 'verify') => {
    setBusy(action);
    try {
      if (action === 'verify') {
        await verifyCurseforgeKey(apiKey.trim() || undefined);
        addToast(tExt('admin.curseforge.toast.accepted', {}), 'success');
      } else {
        const saved = await saveCurseforgeKey(action === 'save' ? apiKey.trim() : '');
        queryClient.setQueryData(SETTINGS_KEY, saved);
        await invalidateServerStatus();
        setApiKey('');
        addToast(
          action === 'save' ? tExt('admin.curseforge.toast.saved', {}) : tExt('admin.curseforge.toast.removed', {}),
          'success',
        );
      }
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const savePolicies = async () => {
    if (!canManage || hasInvalidPolicy) return;
    setBusy('policies');
    try {
      const saved = await savePolicySettings({ blockedProjects, recommendedProjects });
      queryClient.setQueryData(SETTINGS_KEY, saved);
      setBlockedProjects(saved.blockedProjects);
      setRecommendedProjects(saved.recommendedProjects);
      await invalidateServerStatus();
      addToast(tExt('admin.policies.toast.saved', {}), 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const configured = settings.data.curseforgeConfigured;

  return (
    <Stack gap='md'>
      <TitleCard
        title='CurseForge'
        icon={<ProviderDot source='curseforge' />}
        rightSection={
          <Badge variant='light' color={configured ? 'green' : 'gray'}>
            {configured ? tExt('admin.curseforge.enabled', {}) : tExt('admin.curseforge.notConfigured', {})}
          </Badge>
        }
      >
        <Stack gap='md'>
          <Text size='sm'>
            {tReact('admin.curseforge.description', {
              console: (
                <Anchor href='https://console.curseforge.com/' target='_blank' rel='noopener noreferrer'>
                  {tExt('admin.curseforge.console', {})}
                </Anchor>
              ),
            })}
          </Text>

          <PasswordInput
            label={configured ? tExt('admin.curseforge.replaceKey', {}) : tExt('admin.curseforge.key', {})}
            placeholder={
              configured ? tExt('admin.curseforge.keepPlaceholder', {}) : tExt('admin.curseforge.pastePlaceholder', {})
            }
            value={apiKey}
            onChange={(event) => setApiKey(event.currentTarget.value)}
            disabled={!canManage}
          />

          <Group>
            <Button
              leftSection={<FontAwesomeIcon icon={faFloppyDisk} />}
              loading={busy === 'save'}
              disabled={!canManage || !apiKey.trim() || busy !== null}
              onClick={() => void run('save')}
            >
              {tExt('admin.curseforge.save', {})}
            </Button>
            <Button
              variant='default'
              leftSection={<FontAwesomeIcon icon={faCheck} />}
              loading={busy === 'verify'}
              disabled={!canManage || (!apiKey.trim() && !configured) || busy !== null}
              onClick={() => void run('verify')}
            >
              {apiKey.trim() ? tExt('admin.curseforge.testKey', {}) : tExt('admin.curseforge.testStoredKey', {})}
            </Button>
            {configured && (
              <Button
                variant='default'
                color='red'
                leftSection={<FontAwesomeIcon icon={faTrash} />}
                loading={busy === 'remove'}
                disabled={!canManage || busy !== null}
                onClick={() => void run('remove')}
              >
                {tExt('admin.curseforge.removeKey', {})}
              </Button>
            )}
          </Group>
        </Stack>
      </TitleCard>

      <TitleCard title={tExt('admin.policies.title', {})} icon={<FontAwesomeIcon icon={faShieldHalved} />}>
        <Stack gap='md'>
          <Text size='sm'>{tExt('admin.policies.description', {})}</Text>

          {/* Calagopus TagsInput has no native disabled prop, so wrap in a disabled fieldset and guard onChange. */}
          <fieldset disabled={!canManage} style={{ border: 0, padding: 0, margin: 0, opacity: canManage ? 1 : 0.6 }}>
            <Stack gap='md'>
              <TagsInput
                label={tExt('admin.policies.blockedLabel', {})}
                description={tExt('admin.policies.blockedDescription', {})}
                placeholder={tExt('admin.policies.blockedPlaceholder', {})}
                value={blockedProjects}
                invalidTags={invalidBlocked}
                onChange={(tags) => {
                  if (!canManage) return;
                  setBlockedProjects(tags);
                }}
              />
              <TagsInput
                label={tExt('admin.policies.recommendedLabel', {})}
                description={tExt('admin.policies.recommendedDescription', {})}
                placeholder={tExt('admin.policies.recommendedPlaceholder', {})}
                value={recommendedProjects}
                invalidTags={invalidRecommended}
                onChange={(tags) => {
                  if (!canManage) return;
                  setRecommendedProjects(tags);
                }}
              />
            </Stack>
          </fieldset>

          {hasInvalidPolicy && (
            <Alert color='red' icon={faTriangleExclamation}>
              <Text size='sm'>{tExt('admin.policies.invalidHint', {})}</Text>
            </Alert>
          )}

          <Group>
            <Button
              leftSection={<FontAwesomeIcon icon={faFloppyDisk} />}
              loading={busy === 'policies'}
              disabled={!canManage || hasInvalidPolicy || busy !== null}
              onClick={() => void savePolicies()}
            >
              {tExt('admin.policies.save', {})}
            </Button>
          </Group>
        </Stack>
      </TitleCard>
    </Stack>
  );
}
