import { useEffect, useState, type RefObject } from 'react';
import type { Protocol } from '../lib/types';

/**
 * The app's modal dialogs: which one is open, Escape to close, Ctrl/⌘ K to
 * filter packets, and a focus trap that makes the rest of the window inert.
 */
export function useDialogs(filterRef: RefObject<HTMLInputElement | null>) {
  const [catalog, setCatalog] = useState(false),
    [teeOpen, setTeeOpen] = useState(false),
    [help, setHelp] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false),
    [reportOpen, setReportOpen] = useState(false),
    [hexModal, setHexModal] = useState(false),
    // The raw-frame input persists while the dialog is closed.
    [hexInput, setHexInput] = useState(''),
    [hexProtocol, setHexProtocol] = useState<Protocol>('zigbee'),
    [hexError, setHexError] = useState('');
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setCatalog(false);
        setTeeOpen(false);
        setHexModal(false);
        setHelp(false);
        setSettingsOpen(false);
        setReportOpen(false);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        filterRef.current?.focus();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (!catalog && !hexModal && !help && !teeOpen && !settingsOpen && !reportOpen) return;
    const regions = document.querySelectorAll<HTMLElement>('.sidebar, .workspace, .statusbar');
    regions.forEach((region) => (region.inert = true));
    const dialog = document.querySelector<HTMLElement>('[role=dialog]');
    const targets = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]') ??
          [],
      ).filter((el) => !el.hasAttribute('disabled'));
    if (!dialog?.contains(document.activeElement)) targets()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = targets(),
        first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', trap);
    return () => {
      regions.forEach((region) => (region.inert = false));
      document.removeEventListener('keydown', trap);
    };
  }, [catalog, hexModal, help, teeOpen, settingsOpen, reportOpen]);
  return {
    catalog,
    setCatalog,
    teeOpen,
    setTeeOpen,
    help,
    setHelp,
    settingsOpen,
    setSettingsOpen,
    reportOpen,
    setReportOpen,
    hex: {
      open: hexModal,
      input: hexInput,
      protocol: hexProtocol,
      error: hexError,
      setInput: setHexInput,
      setProtocol: setHexProtocol,
      setError: setHexError,
      /** Opens the dialog with no error from a previous attempt. */
      show() {
        setHexModal(true);
        setHexError('');
      },
      close() {
        setHexModal(false);
      },
    },
  };
}
