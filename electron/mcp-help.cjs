// Help for agents using the Airwolf MCP server: what Airwolf is, what each
// tool is for, what the fields mean, and what to do when nothing comes back.
// Served by the `help` tool (by topic, with a diagnosis of the current state)
// and as the resource airwolf://help.
'use strict';

const INSTRUCTIONS = `Airwolf is a desktop software-defined-radio (SDR) app. A person runs it with a radio (HackRF One, Pluto+ or an R&S FSW analyzer) and it decodes wireless traffic: BLE, Zigbee/IEEE 802.15.4, Wi-Fi, LTE/5G NR cell broadcasts, LoRa, GPS, EnOcean, Nordic ESB, DSRC tolling, UHF RFID (EPC Gen2), UWB and custom formats. This server gives you READ-ONLY access to what the running app receives, by default.

Radio control is opt-in. Only if the person turned on "Allow agents to control the radio" (Data tee panel) can you choose the radio (HackRF or Pluto+), protocol, frequency, sample rate, HackRF gains, ESB settings and a BLE connection, start or stop the receiver, record IQ, arm a mask trigger and start or stop a Discovery scan: set_receiver, start_receiver, stop_receiver, record_iq, set_mask, start_discovery, stop_discovery. receiver_settings always shows the current settings and whether control is allowed. If it is not allowed, tell the person exactly what to set instead. Never use control to fight the person: if a setting changes under you, they changed it, so stop and ask. Nothing here transmits.

Start with the help tool. With no topic it reports what is happening now and what to do next. Then:
- See what is on the air: spectrum_peaks (live spectrum), or findings and devices (after a Discovery scan).
- Get decoded traffic: recent_packets (what already arrived), or wait_for_packets (block until something matching arrives). Filter by protocol, address or valid_only.
- Change what is received (if allowed): see help topic "control".
- Raw radio samples: iq_takes lists recordings, including "mask trigger" takes recorded automatically when a signal crossed a limit line. export_iq writes a slice as SigMF.

Rules of thumb:
- Trust only integrity="valid" frames as correct bytes. "invalid" means the checksum failed; "unchecked" means the protocol has no checksum.
- Levels are dBFS (relative to the radio's full scale), not calibrated dBm.
- Never claim a channel is empty or that decoding is complete because nothing arrived. You only see the one channel the receiver is tuned to, and only protocols that receiver decodes.`;

const TOPICS = {
  overview: INSTRUCTIONS,

  setup: `Connecting
1. Airwolf must be running on this computer, and Data tee must be ON. Ask the person to click "Data tee" in Airwolf's left sidebar and turn on the switch. It stays on across restarts.
2. This MCP server finds the tee's socket by itself. It reconnects every 2 s, so it works once the tee is on, with no restart needed.
3. Packets arrive only while the receiver runs. The person picks the radio, protocol (left-side buttons such as BLE, Zigbee, Wi-Fi), channel and sample rate, then presses "Start receiver".
4. Replays count too: when the person replays IQ in Airwolf's IQ panel, those packets arrive with source="replay" and the take id.

status tells you: connected (true/false), the error if not, and receiver.state:
- "idle": not receiving. Ask the person to press Start receiver.
- "starting": wait a few seconds.
- "streaming": receiving; receiver.message says what it is doing.
- "error": receiver.message explains the problem. Relay it to the person.`,

  packets: `Packets (recent_packets, wait_for_packets)
Each packet has:
- seq: increasing number, unique for this session. Pass the last seq you saw as since_seq to get only newer ones.
- time: seconds since 1970 (host clock) when the tee sent it.
- source: "live" (from the radio now) or "replay" (decoded from a stored IQ take; take = its id).
- protocol: ble | zigbee | 15p4 | wifi | lte | nr | nbiot | lora | gps | enocean | enocean2 | esb | dsrc | rfid | custom | uwb.
- integrity: "valid" (checksum passed: the bytes are right), "invalid" (checksum failed: corrupted or misdecoded), "unchecked" (the protocol has no checksum).
- hex: the frame bytes as received. BLE: from the access address through the CRC. 802.15.4/Zigbee: the MAC frame including the FCS. Wi-Fi: the 802.11 MAC frame. Addresses inside are mostly little-endian.
- length: byte count. channel, frequencyHz: where it was received. sampleRateHz, firstSample, endSample: its position in the receiver's sample stream.
- Protocol extras when present, for example phy (BLE 1m/2m/coded), wifiRateMbps, wifiPhy, ltePci, lteSfn, lora {sf, bandwidth, …}, uwb {code, prfMhz, …}, malformed (why a frame looked wrong), bleDiscovered.

Filters: protocol; address (hex bytes in any format such as 00:12:4B:00:01, 0x1234 or aabbcc, matched in either byte order anywhere in the frame); valid_only; source.
The server keeps the last 5,000 packets. If status.packetsDroppedByTee > 0, some packets were dropped before reaching you, because the server could not keep up.

Patterns:
- "What devices are around on this channel?" Use recent_packets(valid_only=true, limit=500) and group by addresses in hex.
- "Tell me when X transmits." Use wait_for_packets(address="X", count=1, timeout_s=60).
- "Watch continuously." Loop recent_packets(since_seq=last).`,

  spectrum: `Spectrum and sweeps (spectrum_peaks)
- source="spectrum" (the default): the live FFT across the receiver's sampled band, centered on the hardware's center frequency. It reports the strongest bins, at least 6 dB above the median floor and three bins apart, in dBFS. It only exists while the receiver runs.
- source="sweep": the latest frame of an Explore/Discovery wideband sweep. It gives peak-hold dB, comparable within one sweep only.
A peak is energy, not an identification. Map frequencies to likely users, for example 2402/2426/2480 MHz for BLE advertising, 2405 + 5·(k−11) MHz for 802.15.4 channel k, and 2412 + 5·(n−1) MHz for Wi-Fi channel n. Then ask the person to tune there with the matching protocol to confirm by decoding.`,

  discovery: `Discovery (findings, devices, scan_report)
Discovery is Airwolf's "what is around me" mode, like nmap for radio. It sweeps wide, finds emissions, then tunes the matching decoders.
- findings: the latest report: each emission's frequency and level, likely uses, what each decoder confirmed, the device list, and coverage (the bands swept and the tunings listened to).
- scan_report: the scan as nmap-style text (how it ran, what it did not cover, each device, changes since the baseline). Show it to the person as is.
- devices {protocol?, query?, seen_within_s?, changed?, limit?}: one entry per transmitter heard in a valid (checksum-verified) frame: Wi-Fi access points and clients (SSID, security, Wi-Fi standard), BLE advertisers, scanners and centrals (address type, name, services, company), Zigbee/802.15.4 devices (PAN, short and IEEE address, role), LoRaWAN end devices (DevAddr or DevEUI), LTE and 5G NR cells (operator, PCI), GPS satellites and ESB addresses. Vendor names come from the IEEE MAC registry and Bluetooth SIG company IDs (as Wireshark carries them). When the person kept a baseline, each device new or changed since it is marked (sinceBaseline), the answer lists what changed (an SSID, security, a coordinator opening joining) and the devices gone; changed=true lists only those. Rotating BLE addresses, randomized Wi-Fi client MACs and GPS satellites are not compared. Gone means not heard on a tuning that heard it before; it is listed only once the scan completes.
- device {key}: one entry with every detail; each says whether it was decoded, looked up or inferred.
Start a scan with start_discovery when radio control is allowed (it uses the bands and options set in the Discovery view and stops live reception), or ask the person to run it. profile picks how hard it listens: quick (short listens, at most 12 tunings besides BLE advertising, no GPS: misses more), normal, thorough (twice as long, 5 GHz Wi-Fi and 5G searches, a second listen where devices were heard) or watch (after one normal scan, listens on the same tunings pass after pass until stop_discovery; the sweep is not repeated). The report is final when phase is complete or stopped; in watch, call devices with changed=true or seen_within_s to follow what comes and goes.
Be exact about what it means: a device that is not listed was not heard on the bands and tunings in coverage; that is not proof it is absent. A level marked "channel dBFS" is the tuned channel's peak while the device was heard, not the device alone. Treat "likely use" and inferred details as hypotheses.`,

  iq: `IQ takes (iq_takes, export_iq)
A take is a stored recording of raw radio samples (interleaved I/Q). Fields: id, name, created, samples, sampleRateHz, centerFrequencyHz (the hardware's center frequency, which can differ from the channel), datatype (ci8 for HackRF, ci16_le for Pluto/FSW), reason, packetCount, config (receiver settings).
- reason "limit" / "stopped" / "gap": a manual recording that reached its length, was stopped, or ended at a sample gap.
- reason "mask": recorded automatically by the frequency-mask trigger. trigger = {firstSample, endSample (the FFT window that crossed the mask, in samples within this take), frequencyHz, levelDb, maskDb}. The burst that caused it starts near trigger.firstSample.
export_iq(take, first, end) writes samples [first, end) (end exclusive, in samples within the take) as a SigMF pair (.sigmf-data + .sigmf-meta, with SHA-512) into Airwolf's tee-exports folder. It returns the paths. To export around a mask trigger: first = max(0, trigger.firstSample − margin), end = min(samples, trigger.endSample + margin).`,

  control: `Radio control (opt-in)
The person must turn on "Allow agents to control the radio" in Airwolf's Data tee panel. Without it, every control tool fails with a message saying so; receiver_settings still works. Each change is applied exactly as if the person clicked it, shows in the Airwolf window, and is announced in its notice bar. The person's own changes always win.

- receiver_settings: mode, backend (hackrf | pluto | fsw), protocol, frequencyMHz, sampleRateMsps, HackRF lnaDb/vgaDb/amp, esb {rate, address (null: any), crc} when the protocol is esb, bleConnection {accessAddress, crcInit} or null when it is ble, receiver status, running, recording (IQ take in progress), scanning (Discovery/Forensics running), radioSelected, mask, maskTakes, protocols and radios you may choose, controlAllowed.
  The receiver status says when the radio was unplugged: state "starting" with waitingForDevice true. Reception resumes by itself when the same radio is plugged back in; ask the person to reconnect it.
- set_receiver {radio?, protocol?, frequency_mhz?, sample_rate_msps?, lna_db?, vga_db?, amp?, esb_rate?, esb_address?, esb_crc?, ble_access_address?, ble_crc_init?}: radio is hackrf or pluto (as the Input source; switching stops reception, then check radioSelected and call start_receiver; an R&S FSW needs the person to set it up). protocol is a profile id from receiver_settings.protocols, for example ble, zigbee, 15p4, wifi, lte, nr, nbiot, lora, gps, enocean, esb, dsrc, rfid, uwb or custom. Choosing a protocol also sets its default frequency and sample rate; give frequency_mhz to tune elsewhere (1 to 6000 MHz; UWB to 10000 on an FSW). sample_rate_msps is 8, 10, 16 or 20 (some protocols allow only some). lna_db (0 to 40, steps of 8), vga_db (0 to 62, steps of 2) and amp are HackRF only. ESB (protocol esb): esb_rate 250k, 1m or 2m (default 2m); esb_address 3 to 5 bytes of hex in on-air order, or "" for any address (CRC-16); esb_crc 1 or 2 bytes (CRC-8 needs an address). BLE connection data (protocol ble): ble_access_address (8 hex digits) and ble_crc_init (6 hex digits) together, with frequency_mhz on a data channel (channels 0-36, e.g. 2424 for channel 10); both "" return to advertising plus connection discovery. A running receiver restarts with the new settings within about a second.
- start_receiver / stop_receiver: live reception on the radio the person selected. If none is selected, ask them to choose one.
- record_iq {seconds}: records up to 60 s of raw IQ as a take, as the IQ Capture panel does. Live reception pauses meanwhile. The take then appears in iq_takes.
- set_mask {level_dbfs, low_mhz?, high_mhz?, pre_ms?, post_ms?} or {off: true}: a flat frequency-mask trigger. Every spectrum window above level_dbfs in [low_mhz, high_mhz] (default: the whole sampled band) records IQ from pre_ms before (default 20) to post_ms after (default 80) into a take with reason "mask". Pick the level from spectrum_peaks: a few dB above the floor catches everything new; just below a peak catches that signal's strongest bursts.

Refusals tell you why: an IQ take is recording, a scan is running, no radio is selected, or an argument is out of range.

- start_discovery {profile?} / stop_discovery: a Discovery scan with the settings in its view (help topic "discovery"). Live reception stops while it scans; other control requests are refused until it ends.

Typical loop: receiver_settings, then set_receiver(protocol, frequency), then start_receiver, then wait_for_packets, then stop_receiver when done.`,

  troubleshooting: `When things come back empty
- "Airwolf is not running, or its data tee is off": ask the person to open Airwolf and turn on Data tee (left sidebar).
- connected but receiver.state is "idle": ask them to press Start receiver.
- Streaming but no packets:
  1. Call spectrum_peaks. A flat floor means nothing is on this channel right now: ask for a busier channel or more gain (LNA/VGA).
  2. Strong peaks but no packets: probably the wrong protocol or channel for that signal, or a format this receiver does not decode (for example Wi-Fi 802.11ac/ax, which is counted but not decoded).
  3. Only integrity="invalid" packets: the signal is weak or overloaded. Suggest adjusting gain or moving the antenna.
- "No spectrum yet": the receiver is not running.
- "No Discovery report yet": ask them to run Discovery.
- export_iq failed: check the take id from iq_takes and that 0 ≤ first < end ≤ samples.
Report what you checked and observed. Absence of packets is not proof that nothing is transmitting.`,
};

const ORDER = [
  'overview',
  'setup',
  'packets',
  'spectrum',
  'discovery',
  'iq',
  'control',
  'troubleshooting',
];
const GUIDE = ORDER.map((t) => `## ${t}\n\n${TOPICS[t]}`).join('\n\n');

// What to do next, from what the server can see now.
// control: whether radio control is allowed (true/false), or undefined when
// unknown.
function diagnose(state, control) {
  if (!state.connected)
    return [
      `Not connected: ${state.error ?? 'still connecting to Airwolf'}. This server reconnects by itself every 2 s; call help or status again once the person has turned on Data tee.`,
    ];
  const r = state.status;
  const next = [];
  if (!r || r.state === 'idle')
    next.push(
      control === true
        ? 'Connected, but the receiver is not running. Radio control is allowed: set_receiver, then start_receiver (help topic "control").'
        : 'Connected, but the receiver is not running. Ask the person to choose a protocol and channel in Airwolf and press "Start receiver". Until then, only iq_takes, export_iq and findings (if Discovery ran) have anything.',
    );
  else if (r.state === 'starting')
    next.push('The receiver is starting; try again in a few seconds.');
  else if (r.state === 'error')
    next.push(`The receiver reported an error: "${r.message}". Relay it to the person.`);
  else {
    const live = state.packets.filter((e) => e.source === 'live');
    const protocols = [...new Set(live.map((e) => e.data.protocol))];
    const valid = live.filter((e) => e.data.integrity === 'valid').length;
    next.push(`The receiver is streaming: "${r.message}".`);
    if (live.length)
      next.push(
        `${live.length} live packets buffered (${valid} with valid checksums; protocols: ${protocols.join(', ')}). Use recent_packets, or wait_for_packets for new ones.`,
      );
    else
      next.push(
        'No live packets yet. Use wait_for_packets to wait, or spectrum_peaks to see whether anything is on the air (see help topic "troubleshooting").',
      );
  }
  if (state.finding)
    next.push('A Discovery report is available: call scan_report, devices or findings.');
  if (control !== undefined)
    next.push(
      control
        ? 'Radio control is allowed: you may change the receiver (help topic "control").'
        : 'Radio control is off: the person sets the receiver. They can allow it in the Data tee panel.',
    );
  if (state.dropped)
    next.push(
      `${state.dropped} packets were dropped before reaching this server (it could not keep up).`,
    );
  return next;
}

module.exports = { INSTRUCTIONS, TOPICS, ORDER, GUIDE, diagnose };
