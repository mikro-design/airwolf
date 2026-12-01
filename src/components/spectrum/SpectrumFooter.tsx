// Receiver counters and the waterfall colour scale under the spectrum. It
// selects its text from the latest frame, so it renders only when the text
// changes, not for every frame.
import type { Frame } from '../../lib/types';
import { useSpectrum, type SpectrumStore } from '../../lib/spectrum-store';
import { spectrumFooterText } from '../../lib/spectrum-view';

export default function SpectrumFooter({
  store,
  mode,
  selected,
  waterfallFloor,
  waterfallRange,
}: {
  store: SpectrumStore;
  mode: 'demo' | 'live' | 'import';
  selected?: Frame;
  waterfallFloor: number;
  waterfallRange: number;
}) {
  const text = useSpectrum(store, (data) => spectrumFooterText(mode, selected, data));
  return (
    <div className="spectrum-footer">
      <span>{text}</span>
      <div className="color-scale">
        <span>{waterfallFloor}</span>
        <i />
        <span>{waterfallFloor + waterfallRange} dBFS</span>
      </div>
    </div>
  );
}
