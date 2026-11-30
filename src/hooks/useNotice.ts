import { useEffect, useState } from 'react';

/** The notice bar's message; each one clears itself after 4.5 s. */
export function useNotice() {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(t);
  }, [notice]);
  return [notice, setNotice] as const;
}
