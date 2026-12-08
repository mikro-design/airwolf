// The spectrum panel's heading: title, marker search, mask, trace and layout
// buttons.
import { Maximize2, Waves } from 'lucide-react';
import { maxMarkers } from '../../lib/spectrum-markers';
import type { MaskConfig } from '../../lib/mask';

export interface SpectrumLayout {
  expanded: boolean;
  collapsed: boolean;
  controls: boolean;
}

export default function SpectrumToolbar({
  mode,
  detector,
  markerCount,
  onPeakSearch,
  onAddMarker,
  mask,
  maskOpen,
  onMaskOpen,
  hold,
  persistence,
  onToggle,
  layout,
  onLayout,
}: {
  mode: 'demo' | 'live' | 'import';
  detector: 'peak' | 'mean';
  markerCount: number;
  onPeakSearch: (next: boolean) => void;
  onAddMarker: () => void;
  mask?: { config: MaskConfig | null; takes: number };
  maskOpen: boolean;
  onMaskOpen: (open: boolean) => void;
  hold: boolean;
  persistence: boolean;
  onToggle: (setting: 'hold' | 'persistence') => void;
  layout: SpectrumLayout;
  onLayout: (layout: SpectrumLayout) => void;
}) {
  const { expanded, collapsed, controls } = layout;
  return (
    <div className="panel-heading">
      <div className="panel-title">
        <Waves size={15} /> Spectrum <span className="muted">/</span>{' '}
        <span className="muted normal">Waterfall</span>
      </div>
      <div className="panel-actions">
        <span className="tiny muted">
          {mode === 'demo'
            ? 'SYNTHETIC IQ'
            : mode === 'live'
              ? `HANN · 2,048 FFT · ${detector === 'mean' ? 'MEAN' : 'PEAK'} DETECTOR`
              : 'NO IQ'}
        </span>
        {mode !== 'import' && (
          <>
            <button
              className="text-button"
              onClick={() => onPeakSearch(false)}
              title="Put the active marker (or a new one) on the strongest peak in view"
            >
              Peak search
            </button>
            <button
              className="text-button"
              onClick={() => onPeakSearch(true)}
              disabled={!markerCount}
              title="Move the active marker to the next lower peak in view"
            >
              Next peak
            </button>
            <button
              className="text-button"
              onClick={onAddMarker}
              disabled={markerCount >= maxMarkers}
              title="Add a marker on the strongest peak in view that has none (or at the plot center)"
            >
              Add marker
            </button>
          </>
        )}
        {mask?.config && (
          <span
            className="tag mask-armed"
            role="status"
            aria-label="Mask trigger status"
            title="Every spectrum window above the mask records IQ into a take (IQ panel)."
          >
            Mask armed · {mask.takes} {mask.takes === 1 ? 'take' : 'takes'}
          </span>
        )}
        {mask && (
          <button
            className={`text-button ${mask.config ? 'active' : ''}`}
            onClick={() => onMaskOpen(!maskOpen)}
            aria-expanded={maskOpen}
            title="Record IQ whenever the spectrum rises above a limit line"
          >
            Mask trigger
          </button>
        )}
        <button
          className="text-button"
          onClick={() => {
            onLayout({ ...layout, controls: !controls, collapsed: false });
          }}
          aria-expanded={controls}
        >
          Display settings
        </button>
        <button
          className={`text-button ${hold ? 'active' : ''}`}
          onClick={() => onToggle('hold')}
          aria-pressed={hold}
        >
          Max hold
        </button>
        <button
          className={`text-button ${persistence ? 'active' : ''}`}
          onClick={() => onToggle('persistence')}
          aria-pressed={persistence}
          title="Show how often each level occurs at each frequency, under the live trace"
        >
          Persistence
        </button>
        <button
          className="icon-button"
          title={expanded ? 'Restore spectrum size' : 'Expand spectrum'}
          aria-label={expanded ? 'Restore spectrum size' : 'Expand spectrum'}
          aria-pressed={expanded}
          onClick={() => {
            onLayout({ ...layout, expanded: !expanded, collapsed: false });
          }}
        >
          <Maximize2 size={14} />
        </button>
        <button
          className="text-button"
          onClick={() => {
            onLayout({ expanded: false, collapsed: !collapsed, controls: false });
          }}
          aria-expanded={!collapsed}
        >
          {collapsed ? 'Show spectrum' : 'Hide spectrum'}
        </button>
      </div>
    </div>
  );
}
