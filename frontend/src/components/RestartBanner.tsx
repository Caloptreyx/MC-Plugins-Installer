import { faCircleInfo, faPowerOff } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Group } from '@mantine/core';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import sendPowerAction from '@/api/server/sendPowerAction.ts';
import Button from '@/elements/buttons/Button.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { clearRestartNeeded, useRestartNeeded } from '../lib/restartBanner.ts';
import { useExtTranslations } from '../translations.ts';

/**
 * Shared restart reminder banner shown after plugins are installed, updated, switched, toggled, uploaded, or deleted
 * in the current session. Includes a direct "Restart server" action gated on `control.restart`.
 */
export default function RestartBanner({ mb = 'md' }: { mb?: string | number }) {
  const { t: tExt } = useExtTranslations();
  const server = useServerStore((state) => state.server);
  const { addToast } = useToast();
  const canRestart = useServerCan('control.restart');
  const needed = useRestartNeeded(server.uuid);
  const [restarting, setRestarting] = useState(false);

  if (!needed) return null;

  const restart = async () => {
    setRestarting(true);
    try {
      await sendPowerAction(server.uuid, 'restart');
      clearRestartNeeded(server.uuid);
      addToast(tExt('pages.server.plugins.restart.sent', {}), 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setRestarting(false);
    }
  };

  return (
    <Alert color='blue' variant='light' icon={faCircleInfo} mb={mb}>
      <Group justify='space-between' align='center' gap='sm' wrap='wrap'>
        <Text size='sm'>{tExt('pages.server.plugins.restart.hint', {})}</Text>
        {canRestart && (
          <Button
            size='xs'
            variant='light'
            color='blue'
            leftSection={<FontAwesomeIcon icon={faPowerOff} />}
            loading={restarting}
            onClick={restart}
          >
            {tExt('pages.server.plugins.actions.restartServer', {})}
          </Button>
        )}
      </Group>
    </Alert>
  );
}
