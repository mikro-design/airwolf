#!/usr/bin/env python3
# SPDX-License-Identifier: BSD-3-Clause
"""airwolf-fsw against a fake R&S FSW on a local socket.

The fake answers the SCPI subset the receiver uses, records every command,
and serves captures holding one tone at a known power. It checks that the
receiver identifies the analyzer, works in a channel of its own, reads the
tone at the right level and bin, reports the time between captures as gap
samples, and on exit (also when stopped mid-transfer) returns the analyzer
to the channel it was on and to local control.
"""
import json
import math
import socket
import struct
import subprocess
import sys
import threading
import time

binary = sys.argv[1]
TONE_OFFSET_HZ = 2e6
TONE_DBM = -30.0


class Fake:
    def __init__(self, idn="Rohde&Schwarz,FSW-43,1331.5003K43/102323,6.20SP1", refuse=None, slow_fetch=False, volts=None,
                 carriers=(), sweep_seconds=0.0, fetch_seconds=0.0):
        # volts: interleaved I,Q floats served in every capture instead of the tone.
        # carriers: (Hz, dBm) seen by a Spectrum channel's sweep over a -100 dBm floor.
        self.idn, self.refuse, self.slow_fetch, self.volts = idn, refuse, slow_fetch, volts
        self.carriers, self.sweep_seconds, self.traces, self.sweeps = list(carriers), sweep_seconds, {}, []
        # fetch_seconds: time each IQ transfer takes, as over a real LAN link.
        self.fetch_seconds = fetch_seconds
        self.log, self.connections, self.logs = [], 0, []
        self.channels = [("IQ", "IQ Analyzer"), ("SANALYZER", "Spectrum"), ("UWB", "UWB")]
        self.active = "Spectrum"
        self.errors = []
        self.settings = {"FREQ:CENT": 1e9, "TRAC:IQ:SRAT": 32e6, "DISP:TRAC:Y:SCAL:RLEV": 0.0, "TRAC:IQ:RLEN": 1001,
                         "FREQ:STAR": 0.0, "FREQ:STOP": 1e9, "SWE:POIN": 1001, "BAND": 1e6}
        self.captured = None
        self.opc_armed, self.aborts, self.trigger, self.armed_at = False, 0, {}, 0.0
        # never_trigger: an IF power trigger that never fires (no signal).
        self.never_trigger = False
        self.server = socket.socket()
        self.server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.server.bind(("127.0.0.1", 0))
        self.server.listen(4)
        self.port = self.server.getsockname()[1]
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            try:
                conn, _ = self.server.accept()
            except OSError:
                return
            self.connections += 1
            self.logs.append([])
            threading.Thread(target=self.serve, args=(conn, self.logs[-1]), daemon=True).start()

    def triggered(self):
        if self.active_type() == "SANALYZER":
            return time.time() >= self.armed_at + self.sweep_seconds
        return self.trigger.get("TRIG:SOUR") == "IMM" or not self.never_trigger

    def active_type(self):
        return next((t for t, n in self.channels if n == self.active), None)

    def sweep(self):
        # Each point's detector covers the span to the next point: a carrier
        # inside it reads at its power; elsewhere the floor (peak above RMS).
        start, stop, n = self.settings["FREQ:STAR"], self.settings["FREQ:STOP"], int(self.settings["SWE:POIN"])
        step = (stop - start) / (n - 1)
        peak, rms = [-95.0] * n, [-100.0] * n
        for hz, dbm in self.carriers:
            k = math.floor((hz - start) / step + 0.5)
            if 0 <= k < n:
                peak[k], rms[k] = dbm, dbm - 1
        self.sweeps.append((start, stop, n, self.settings["BAND"]))
        self.traces = {"TRACE1": peak, "TRACE2": rms}

    def samples(self):
        n = int(self.settings["TRAC:IQ:RLEN"])
        if self.volts is not None:
            values = list(self.volts[: 2 * n]) + [0.0] * max(0, 2 * n - len(self.volts))
            return struct.pack("<%df" % len(values), *values)
        rate = self.settings["TRAC:IQ:SRAT"]
        amplitude = math.sqrt(50 * 1e-3 * 10 ** (TONE_DBM / 10))
        values = []
        for k in range(n):
            phase = 2 * math.pi * TONE_OFFSET_HZ * k / rate
            values += (amplitude * math.cos(phase), amplitude * math.sin(phase))
        return struct.pack("<%df" % len(values), *values)

    def serve(self, conn, log):
        f = conn.makefile("rwb")
        try:
            for raw in f:
                for command in raw.decode().strip().split(";"):
                    log.append(command.strip())
                    self.handle(command.strip(), f)
                f.flush()
        except (OSError, ValueError):
            pass
        finally:
            conn.close()

    def handle(self, c, f):
        self.log.append(c)
        reply = lambda text: f.write((text + "\n").encode())
        if c == "*IDN?":
            reply(self.idn)
        elif c == "*OPT?":
            reply("B24,B500,K149")
        elif c == "*OPC?":
            reply("1")
        elif c == "*OPC":
            self.opc_armed = True
        elif c == "*ESR?":
            done = self.opc_armed and self.triggered()
            if done:
                self.opc_armed = False
            reply("1" if done else "0")
        elif c == "ABOR":
            self.opc_armed = False
            self.aborts += 1
        elif c.startswith("TRIG:"):
            key, value = c.split(" ", 1)
            self.trigger[key] = value
        elif c == "INST?":
            reply({"SANALYZER": "SAN", "IQ": "IQ", "UWB": "UWB"}[next(t for t, n in self.channels if n == self.active)])
        elif c == "INST:LIST?":
            reply(",".join("'%s','%s'" % pair for pair in self.channels))
        elif c.startswith("INST:CRE IQ,"):
            self.channels.append(("IQ", c.split(",", 1)[1].strip("'")))
        elif c.startswith("INST:CRE SAN,"):
            self.channels.append(("SANALYZER", c.split(",", 1)[1].strip("'")))
        elif c.startswith("TRAC:DATA? "):
            values = self.traces[c.split(" ")[1]]
            data = struct.pack("<%df" % len(values), *values)
            header = str(len(data)).encode()
            f.write(b"#" + str(len(header)).encode() + header + data + b"\n")
        elif c.startswith("INST:SEL "):
            self.active = c[9:].strip("'")
        elif c.startswith("INST:DEL "):
            self.channels = [p for p in self.channels if p[1] != c[9:].strip("'")]
        elif c == "SYST:ERR:ALL?":
            reply(",".join(self.errors) if self.errors else '0,"No error"')
            self.errors = []
        elif c.endswith("?") and c[:-1] in self.settings:
            reply(repr(self.settings[c[:-1]]))
        elif c.split(" ")[0] in self.settings:
            key, value = c.split(" ", 1)
            if self.refuse and key == self.refuse:
                self.errors.append('-222,"Data out of range;%s"' % c)
            else:
                self.settings[key] = float(value)
        elif c == "INIT" and self.active_type() == "SANALYZER":
            self.armed_at = time.time()
            self.sweep()
        elif c == "INIT":
            self.armed_at = time.time()
            if self.trigger.get("TRIG:SOUR") == "IMM":
                time.sleep(self.settings["TRAC:IQ:RLEN"] / self.settings["TRAC:IQ:SRAT"])
            if self.captured is None or len(self.captured) != 8 * int(self.settings["TRAC:IQ:RLEN"]):
                self.captured = self.samples()
        elif c.startswith("TRAC:IQ:DATA:MEM? "):
            offset, count = map(int, c.split(" ")[1].split(","))
            data = self.captured[8 * offset : 8 * (offset + count)]
            header = str(len(data)).encode()
            f.write(b"#" + str(len(header)).encode() + header)
            time.sleep(self.fetch_seconds)
            if self.slow_fetch:
                f.write(data[: len(data) // 2])
                f.flush()
                time.sleep(30)
            f.write(data + b"\n")


failures = []


def check(condition, message):
    if not condition:
        failures.append(message)
        print("FAIL:", message)


def wait_for(predicate, seconds=10):
    end = time.time() + seconds
    while time.time() < end:
        if predicate():
            return True
        time.sleep(0.05)
    return False


def left_as_found(fake, label):
    # The clean-up is the last connection's work (a stopped connection's
    # last commands may still be logged in between).
    wait_for(lambda: fake.logs and fake.logs[-1][-2:] == ["@LOC", "*OPC?"])
    check(fake.active == "Spectrum", f"{label}: the analyzer's own channel is selected again")
    check(all(n != "Airwolf" for _, n in fake.channels), f"{label}: the receiver's channel is deleted")
    check(fake.logs and fake.logs[-1][-2:] == ["@LOC", "*OPC?"], f"{label}: the front panel is returned to local control")


# 1. Probe: identity only, no channel created, back to local.
fake = Fake()
probe = subprocess.run([binary, "--uri", f"127.0.0.1:{fake.port}", "--probe"], capture_output=True, text=True, timeout=30)
check(probe.returncode == 0, "probe succeeds: " + probe.stderr)
info = json.loads(probe.stdout or "{}")
check(info.get("type") == "device" and "FSW-43" in info.get("description", ""), "probe names the model")
check(info.get("serial") == "102323" and info.get("validBits") == 16, "probe reports the serial and 16-bit samples")
check(not any(c.startswith("INST:CRE") for c in fake.log), "a probe creates no channel")
check("@LOC" in fake.log, "a probe returns the front panel to local control")

# 2. Not an FSW.
other = Fake(idn="Keysight Technologies,E36312A,MY59003091,2.1.0")
result = subprocess.run([binary, "--uri", f"127.0.0.1:{other.port}", "--probe"], capture_output=True, text=True, timeout=30)
check(result.returncode != 0 and "Not an R&S FSW" in result.stderr, "another instrument is refused: " + result.stderr)

# 3. Refused settings are reported with the analyzer's own error.
refusing = Fake(refuse="DISP:TRAC:Y:SCAL:RLEV")
live_args = ["--live", "--frequency", "2437000000", "--sample-rate", "20000000", "--reference-level", "-20",
             "--capture-samples", "262144", "--decoder", "none", "--stop-on-stdin-eof"]
result = subprocess.run([binary, "--uri", f"127.0.0.1:{refusing.port}", *live_args], input="", capture_output=True, text=True, timeout=30)
check(result.returncode != 0 and "FSW refused the receiver settings" in result.stderr and "-222" in result.stderr,
      "refused settings name the FSW error: " + result.stderr)
left_as_found(refusing, "refused settings")

# 4. Live: level, bin, gaps; then stop.
fake = Fake()
child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", *live_args], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
events = []
deadline = time.time() + 30
while time.time() < deadline and len(events) < 6:
    line = child.stdout.readline()
    if not line:
        break
    event = json.loads(line)
    if event.get("type") == "spectrum":
        events.append(event)
child.stdin.write("stop\n")
child.stdin.flush()
child.wait(timeout=30)
check(child.returncode == 0, "live receiver stops cleanly: " + child.stderr.read())
check(len(events) >= 6, f"spectrum events arrive ({len(events)})")
if events:
    last = events[-1]
    bins = last["bins"]
    peak = max(range(len(bins)), key=lambda k: bins[k])
    expected = round(len(bins) / 2 + TONE_OFFSET_HZ / 20e6 * len(bins))
    check(abs(peak - expected) <= 1, f"the tone lands in bin {expected} (got {peak})")
    # -30 dBm at a -20 dBm reference level reads -10 dBFS.
    check(abs(bins[peak] - (TONE_DBM + 20)) < 0.5, f"the tone reads {TONE_DBM + 20} dBFS (got {bins[peak]:.2f})")
    check(last["sourceGapSamples"] > 0, "the time between captures is reported as gap samples")
    # Gaps count once the capture after them is processed, so they never
    # exceed the samples received (the host would reject the event).
    check(all(e["sourceGapSamples"] < e["samples"] for e in events), "gap samples stay below the samples on the timeline")
    check(last["adcBits"] == 16 and last["centerFrequencyHz"] == 2437000000, "16-bit samples at the tuned frequency")
check(f"INST:CRE IQ,'Airwolf'" in fake.log and "INST:SEL 'Airwolf'" in fake.log, "the receiver works in a channel of its own")
check("FORM REAL,32" in fake.log and "TRAC:IQ:DATA:FORM IQP" in fake.log, "IQ arrives as interleaved 32-bit floats")
left_as_found(fake, "live")

# 4b. Captures much shorter than their transfer: gaps dominate the timeline.
# The transfer takes a fixed 20 ms (a 3.3 ms capture is 512 KB), as over a
# LAN; over localhost it can be fast enough to leave hardly any gap.
fake = Fake(fetch_seconds=0.02)
short = [x if x != "262144" else "65536" for x in live_args]
child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", *short], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
events = []
deadline = time.time() + 30
while time.time() < deadline and len(events) < 12:
    line = child.stdout.readline()
    if not line:
        break
    event = json.loads(line)
    if event.get("type") == "spectrum":
        events.append(event)
child.stdin.write("stop\n")
child.stdin.flush()
child.wait(timeout=30)
check(len(events) >= 12 and all(e["sourceGapSamples"] < e["samples"] for e in events),
      f"short captures: gap samples stay below the samples ({[(e['sourceGapSamples'], e['samples']) for e in events[:4]]})")
check(events and events[-1]["sourceGapSamples"] > events[-1]["samples"] / 2, "short captures: most of the timeline is gaps")
left_as_found(fake, "short captures")

# 4c. An IF power trigger that never fires: the analyzer stays responsive
# (completion is polled, never awaited), and a stop aborts the capture.
fake = Fake()
fake.never_trigger = True
child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", *live_args, "--trigger-level", "-45"], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
wait_for(lambda: fake.log.count("*ESR?") > 20)
check(fake.trigger.get("TRIG:SOUR") == "IFP" and fake.trigger.get("TRIG:LEV:IFP") == "-45", "the IF power trigger is set")
check(float(fake.trigger.get("TRIG:HOLD", "0")) < 0, "the capture starts before its trigger")
started = time.time()
child.stdin.write("stop\n")
child.stdin.flush()
child.wait(timeout=30)
check(child.returncode == 0 and time.time() - started < 5, "a stop while waiting for a trigger ends at once")
check(fake.aborts >= 1, "the waiting capture is aborted")
left_as_found(fake, "untriggered")

# 5. Stopped in the middle of an IQ transfer: restored over a new connection.
slow = Fake(slow_fetch=True)
child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{slow.port}", *live_args], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
wait_for(lambda: any(c.startswith("TRAC:IQ:DATA:MEM?") for c in slow.log))
time.sleep(0.3)
started = time.time()
child.stdin.write("stop\n")
child.stdin.flush()
child.wait(timeout=30)
check(time.time() - started < 10, "a stop during a transfer does not wait for the transfer")
check(slow.connections >= 2, "the analyzer is restored over a new connection")
left_as_found(slow, "stopped mid-transfer")

# 6. Frames decode through the capture bursts, byte for byte. Waveforms come
# from the independent generator and the external Wi-Fi fixture, as in the
# Pluto transport test, sent as the volts an FSW reports.
import pathlib, tempfile
import numpy as np
ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "native/tests/independent"))
import gen

REFERENCE_DBM = -20.0
codes_per_volt = 32767 / math.sqrt(50 * 1e-3 * 10 ** (REFERENCE_DBM / 10))


def narrow(wave):
    # The narrow decoders tune the LO a quarter of the rate above the channel.
    shifted = wave * np.exp(-0.5j * np.pi * np.arange(len(wave)))
    return 480 * shifted


def volts(codes):
    out = np.empty(2 * len(codes))
    out[::2], out[1::2] = codes.real / codes_per_volt, codes.imag / codes_per_volt
    return out


def decode(protocol, frequency, wave, wanted, rate=20000000, extra=()):
    fake = Fake(volts=volts(wave))
    args = ["--live", "--frequency", str(frequency), "--sample-rate", str(rate), "--reference-level", str(REFERENCE_DBM),
            "--capture-samples", "262144", "--decoder", protocol, "--stop-on-stdin-eof", *extra]
    child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", *args], stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    packets = []
    deadline = time.time() + 30
    while time.time() < deadline and len(packets) < 3:
        line = child.stdout.readline()
        if not line:
            break
        event = json.loads(line)
        if event.get("type") == "packet":
            packets.append(event)
    child.stdin.write("stop\n")
    child.stdin.flush()
    child.wait(timeout=30)
    check(len(packets) >= 3, f"{protocol}: a frame in each of three captures ({len(packets)} decoded) {child.stderr.read()}")
    check(all(bytes(p["bytes"]) == wanted for p in packets), f"{protocol}: frames decode byte for byte")
    if protocol == "uwb":
        check(all(p["sampleRateHz"] == 998400000 and p["channel"] == 5 and p["uwb"]["code"] == 9 and p["uwb"]["rateKbps"] == 6810
                  and p["integrity"] == "valid" for p in packets), f"uwb: PHY details reported ({packets[:1]})")
        check(fake.trigger.get("TRIG:SOUR") == "IFP", "uwb: captures start on the IF power trigger")
    # Each capture holds the frame once, at its start: the frames sit a
    # capture plus its gap apart on the timeline, never closer.
    starts = [p["firstSample"] for p in packets]
    check(all(b - a >= 262144 for a, b in zip(starts, starts[1:])), f"{protocol}: one frame per capture, on the capture timeline")
    left_as_found(fake, protocol)


# 802.15.4 HRP UWB at 998.4 MS/s on channel 5, IF-power triggered.
import uwb  # noqa: E402

frame = gen.wpan_frame(bytes.fromhex("61880134127856bc9a0102030405"))
chips, _ = uwb.frame_chips(9, frame)
decode("uwb", 6489600000, 3000 * uwb.waveform(chips, snr_db=15, rng=np.random.default_rng(7)), frame, rate=998400000,
       extra=("--trigger-level", "-40"))

decode("15p4", 2405000000, narrow(gen.oqpsk(frame, 20000000, 900.37)), frame)
fixture = ROOT / "native/tests/fixtures/libcrafter-dsss/dsss-110-short-channel_echo-64.cs8"
raw = np.fromfile(fixture, dtype=np.int8).astype(float) * 16
with tempfile.TemporaryDirectory(prefix="airwolf-fsw-") as tmp:
    baseline = pathlib.Path(tmp) / "wifi.ci8"
    np.fromfile(fixture, dtype=np.int8).tofile(baseline)
    iq_tool = pathlib.Path(binary).with_name("airwolf-iq")
    result = subprocess.run([str(iq_tool), "decode", str(baseline), "0", str(len(raw) // 2), "wifi", "20000000", "2412000000",
                             "2412000000", "1m", str(0x8E89BED6), str(0x555555)], capture_output=True, text=True, check=True)
    wanted = bytes(json.loads(result.stdout)["packets"][0]["bytes"])
    decode("wifi", 2412000000, raw[::2] + 1j * raw[1::2], wanted)

    # 7. A recording is one capture of the requested length, never spliced
    # across a gap: the FSW is asked for all of it at once.
    # Off the half-codes, where float32 rounding may go either way.
    codes = np.arange(-4000, 4000) * 0.5 + 0.2
    fake = Fake(volts=codes / codes_per_volt)
    destination = pathlib.Path(tmp) / "recording"
    result = subprocess.run([binary, "--uri", f"127.0.0.1:{fake.port}", "--live", "--frequency", "2402000000", "--sample-rate", "8000000",
                             "--reference-level", str(REFERENCE_DBM), "--decoder", "none",
                             "--record-iq", str(destination), "--record-samples", "1500000"], input="", capture_output=True, text=True, timeout=60)
    events = [json.loads(line) for line in result.stdout.splitlines()]
    recording = next((e for e in events if e["type"] == "iq-recording"), None)
    check(result.returncode == 0 and recording and recording["samples"] == 1500000 and recording["reason"] == "limit" and not recording["error"],
          f"a 1.5 M-sample recording completes in one capture: {recording} {result.stderr}")
    check("TRAC:IQ:RLEN 1500000" in fake.log, "the recording length is the capture length")
    check(sum(c.startswith("TRAC:IQ:DATA:MEM?") for c in fake.log) == 2, "a long capture is fetched in 1 Mi-sample pieces")
    recorded = np.fromfile(destination, dtype="<i2") if destination.is_file() else np.array([])
    check(recorded.size == 3000000 and np.array_equal(recorded[: codes.size], np.rint(codes).astype("<i2")),
          "recorded codes are the FSW volts at the reference-level scale")
    left_as_found(fake, "recording")

# 8. Frequency-mask trigger in the shared live loop (the Pluto's too): each
# capture holds one strong 1 ms burst at +1 MHz; every capture triggers once,
# and each recording is exactly the served codes around its burst.
with tempfile.TemporaryDirectory(prefix="airwolf-fsw-mask-") as tmp:
    rate, capture, burst = 8000000, 1000000, (500000, 508000)
    rng = np.random.default_rng(11)
    codes = rng.integers(-3, 4, size=capture) + 1j * rng.integers(-3, 4, size=capture) + (0.2 + 0.2j)
    t = np.arange(*burst) / rate
    codes[burst[0]:burst[1]] += np.rint(3000 * np.exp(2j * np.pi * 1e6 * t))
    expected = np.empty(2 * capture, dtype="<i2")
    expected[::2], expected[1::2] = np.rint(codes.real), np.rint(codes.imag)
    fake = Fake(volts=volts(codes))
    folder = pathlib.Path(tmp) / "takes"
    folder.mkdir()
    pre = post = rate // 50  # 20 ms
    child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", "--live", "--frequency", "2402000000", "--sample-rate", str(rate),
                              "--reference-level", str(REFERENCE_DBM), "--capture-samples", str(capture), "--decoder", "none",
                              "--retain-iq", "--stop-on-stdin-eof", "--mask", "2402500000:-50,2403500000:-50", "--mask-dir", str(folder),
                              "--mask-pre-samples", str(pre), "--mask-post-samples", str(post)],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    triggers, deadline = [], time.time() + 30
    while time.time() < deadline and len(triggers) < 3:
        line = child.stdout.readline()
        if not line:
            break
        event = json.loads(line)
        if event.get("type") == "mask-trigger":
            triggers.append(event)
    child.stdin.write("stop\n")
    child.stdin.flush()
    child.wait(timeout=30)
    check(len(triggers) == 3 and all(not e["error"] for e in triggers), f"mask: one trigger per capture ({triggers}) {child.stderr.read()[-300:]}")
    for e in triggers:
        data = np.fromfile(e["path"], dtype="<i2") if e["path"] else np.array([], dtype="<i2")
        n = data.size // 2
        # Where in the capture the recording starts: the unique offset at
        # which its first samples match the served codes.
        starts = [k for k in range(capture - 64) if np.array_equal(expected[2 * k:2 * k + 128], data[:128])] if n >= 64 else []
        k = starts[0] if len(starts) == 1 else -1
        check(n == e["endSample"] - e["firstSample"] and k >= 0 and np.array_equal(data, expected[2 * k:2 * (k + n)]),
              f"mask: recording {e['trigger']} is the served codes exactly (offset {starts[:3]})")
        # Post-trigger time runs from the trigger (the burst's first window).
        check(k >= 0 and k <= burst[0] - pre and k + n >= burst[0] + post and k + n >= burst[1],
              f"mask: recording {e['trigger']} holds the burst, 20 ms before and after its start ({k}..{k + n})")
        check(abs(e["frequencyHz"] - 2403000000) <= 8000, f"mask: trigger {e['trigger']} at the burst frequency ({e['frequencyHz']})")
    left_as_found(fake, "mask trigger")

# 9. Explore sweep: the FSW sweeps in a Spectrum channel of its own, two
# trace points per 39.0625 kHz bin at 10 kHz RBW, in pieces of at most
# 1,000 MHz, and the frames carry the HackRF's bins with 0 dBFS at the
# reference level. Carriers land in their bins, across a piece boundary too.
import base64


def decode_bins(text, bins):
    q = base64.b64decode(text)[:bins]
    return [b / 2 - 127.5 if b else None for b in q]


BIN = 20e6 / 2048 * 4
fake = Fake(carriers=[(2441e6, -40.0), (1100e6, -55.0), (150e6, -60.0)])
child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", "--reference-level", "-20", "--sweep", "100:1200,2400:2480",
                          "--stop-on-stdin-eof"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
frames = []
deadline = time.time() + 30
while time.time() < deadline and len(frames) < 6:
    line = child.stdout.readline()
    if not line:
        break
    frames.append(json.loads(line))
_, err = child.communicate("stop\n", timeout=30)
code = child.returncode
check(code == 0 and len(frames) == 6, f"sweep: six frames, clean exit ({len(frames)}, {code}) {err[-300:]}")
if len(frames) == 6:
    last = frames[-1]
    check(all(f["version"] == 1 and f["type"] == "sweep" and f["referenceLevelDbm"] == -20 and f["rbwHz"] == 10000
              and f["binHz"] == BIN for f in frames), "sweep: frames name the reference level and RBW")
    check([f["passes"] for f in frames] == [0, 0, 1, 1, 1, 2], f"sweep: a pass is all three pieces ({[f['passes'] for f in frames]})")
    r = last["ranges"]
    # startHz is sent to 0.1 Hz.
    check([(round(x["startHz"], 1), x["bins"]) for x in r] == [(round(100e6 - 20e6 / 4096, 1), 28160), (round(2400e6 - 20e6 / 4096, 1), 2048)],
          f"sweep: the HackRF's ranges and bins ({[(x['startHz'], x['bins']) for x in r]})")
    # Three pieces: 1000 MHz and 100 MHz of the first range, then the second.
    check([(s[2], s[3]) for s in fake.sweeps[:3]] == [(51200, 10000.0), (5120, 10000.0), (4096, 10000.0)],
          f"sweep: points and RBW per piece ({fake.sweeps[:3]})")
    first = 100e6 - 20e6 / 4096
    check(abs(fake.sweeps[0][0] - (first + BIN / 4)) < 1e-3 and abs(fake.sweeps[1][0] - (first + 25600 * BIN + BIN / 4)) < 1e-3,
          "sweep: each piece's first point is a quarter bin into its first bin")
    # A frame carries the bins measured since the one before; merge them, as
    # Explore does.
    def merged(index, key):
        out = [None] * r[index]["bins"]
        for f in frames:
            for k, v in enumerate(decode_bins(f["ranges"][index][key], r[index]["bins"])):
                if v is not None:
                    out[k] = v
        return out
    check(all(v is not None for i in (0, 1) for key in ("peak", "mean") for v in merged(i, key)),
          "sweep: every bin is measured each pass")
    check(all(sum(v is not None for v in decode_bins(f["ranges"][0]["peak"], 28160)) in (0, 2560, 25600) for f in frames),
          "sweep: each frame carries the piece just swept")
    for hz, dbm, index in ((2441e6, -40.0, 1), (1100e6, -55.0, 0), (150e6, -60.0, 0)):
        x = r[index]
        peak, mean = merged(index, "peak"), merged(index, "mean")
        i = math.floor((hz - x["startHz"]) / BIN)
        carriers = {math.floor((h - x["startHz"]) / BIN) for h, _, j in ((2441e6, 0, 1), (1100e6, 0, 0), (150e6, 0, 0)) if j == index}
        others = [v for k, v in enumerate(peak) if k not in carriers]
        check(peak[i] == dbm + 20 and abs(mean[i] - (dbm + 20 - 1 - 10 * math.log10(2))) < 0.6 and max(others) == -75.0,
              f"sweep: {hz / 1e6:.0f} MHz at {dbm + 20} dBFS in bin {i} (peak {peak[i]}, mean {mean[i]}, others max {max(others)})")
    floor = merged(1, "mean")
    del floor[math.floor((2441e6 - r[1]["startHz"]) / BIN)]
    check(set(floor) == {-80.0}, f"sweep: the RMS floor reads -80 dBFS ({set(floor)})")
check(any(c == "INST:CRE SAN,'Airwolf'" for c in fake.log), "sweep: in a Spectrum channel of its own")
left_as_found(fake, "sweep")

# A stop aborts a sweep in progress, and the analyzer is left as found.
fake = Fake(sweep_seconds=60)
child = subprocess.Popen([binary, "--uri", f"127.0.0.1:{fake.port}", "--reference-level", "-20", "--sweep", "2400:2480",
                          "--stop-on-stdin-eof"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
wait_for(lambda: any(c == "INIT" for c in fake.log))
began = time.time()
child.communicate("stop\n", timeout=30)
code = child.returncode
check(code == 0 and time.time() - began < 5 and fake.aborts >= 1, f"sweep: a stop ends a long sweep at once ({code}, {time.time() - began:.1f} s)")
left_as_found(fake, "stopped sweep")

# Captures after a sweep in the same session are not this worker's job, but
# a Spectrum channel left by a crashed session is replaced by an IQ one.
fake = Fake()
fake.channels.append(("SANALYZER", "Airwolf"))
result = subprocess.run([binary, "--uri", f"127.0.0.1:{fake.port}", "--live", "--frequency", "2402000000", "--sample-rate", "8000000",
                         "--reference-level", "-20", "--decoder", "none", "--stop-on-stdin-eof"], input="", capture_output=True, text=True, timeout=60)
check(any(c == "INST:CRE IQ,'Airwolf'" for c in fake.log) and any(c == "INST:DEL 'Airwolf'" for c in fake.log),
      f"a leftover Spectrum channel of ours is replaced by an I/Q one {result.stderr[-200:]}")

if failures:
    sys.exit(f"{len(failures)} FSW receiver check(s) failed")
print("FSW receiver checks passed")
