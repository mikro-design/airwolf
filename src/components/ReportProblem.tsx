import { Copy, ExternalLink, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { diagnosticReport, type MainDiagnostics, type WindowDiagnostics } from '../lib/diagnostics';

/**
 * Help → Report a problem: a summary the person reads, can edit, and copies
 * or takes to the bug-report form. Airwolf itself sends nothing.
 */
export default function ReportProblem({
  view,
  onClose,
}: {
  view: WindowDiagnostics;
  onClose(): void;
}) {
  const [main, setMain] = useState<MainDiagnostics | null | undefined>(
    window.diagnostics ? undefined : null,
  );
  const [text, setText] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    window.diagnostics
      ?.collect()
      .then((collected) => live && setMain(collected))
      .catch(() => live && setMain(null));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    // view is read once: the report describes the moment the dialog opened.
    if (main !== undefined) setText(diagnosticReport(main, view));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [main]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal small-modal report-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">HELP</span>
            <h2 id="report-title">Report a problem</h2>
          </div>
          <button className="icon-button" aria-label="Close report" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p className="report-intro">
          Airwolf sends nothing by itself. Read this summary before sharing it, and edit it if you
          like: it holds versions, the receiver settings and recent messages. Packet bytes, keys,
          serial numbers, network addresses and home-folder paths are left out. Describe what
          happened in the issue form.
        </p>
        <textarea
          aria-label="Diagnostic summary"
          className="report-text"
          value={main === undefined ? 'Collecting…' : text}
          readOnly={main === undefined}
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            setCopied(false);
          }}
        />
        <div className="report-actions">
          <button className="button secondary" disabled={!text} onClick={() => void copy()}>
            <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
          </button>
          {window.diagnostics && (
            <button
              className="button primary"
              disabled={!text}
              onClick={() => void window.diagnostics?.report(view.build, text)}
            >
              <ExternalLink size={14} /> Open the issue form
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
