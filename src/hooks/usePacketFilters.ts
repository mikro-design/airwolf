import { useCallback, useMemo, useState } from 'react';
import { matchesAddress, parseAddressFilter } from '../lib/address-filter';
import { flattenFields } from '../lib/dissection';
import type { Field, Frame } from '../lib/types';

// Live batches re-run the filter over every retained frame; flatten each field tree once.
const fieldSearchCache = new WeakMap<Field[], string>();
function fieldSearchText(fields: Field[]) {
  let text = fieldSearchCache.get(fields);
  if (text === undefined) {
    text = flattenFields(fields)
      .map((field) => field.value)
      .join(' ')
      .toLowerCase();
    fieldSearchCache.set(fields, text);
  }
  return text;
}

/** The packet list's view: text, integrity and device-address filters, layout and following. */
export function usePacketFilters(frames: Frame[], profileId: string, followInitially: boolean) {
  const [query, setQuery] = useState(''),
    // Device-address filter per protocol, so switching protocol keeps each one.
    [addressFilters, setAddressFilters] = useState<Record<string, string>>({}),
    [integrity, setIntegrity] = useState('all'),
    [view, setView] = useState<'table' | 'frames'>('table');
  const [followLatest, setFollowLatest] = useState(followInitially);
  const changePacketFollow = useCallback((enabled: boolean) => {
    setFollowLatest(enabled);
  }, []);
  const addressFilter = addressFilters[profileId] ?? '';
  const setAddressFilter = (value: string) =>
    setAddressFilters((all) => ({ ...all, [profileId]: value }));
  const addressEntries = useMemo(() => parseAddressFilter(addressFilter), [addressFilter]);
  const filtered = useMemo(() => {
    const search = query.toLowerCase();
    if (!search && integrity === 'all' && !addressEntries.length) return frames;
    return frames.filter(
      (f) =>
        (integrity === 'all' || f.integrity === integrity) &&
        matchesAddress(f, addressEntries) &&
        (!search ||
          `${f.protocol} ${f.source} ${f.destination} ${f.type} ${f.summary} ${f.id} `
            .toLowerCase()
            .concat(fieldSearchText(f.fields))
            .includes(search)),
    );
  }, [frames, query, integrity, addressEntries]);
  return {
    query,
    setQuery,
    integrity,
    setIntegrity,
    addressFilter,
    setAddressFilter,
    view,
    setView,
    followLatest,
    changePacketFollow,
    filtered,
    /** A new session starts unfiltered. */
    clearTextFilters() {
      setQuery('');
      setIntegrity('all');
    },
  };
}

export type PacketFilters = ReturnType<typeof usePacketFilters>;
