// How the selected take ended, its counts and how to read the timeline.
import type { IqOverview, IqTake } from '../../lib/types';
import type { Span } from '../../lib/iq-selection';

export default function IqTakeNotes({
  take,
  frames,
  plot,
  view,
}: {
  take: IqTake;
  /** Captured frames in the take. */
  frames: number;
  plot: IqOverview | null;
  view: Span;
}) {
  return (
    <>
      <details className="iq-notes">
        <summary>
          {take.reason === 'gap'
            ? 'Stopped before a sample gap · '
            : take.reason === 'limit'
              ? 'Duration reached · '
              : take.reason === 'stopped'
                ? 'Stopped manually · '
                : take.trigger
                  ? `Mask trigger: ${take.trigger.levelDb.toFixed(1)} dBFS over a ${take.trigger.maskDb.toFixed(1)} dBFS mask at ${(take.trigger.frequencyHz / 1e6).toFixed(3)} MHz, ${((take.trigger.firstSample / take.sampleRateHz) * 1000).toFixed(1)} ms in · `
                  : ''}
          {frames} captured frames ·{' '}
          {plot?.envelope.reduce((n, e) => n + e[7], 0).toLocaleString() ?? '…'} clipped samples in
          view{take.synthetic ? ' · generated fixture' : ''}
        </summary>
        <p>
          Drag to select · IN/OUT to trim · Shift+drag to move · arrow keys: 1 sample (Shift: 100).
          Native replay uses only the selected samples. Frame annotations and replay use the same
          receiver; a match is not independent proof of correctness.
        </p>
        <p>
          Spectrogram: peak dBFS/bin, −100 to −30; 2,048-sample Hann windows. LTE frame intervals
          include acquisition and combining context. Frame clips show aggregate original I samples,
          not byte-to-sample mappings.
        </p>
        <p>
          SigMF export preserves the original sample format and values and includes SHA-512,
          settings and completed replay results.{' '}
          {take.imported
            ? 'Removing this take leaves source files intact.'
            : 'Export snippets before removing a take.'}
          {take.packetOverflow ? ` ${take.packetOverflow} captured annotations omitted.` : ''}
        </p>
      </details>
      {view[1] - view[0] < 2048 && (
        <p className="iq-details">Zoomed below one FFT window; spectrogram is blank.</p>
      )}
    </>
  );
}
