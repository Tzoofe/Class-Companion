import { useSyncExternalStore } from 'react';

/**
 * Android (Chrome, Samsung Internet, Edge) fires `beforeinstallprompt` when the app can be installed.
 * We keep the event so a button can open the install dialog later. iPhones never fire it: there the
 * notifications card explains Safari's "Add to Home Screen" instead.
 */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Called once at startup, before React renders, so the event isn't missed. */
export function listenForInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button instead of the browser's mini-bar
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
}

export const isAndroid = () => /Android/i.test(navigator.userAgent);

/** True while the browser is ready to install the app. */
export function useCanInstall() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => deferred !== null,
  );
}

/** Opens the browser's install dialog. Must run from a tap. Returns true if the user installed. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null; // each event can be used once
  notify();
  await e.prompt();
  return (await e.userChoice).outcome === 'accepted';
}
