import { faPlug } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Avatar } from '@mantine/core';
import { safeHref } from '../lib/fileRules.ts';

export default function PluginIcon({
  url,
  name,
  size = 64,
}: {
  url: string | null | undefined;
  name: string;
  size?: number;
}) {
  return (
    <Avatar
      src={safeHref(url)}
      alt={name}
      size={size}
      radius='md'
      color='gray'
      variant='light'
      imageProps={{ referrerPolicy: 'no-referrer' }}
    >
      <FontAwesomeIcon icon={faPlug} size={size >= 64 ? 'xl' : 'lg'} />
    </Avatar>
  );
}
