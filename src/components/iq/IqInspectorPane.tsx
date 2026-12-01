// The selection inspector beside the IQ desk, with its resize handle: fields
// of the recovered frame chosen in the replay result.
import type { RefObject } from 'react';
import type { Frame } from '../../lib/types';
import { clampSample } from '../../lib/iq-selection';
import type { IqReplay } from '../../hooks/useIqReplay';
import Inspector from '../Inspector';

export default function IqInspectorPane({
  width,
  onWidth,
  body,
  replay: { decoding, target, inspectorFrame, needsDissection, detailed },
  reference,
  onNotice,
}: {
  width: number;
  onWidth(width: number): void;
  /** The IQ body, whose right edge the divider is dragged against. */
  body: RefObject<HTMLDivElement | null>;
  replay: IqReplay;
  reference: Frame | undefined;
  onNotice(message: string): void;
}) {
  return (
    <>
      <div
        className="iq-inspector-divider"
        role="separator"
        tabIndex={0}
        aria-label="Resize IQ inspector"
        aria-orientation="vertical"
        aria-valuemin={300}
        aria-valuemax={650}
        aria-valuenow={width}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            onWidth(clampSample(body.current!.getBoundingClientRect().right - e.clientX, 300, 650));
        }}
        onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            onWidth(clampSample(width + (e.key === 'ArrowLeft' ? 20 : -20), 300, 650));
          }
        }}
      />
      <aside className="iq-inspection">
        <div className="iq-inspect-heading">
          <b>Selection inspector</b>
          <small>
            {decoding
              ? 'Waiting for native IQ replay'
              : target
                ? 'Recovered from selected IQ'
                : 'Choose IQ to inspect recovered fields'}
          </small>
          {reference && (
            <span>
              Captured #{reference.id} · {reference.type} · {reference.bytes.length} B
            </span>
          )}
        </div>
        <Inspector
          expanded={false}
          onExpand={() => onWidth(width === 650 ? 360 : 650)}
          frame={inspectorFrame}
          loading={needsDissection && !detailed}
          decodeStatus={
            detailed?.error ? `Detailed decoding unavailable: ${detailed.error}` : undefined
          }
          onNotice={onNotice}
          hideIqLink
        />
      </aside>
    </>
  );
}
