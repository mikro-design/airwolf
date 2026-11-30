import { useEffect, useState } from 'react';

/** Whether the data tee is on, for the sidebar's On/Off badge. */
export function useTeeEnabled() {
  const [teeOn, setTeeOn] = useState(false);
  useEffect(() => {
    const bridge = window.tee;
    if (!bridge) return;
    const off = bridge.onState((state) => setTeeOn(state.enabled));
    bridge.state().then(
      (state) => setTeeOn(state.enabled),
      () => {},
    );
    return off;
  }, []);
  return teeOn;
}
