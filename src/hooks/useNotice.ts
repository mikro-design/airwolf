import { useEffect, useState } from 'react';
import { recordProblem } from '../lib/diagnostics';

/** The notice bar's message; each one clears itself after 4.5 s. */
export function useNotice() {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    // Help → Report a problem lists recent notices.
    recordProblem('notice', notice);
    const t = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(t);
  }, [notice]);
  return [notice, setNotice] as const;
}
