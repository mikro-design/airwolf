import type { ReceiverSettings } from '../../hooks/useReceiverSettings';

/** HackRF front-end gains, RF amplifier and antenna-port power. */
export default function GainControls({ rx }: { rx: ReceiverSettings }) {
  const { lna, vga, amp, antennaPower } = rx;
  return (
    <div className="gain-control">
      <label htmlFor="lna">
        LNA gain <span>{lna} dB</span>
      </label>
      <input
        id="lna"
        type="range"
        min="0"
        max="40"
        step="8"
        value={lna}
        onChange={(e) => rx.setLna(Number(e.target.value))}
      />
      <label htmlFor="vga">
        VGA gain <span>{vga} dB</span>
      </label>
      <input
        id="vga"
        type="range"
        min="0"
        max="62"
        step="2"
        value={vga}
        onChange={(e) => rx.setVga(Number(e.target.value))}
      />
      <label
        className="check"
        title="Front-end amplifier, +14 dB and a lower noise figure. Can overload next to strong transmitters."
      >
        <input type="checkbox" checked={amp} onChange={(e) => rx.setAmp(e.target.checked)} /> RF amp
        (+14 dB)
      </label>
      <label
        className="check"
        title="3.3 V on the antenna port for active antennas such as GPS patches. Never with a DC-shorted antenna or a direct connection to test equipment."
      >
        <input
          type="checkbox"
          checked={antennaPower}
          onChange={(e) => rx.setAntennaPower(e.target.checked)}
        />{' '}
        Antenna power (3.3 V)
      </label>
    </div>
  );
}
