import { useState } from 'react';
import { isAndroid, promptInstall, useCanInstall } from '../install';
import { isStandalone } from '../push';

const DISMISS_KEY = 'cc-install-dismissed';

function wasDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/** Android only: one tap to add the app to the home screen. Hidden inside the installed app and once dismissed. */
export default function InstallCard() {
  const canInstall = useCanInstall();
  const [dismissed, setDismissed] = useState(wasDismissed);

  if (!canInstall || dismissed || !isAndroid() || isStandalone()) return null;

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // private mode: it just shows again next visit
    }
    setDismissed(true);
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-2 p-4 text-sm text-ink-2 ring-1 ring-line">
      <span className="flex items-center gap-2">
        <img src="/icon-192.png" alt="" className="h-8 w-8 rounded-lg" />
        הוסיפו את Class Companion למסך הבית
      </span>
      <span className="flex items-center gap-4">
        <button type="button" onClick={dismiss} className="text-ink-3 hover:underline">
          לא עכשיו
        </button>
        <button type="button" onClick={() => void promptInstall()} className="btn-primary rounded-full px-4 py-2 font-medium text-white hover:brightness-110">
          התקנת האפליקציה
        </button>
      </span>
    </div>
  );
}
