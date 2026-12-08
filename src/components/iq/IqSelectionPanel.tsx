// The selected IQ: its waveform with estimated PHY intervals, and what the
// native replay of just those samples recovered. Resizable from above.
import { useState } from 'react';
import { X } from 'lucide-react';
import type { Frame, IqTake, RadioConfig } from '../../lib/types';
import { iqPhySections } from '../../lib/iq';
import { clampSample } from '../../lib/iq-selection';
import type { IqSelection } from '../../hooks/useIqSelection';
import type { IqReplay } from '../../hooks/useIqReplay';
import IqWaveform from '../IqWaveform';

const integrityText = (integrity: Frame['integrity']) =>
  integrity === 'valid' ? 'correct' : integrity === 'invalid' ? 'incorrect' : 'unchecked';

export default function IqSelectionPanel({
  take,
  sel,
  replay: run,
  reference,
  config,
  auto,
  detailHeight,
  onDetailHeight: setDetailHeight,
  onClear,
}: {
  take: IqTake;
  sel: IqSelection;
  replay: IqReplay;
  /** The captured frame the selection was made from, if any. */
  reference: Frame | undefined;
  config: RadioConfig;
  auto: boolean;
  /** Height of the selected IQ panel (px). */
  detailHeight: number;
  onDetailHeight(height: number): void;
  onClear(): void;
}) {
  const [detailScale, setDetailScale] = useState<number | null>(null);
  const { selection, explicit, dragging, selectedPacket, selectPacket } = sel;
  const { current, replay, decoding, recovered, target, resultIndex, setResultIndex } = run;
  const partial =
    reference && (selection[0] > reference.firstSample! || selection[1] < reference.endSample!);
  return (
    <>
      <div
        className="iq-detail-divider"
        role="separator"
        tabIndex={0}
        aria-label="Resize selected IQ"
        aria-orientation="horizontal"
        aria-valuemin={120}
        aria-valuemax={400}
        aria-valuenow={detailHeight}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            const rect = e.currentTarget.parentElement!.getBoundingClientRect();
            setDetailHeight(clampSample(rect.bottom - e.clientY - 116, 120, 400));
          }
        }}
        onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
        onKeyDown={(e) => {
          if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
            e.preventDefault();
            setDetailHeight(clampSample(detailHeight + (e.key === 'ArrowUp' ? 20 : -20), 120, 400));
          }
        }}
      />
      <section
        className="iq-selection-panel"
        aria-label="Selected IQ"
        style={{ height: detailHeight, minHeight: detailHeight }}
      >
        <header>
          <b>Selected IQ{reference ? ` / captured #${reference.id}` : ''}</b>
          <span>
            {explicit
              ? `${(selection[1] - selection[0]).toLocaleString()} samples · ${(((selection[1] - selection[0]) * 1e6) / take.sampleRateHz).toFixed(3)} µs`
              : 'Select a frame or drag a range'}
          </span>
          <button
            className="text-button"
            disabled={!explicit || dragging}
            onClick={run.decodeAgain}
          >
            Decode selection
          </button>
          <button className="icon-button" aria-label="Clear IQ selection" onClick={onClear}>
            <X size={13} />
          </button>
        </header>
        <div className="iq-selection-content">
          <div className="iq-selected-wave">
            {target && iqPhySections(target, take.sampleRateHz).length > 0 && (
              <div className="iq-phy-sections" aria-label="Estimated PHY intervals">
                {iqPhySections(target, take.sampleRateHz).map((section) => {
                  const first = Math.max(selection[0], section.first),
                    end = Math.min(selection[1], section.end);
                  return end > first ? (
                    <span
                      key={section.label}
                      title={`${section.label} · sample ${section.first}–${section.end}; ${target.protocol === 'lte' ? 'transport span includes contributing repetitions and may contain gaps; acquisition context is retained for replay' : 'receiver timing estimate; PHY intervals are not a byte-to-sample map'}`}
                      style={{
                        left: `${((first - selection[0]) * 100) / (selection[1] - selection[0])}%`,
                        width: `${((end - first) * 100) / (selection[1] - selection[0])}%`,
                      }}
                    >
                      {section.label}
                    </span>
                  ) : null;
                })}
              </div>
            )}
            <span>
              I <i /> Q · normalized amplitude
              {explicit && !dragging && run.detailPlot && detailScale !== null
                ? ` · ±${detailScale.toFixed(3)} FS${auto ? ' · auto' : ''}`
                : ''}
            </span>
            <IqWaveform
              overview={explicit && !dragging ? run.detailPlot : null}
              mode="both"
              auto={auto}
              onScale={setDetailScale}
            />
            <small>
              {explicit
                ? `${((selection[0] * 1e6) / take.sampleRateHz).toFixed(3)} → ${((selection[1] * 1e6) / take.sampleRateHz).toFixed(3)} µs`
                : 'Original samples are retained unchanged'}
            </small>
          </div>
          <div className="iq-replay" aria-label="IQ decode result" aria-busy={decoding}>
            {!explicit ? (
              <p>Select IQ to recover frames.</p>
            ) : dragging ? (
              <p>Release to decode this selection…</p>
            ) : decoding ? (
              <p>
                <span className="decode-spinner" /> Decoding selected IQ…
              </p>
            ) : current?.error ? (
              <p role="alert">{current.error}</p>
            ) : (
              <>
                <strong className={recovered.length ? 'valid' : ''}>
                  {recovered.length
                    ? `${recovered.length} frame${recovered.length === 1 ? '' : 's'} recovered`
                    : 'No frame recovered'}
                </strong>
                {reference && !replay?.packets.some((p) => p.referenceIndex === selectedPacket) && (
                  <p>Selected captured frame was not recovered.</p>
                )}
                {recovered.length > 0 && (
                  <select
                    aria-label="Recovered frame"
                    value={resultIndex}
                    onChange={(e) => setResultIndex(Number(e.target.value))}
                  >
                    {resultIndex < 0 && (
                      <option value={-1} disabled>
                        Choose a recovered frame
                      </option>
                    )}
                    {recovered.map((f, i) => (
                      <option key={i} value={i}>
                        #{i + 1} · {f.type} · {f.bytes.length} B ·{' '}
                        {f.protocol === 'gps' ? 'Parity' : 'CRC'} {integrityText(f.integrity)}
                      </option>
                    ))}
                  </select>
                )}
                {target && (
                  <>
                    <code className="iq-recovered-bytes" aria-label="Recovered bytes">
                      {target.bytes
                        .slice(0, 48)
                        .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
                        .join(' ')}
                      {target.bytes.length > 48 ? ' …' : ''}
                    </code>
                    <span className={`integrity ${target.integrity}`} aria-label="Replay integrity">
                      {target.protocol === 'gps' ? 'Parity' : 'CRC'}{' '}
                      {integrityText(target.integrity)}
                    </span>
                    <small>
                      {replay!.packets[resultIndex].referenceIndex !== undefined
                        ? `Bytes match captured #${replay!.packets[resultIndex].referenceIndex! + 1}`
                        : 'No matching captured frame in this interval'}
                    </small>
                  </>
                )}
                {!recovered.length && (
                  <p>
                    Try including the complete burst and more lead-in samples. Energy alone does not
                    identify a packet.
                  </p>
                )}
                {!!replay?.omittedPackets && (
                  <p>{replay.omittedPackets} additional results omitted; select a shorter range.</p>
                )}
                {replay && (
                  <small>
                    {replay.processedSamples.toLocaleString()} samples processed ·{' '}
                    {replay.elapsedMs.toFixed(0)} ms · {replay.config.decoder?.toUpperCase()}
                  </small>
                )}
              </>
            )}
            {(!take.config?.decoder || take.config.decoder === 'none') && (
              <button className="text-button" onClick={run.useReceiverSettings}>
                Use receiver settings ({config.decoder}, {config.frequency} MHz)
              </button>
            )}
            {partial && (
              <p className="iq-trim-warning">Selection cuts the captured frame interval.</p>
            )}
            {reference && (
              <button className="text-button" onClick={() => selectPacket(selectedPacket!)}>
                Include complete frame + context
              </button>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
