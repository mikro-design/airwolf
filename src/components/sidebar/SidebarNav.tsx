import { Activity, CircleHelp, FolderOpen, Layers, Radio, Search, Share2 } from 'lucide-react';
import { buildRevision } from '../../lib/build';
import { profiles } from '../../lib/protocols';

export type Workspace = 'live' | 'iq' | 'forensics';

/** Brand, workspaces and the app-wide actions at the top of the sidebar. */
export default function SidebarNav({
  workspace,
  iqBusy,
  surveyActive,
  teeOn,
  onHelp,
  onWorkspace,
  onIqWorkspace,
  onOpenCapture,
  onCatalog,
  onTee,
}: {
  workspace: Workspace;
  iqBusy: boolean;
  surveyActive: boolean;
  teeOn: boolean;
  onHelp(): void;
  onWorkspace(workspace: Workspace): void;
  /** Opening the IQ workspace directly shows the newest take. */
  onIqWorkspace(): void;
  onOpenCapture(): void;
  onCatalog(): void;
  onTee(): void;
}) {
  return (
    <>
      <div className="sidebar-brand">
        <div className="brand">
          <span className="brand-symbol">
            <img src="./airwolf-mark.png" alt="" className="brand-logo" />
          </span>
          AIRWOLF
          <span className="version" title={`Build ${buildRevision}`}>
            0.1
          </span>
        </div>
        <button
          className="icon-button"
          title="Workspace help"
          aria-label="Workspace help"
          onClick={onHelp}
        >
          <CircleHelp size={15} />
        </button>
      </div>
      <button
        className={`nav-item ${workspace === 'live' ? 'active' : ''}`}
        onClick={() => onWorkspace('live')}
      >
        <Activity size={17} /> Live analysis
      </button>
      <button
        className={`nav-item ${workspace === 'forensics' ? 'active' : ''}`}
        disabled={iqBusy}
        onClick={() => onWorkspace('forensics')}
      >
        <Search size={17} /> Discovery
      </button>
      <button className={`nav-item ${workspace === 'iq' ? 'active' : ''}`} onClick={onIqWorkspace}>
        <Radio size={17} /> IQ Capture
      </button>
      <button className="nav-item" disabled={iqBusy || surveyActive} onClick={onOpenCapture}>
        <FolderOpen size={17} /> Open capture
      </button>
      <button className="nav-item" onClick={onCatalog}>
        <Layers size={17} /> Protocol catalog <span className="nav-count">{profiles.length}</span>
      </button>
      {window.tee && (
        <button className="nav-item" onClick={onTee}>
          <Share2 size={17} /> Data tee{' '}
          <span className={`nav-count${teeOn ? ' tee-on' : ''}`}>{teeOn ? 'On' : 'Off'}</span>
        </button>
      )}
    </>
  );
}
