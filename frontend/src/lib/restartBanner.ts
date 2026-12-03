import { useSyncExternalStore } from 'react';

const dirtyServers = new Set<string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Marks a server as having plugin changes in the current browser session that require a restart. */
export function markRestartNeeded(serverUuid: string) {
  if (!dirtyServers.has(serverUuid)) {
    dirtyServers.add(serverUuid);
    emit();
  }
}

/** Clears the restart reminder banner for a server (e.g. after sending a restart power action). */
export function clearRestartNeeded(serverUuid: string) {
  if (dirtyServers.delete(serverUuid)) {
    emit();
  }
}

/** Whether plugin changes have been made on `serverUuid` during this session. */
export function useRestartNeeded(serverUuid: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => dirtyServers.has(serverUuid),
    () => false,
  );
}
