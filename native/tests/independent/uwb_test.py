"""IEEE 802.15.4 HRP UWB receiver against the independent transmitter (uwb.py).

Usage: uwb_test.py path/to/airwolf-uwb-feed

Known answers come from IEEE DCN 15-20-0002-01-004z BPRF set 1 (code 9,
SFD 0, PHR at 0.85 Mb/s, 20 octets 0xBABE...): its PHR, RS parity and the
first convolutional outputs, as decoded chip for chip from the official
vector. The vectors themselves are not redistributed.

The channel is the generator's raised-cosine pulse, optional multipath,
shared-crystal clock and carrier error, AWGN at 998.4 MS/s and signed 16-bit
quantization. It does not model a real transceiver's pulse, an analyzer's
front end or interference beyond one tone. Thresholds are regression gates,
not receiver sensitivity figures.
"""
import os
import subprocess
import sys
import tempfile
import zlib

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import uwb  # noqa: E402

FEED = sys.argv[1]
failures = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({detail})" if detail else ""))
    if not ok:
        failures.append(name)


def psdu(length, salt=0):
    data = bytes((i * 7 + 3 + salt) & 255 for i in range(length - 2))
    return data + uwb.fcs16(data)


def run(x, center_hz=6489.6e6, chunk=1048576, gap_at=None):
    with tempfile.NamedTemporaryFile(suffix=".ci16", delete=False) as f:
        uwb.ci16(x).tofile(f)
        name = f.name
    try:
        args = [FEED, name, str(int(round(center_hz))), str(chunk)] + ([str(gap_at)] if gap_at else [])
        r = subprocess.run(args, capture_output=True, text=True, timeout=120)
    finally:
        os.unlink(name)
    if r.returncode:
        raise RuntimeError(r.stderr)
    stats = dict(kv.split("=") for kv in r.stderr.split())
    frames = []
    for line in r.stdout.splitlines():
        f = line.split()
        frames.append(dict(first=int(f[0]), end=int(f[1]), rmarker=float(f[2]), code=int(f[3]), rate=int(f[4]),
                           phr_rate=int(f[5]), sfd=f[6], sts=f[7] == "1", fcs=int(f[8]), rs=int(f[9]),
                           preamble=int(f[10]), preamble_field=int(f[11]), ranging=f[12] == "1",
                           cfo=float(f[13]), psdu=bytes.fromhex(f[14])))
    return frames, {k: int(v) for k, v in stats.items()}


# Known answers.
check("CRC-16 check string", uwb.fcs16(b"123456789") == bytes([0x89, 0x21]))
babe = (bytes.fromhex("babe") * 10)[:20]
check("PHR, BPRF set 1", "".join(map(str, uwb.phr_bits(20, 6810, 64))) == "1000101000001110011")
bits = [(b >> i) & 1 for b in babe for i in range(8)]
check("RS parity, BPRF set 1",
      "".join(map(str, uwb.reed_solomon(bits)[160:])) == "111110100110010011010001000011110011110001000010")
check("scrambler, code 9", "".join(map(str, uwb.scrambler(9, 32))) == "01000010011110111000110100011001")

# Modes, each decoded byte for byte with its metadata.
modes = [
    ("BPRF code 9, SFD 0", dict(code=9), {}),
    ("BPRF code 10, SFD 2, PHR 6.81", dict(code=10, sfd=2, phr_rate=6810), {}),
    ("BPRF code 11, SP1 STS, 127 octets", dict(code=11, sfd=2, sp1=True, length=127), {}),
    ("code 12, +20 ppm", dict(code=12), dict(ppm=20)),
    ("code 12, -20 ppm", dict(code=12), dict(ppm=-20)),
    ("code 9, 0.85 Mb/s", dict(code=9, data_rate=850), {}),
    ("code 9, 27.24 Mb/s", dict(code=9, data_rate=27240), {}),
    ("code 9, 0.11 Mb/s, long SFD", dict(code=9, data_rate=110, phr_rate=110, sfd="long", length=12), {}),
    ("code 3 (15.6 MHz), 0.85 Mb/s", dict(code=3, data_rate=850), {}),
    ("code 4 (15.6 MHz), 6.81 Mb/s", dict(code=4, data_rate=6810), {}),
    ("SFD selector 1", dict(code=9, sfd=1), {}),
    ("SFD selector 3", dict(code=9, sfd=3), {}),
    ("SFD selector 4, ranging, 16-symbol preamble", dict(code=21, sfd=4, sync=16, ranging=1), {}),
    ("multipath", dict(code=9), dict(taps=[(0, 1), (3.3, 0.6j), (11, -0.4)])),
]
for name, frame, channel in modes:
    frame = dict(frame)
    length = frame.pop("length", 21)
    data = psdu(length, salt=len(name))
    chips, _ = uwb.frame_chips(frame.pop("code"), data, **frame)
    x = uwb.waveform(chips, snr_db=channel.get("snr", 10), ppm=channel.get("ppm", 0), taps=channel.get("taps"),
                     rng=np.random.default_rng(len(name)))
    got, stats = run(x)
    want = dict(dict(code=9, sfd=0, phr_rate=850, data_rate=6810, sp1=False, sync=64, ranging=0), **frame)
    ok = len(got) == 1 and got[0]["psdu"] == data
    if ok:
        g = got[0]
        ok = (g["rate"] == want["data_rate"] and g["phr_rate"] == want["phr_rate"] and g["sfd"] == str(want["sfd"])
              and g["sts"] == want["sp1"] and g["preamble_field"] == want["sync"] and g["ranging"] == bool(want["ranging"])
              and g["fcs"] == 16 and g["rs"] == 0)
    check(name, ok, f"{stats} {got[0] if got else ''}")

# Carrier offset estimate: 20 ppm of 6489.6 MHz.
data = psdu(21)
chips, fields = uwb.frame_chips(12, data)
got, _ = run(uwb.waveform(chips, ppm=20, snr_db=10))
check("carrier offset estimate", len(got) == 1 and abs(got[0]["cfo"] - 129792) < 3000, got[0]["cfo"] if got else None)
# RMARKER: the first chip after the SFD, at 1 us delay + chips / 499.2 MHz.
got, _ = run(uwb.waveform(chips, snr_db=20, delay_s=1e-6))
expected = (1e-6 + fields["phr"] / uwb.CHIP_RATE) * 998.4e6
check("RMARKER within a sample", len(got) == 1 and abs(got[0]["rmarker"] - expected) < 1.0,
      f"{got[0]['rmarker'] if got else None} vs {expected:.2f}")

# Reed-Solomon: 21 octets is one shortened block whose symbols align with
# the transmitted bits, so whole symbols can be corrupted.
data = psdu(21)
for errors, decoded in (((3,), True), ((0, 5, 9, 30), True), ((0, 5, 9, 30, 33), False)):
    chips, _ = uwb.frame_chips(9, data, rs_errors=errors)
    got, stats = run(uwb.waveform(chips, snr_db=20))
    if decoded:
        check(f"RS corrects {len(errors)} symbol errors", len(got) == 1 and got[0]["psdu"] == data and got[0]["rs"] == len(errors))
    else:
        check(f"RS refuses {len(errors)} symbol errors", not got and stats["crc_failures"] == 1, str(stats))
# A frame with a wrong FCS is counted, not reported.
bad = data[:-1] + bytes([data[-1] ^ 1])
chips, _ = uwb.frame_chips(9, bad)
got, stats = run(uwb.waveform(chips, snr_db=20))
check("bad FCS counted, not reported", not got and stats["crc_failures"] == 1, str(stats))
# CRC-32 FCS.
body = psdu(21)[:-4]
data32 = body + zlib.crc32(body).to_bytes(4, "little")
chips, _ = uwb.frame_chips(9, data32)
got, _ = run(uwb.waveform(chips, snr_db=20))
check("4-octet FCS", len(got) == 1 and got[0]["psdu"] == data32 and got[0]["fcs"] == 32)

# Sensitivity gates: per-sample SNR over 998.4 MS/s, 64-symbol preamble,
# 6.81 Mb/s, +7 ppm.
for snr, need in ((-12, 10), (-15, 8)):
    decoded = 0
    for seed in range(10):
        data = psdu(21, salt=seed)
        chips, _ = uwb.frame_chips(9, data)
        got, _ = run(uwb.waveform(chips, ppm=7, snr_db=snr, rng=np.random.default_rng(100 + seed)))
        decoded += any(g["psdu"] == data for g in got)
    check(f"{snr} dB per sample: {need}/10 or better", decoded >= need, f"{decoded}/10")

# Noise alone, then noise with a strong tone: no frames, no acquisitions.
rng = np.random.default_rng(3)
n = 20_000_000
noise = (rng.standard_normal(n) + 1j * rng.standard_normal(n)) * 0.02
got, stats = run(noise)
check("20 ms of noise", not got and stats["candidates"] == 0, str(stats))
noise += 0.2 * np.exp(2j * np.pi * 13e6 * np.arange(n) / 998.4e6)
got, stats = run(noise)
check("20 ms of noise and a tone", not got and stats["candidates"] == 0, str(stats))
del noise

# A stream of frames on channel 9 with mixed codes and offsets, in odd
# chunks; then a gap inside the third frame loses only that frame.
parts, sent = [], []
for i, code in enumerate((9, 3, 11, 4, 12)):
    sent.append(psdu(21, salt=i))
    chips, _ = uwb.frame_chips(code, sent[-1], data_rate=850 if code < 9 else 6810)
    parts.append(uwb.waveform(chips, center_hz=7987.2e6, ppm=(-1) ** i * 15, snr_db=3, rng=np.random.default_rng(i)))
stream = np.concatenate(parts)
starts = np.cumsum([0] + [len(p) for p in parts])
for chunk in (65537, 1048576):
    got, stats = run(stream, 7987.2e6, chunk)
    check(f"five frames, {chunk}-sample chunks", [g["psdu"] for g in got] == sent, str(stats))
    check(f"frame spans, {chunk}-sample chunks",
          all(starts[i] <= g["first"] < g["end"] <= starts[i + 1] for i, g in enumerate(got)))
got, stats = run(stream, 7987.2e6, 65537, int(starts[2]) + 40000)
check("gap inside a frame drops only that frame", [g["psdu"] for g in got] == sent[:2] + sent[3:], str(stats))

print(f"{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
