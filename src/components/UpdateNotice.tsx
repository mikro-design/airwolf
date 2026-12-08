import { Download, X } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { settings } from '../lib/settings';
import { updates } from '../lib/updates';

/** Checks for a newer release once at launch (if allowed) and offers its page. */
export default function UpdateNotice() {
  const state = useSyncExternalStore(updates.subscribe, updates.state);
  const dismissed = useSyncExternalStore(settings.subscribe, settings.dismissedUpdate);
  useEffect(() => {
    if (updates.supported() && settings.updateCheck()) void updates.check(true);
  }, []);
  if (state.status !== 'available' || state.latest === dismissed) return null;
  return (
    <div className="update-notice" role="status">
      <span>
        Airwolf <b>{state.latest}</b> is available (this is {state.current}).
      </span>
      <button className="text-button" onClick={() => updates.open(state.url)}>
        <Download size={13} /> Release page
      </button>
      <button
        className="icon-button"
        aria-label="Dismiss update notice"
        title="Hide until the next release"
        onClick={() => settings.dismissUpdate(state.latest)}
      >
        <X size={14} />
      </button>
    </div>
  );
}
