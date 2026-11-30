"""Frequency-mask trigger through the production HackRF receiver.

Usage: mask_trigger_test.py path/to/airwolf-follow-transport-tests

The fake HackRF plays a fixture byte for byte (tuned to it, no mixing). The
fixture is low-level random noise with four 1 ms tone bursts:

  A  0.40 s  +1.0 MHz  strong   inside the mask span   -> trigger
  B  0.80 s  +1.0 MHz  weak     below the mask         -> nothing
  C  1.20 s  -2.0 MHz  strong   outside the mask span  -> nothing
  D  1.60 s  +3.0 MHz  strong   inside the mask span   -> trigger

The mask is set between the strong and weak burst levels, measured from the
receiver's own spectrum events in a run without a mask, and spans +0.5 to
+3.5 MHz only. Each recording must be an exact byte slice of the fixture (the
noise makes the alignment unique), hold its burst whole, and extend at least
the pre-trigger margin before the burst. The take is then decoded nowhere:
bytes are compared, not interpreted.
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

RADIO = sys.argv[1]
RATE = 8_000_000
CENTER = 2_440_000_000
FIXTURE_START = 20_000 * RATE // 1_000_000  # the fake places a fixture at 20 ms
PRE = RATE // 20   # 50 ms
POST = RATE // 20  # 50 ms
failures = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({detail})" if detail else ""))
    if not ok:
        failures.append(name)


rng = np.random.default_rng(7)
seconds = 2.0
n = int(seconds * RATE)
iq = rng.integers(-1, 2, size=(n, 2)).astype(np.float64)  # noise: -1, 0, +1
bursts = {
    "A": (0.40, 1.0e6, 60.0),
    "B": (0.80, 1.0e6, 4.0),
    "C": (1.20, -2.0e6, 60.0),
    "D": (1.60, 3.0e6, 60.0),
}
spans = {}
for name, (at, offset, amplitude) in bursts.items():
    a, b = int(at * RATE), int((at + 0.001) * RATE)
    t = np.arange(a, b) / RATE
    tone = amplitude * np.exp(2j * np.pi * offset * t)
    iq[a:b, 0] += tone.real
    iq[a:b, 1] += tone.imag
    spans[name] = (a, b)
fixture = np.clip(np.round(iq), -127, 127).astype(np.int8).reshape(-1)


def run(directory, extra, duration_ms=2400):
    path = Path(directory) / "fixture.iq"
    if not path.exists():
        fixture.tofile(path)
    env = {k: v for k, v in os.environ.items() if not k.startswith("AIRWOLF_FAKE_")}
    env["AIRWOLF_FAKE_IQ_FILE"] = str(path)
    out = subprocess.run(
        [RADIO, "--decoder", "none", "--frequency", str(CENTER), "--sample-rate", str(RATE), "--lna", "16", "--vga", "20",
         "--duration-ms", str(duration_ms), *extra],
        env=env, capture_output=True, text=True, timeout=120)
    events = [json.loads(line) for line in out.stdout.splitlines() if line.startswith("{")]
    return out, events


def level(events, offset_hz, a, b):
    """Highest spectrum level at a frequency over spectra covering [a, b) of the fixture."""
    best = -200.0
    for e in events:
        if e.get("type") != "spectrum":
            continue
        first, end = e["firstSample"] - FIXTURE_START, e["endSample"] - FIXTURE_START
        if end <= a or first >= b:
            continue
        bins = e["bins"]
        i = round((offset_hz / RATE + 0.5) * len(bins))
        best = max(best, max(bins[i - 2:i + 3]))
    return best


with tempfile.TemporaryDirectory() as tmp:
    # Calibration: the receiver's own levels for the strong and weak bursts.
    out, events = run(tmp, [])
    check("calibration run", out.returncode == 0, out.stderr[-300:])
    strong = level(events, 1.0e6, *spans["A"])
    weak = level(events, 1.0e6, *spans["B"])
    floor = np.median([np.median(e["bins"]) for e in events if e.get("type") == "spectrum"])
    check("strong and weak bursts are 15 dB or more apart", strong - weak >= 15, f"strong {strong:.1f}, weak {weak:.1f}, floor {floor:.1f}")
    limit = (strong + weak) / 2
    mask = f"{CENTER + 500_000}:{limit:.1f},{CENTER + 3_500_000}:{limit:.1f}"

    # Refusals.
    for name, extra in (
        ("mask without retained IQ", ["--mask", mask, "--mask-dir", tmp]),
        ("mask without a folder", ["--retain-iq", "--mask", mask]),
        ("descending mask", ["--retain-iq", "--mask-dir", tmp, "--mask", f"{CENTER + 2}:-30,{CENTER + 1}:-30"]),
        ("one-point mask", ["--retain-iq", "--mask-dir", tmp, "--mask", f"{CENTER}:-30"]),
        ("margins over 250 ms", ["--retain-iq", "--mask-dir", tmp, "--mask", mask, "--mask-pre-samples", str(RATE // 2)]),
        ("margins without a mask", ["--retain-iq", "--mask-pre-samples", "10"]),
    ):
        refused, _ = run(tmp, extra, 50)
        check(f"refused: {name}", refused.returncode != 0, refused.stderr.strip()[-120:])

    out_dir = Path(tmp) / "takes"
    out_dir.mkdir()
    out, events = run(tmp, ["--retain-iq", "--mask", mask, "--mask-dir", str(out_dir),
                            "--mask-pre-samples", str(PRE), "--mask-post-samples", str(POST)])
    check("triggered run", out.returncode == 0, out.stderr[-300:])
    triggers = [e for e in events if e.get("type") == "mask-trigger"]
    check("exactly two triggers (A and D)", len(triggers) == 2, json.dumps(triggers)[:600])
    check("no trigger errors", all(not t["error"] for t in triggers), [t["error"] for t in triggers])
    for t, name in zip(triggers, ("A", "D")):
        a, b = spans[name]
        offset = bursts[name][1]
        data = np.fromfile(t["path"], dtype=np.int8) if t["path"] else np.zeros(0, np.int8)
        samples = len(data) // 2
        check(f"{name}: file holds the reported span", samples == t["endSample"] - t["firstSample"] and samples > 0,
              f"{samples} vs {t['endSample'] - t['firstSample']}")
        first = t["firstSample"] - FIXTURE_START  # in fixture samples
        inside = 0 <= first and first + samples <= len(fixture) // 2
        exact = inside and np.array_equal(data, fixture[2 * first:2 * (first + samples)])
        check(f"{name}: recording is the fixture byte for byte", exact, f"fixture samples {first}..{first + samples}")
        check(f"{name}: burst inside the recording", first <= a and b <= first + samples,
              f"burst {a}..{b}, recording {first}..{first + samples}")
        check(f"{name}: at least the pre-trigger margin before the burst", a - first >= PRE, f"{(a - first) / RATE * 1e3:.1f} ms")
        check(f"{name}: reported frequency is the burst's", abs(t["frequencyHz"] - (CENTER + offset)) <= 2 * RATE / 2048,
              f"{t['frequencyHz'] - CENTER:+.0f} Hz")
        check(f"{name}: trigger interval overlaps the burst",
              t["triggerFirstSample"] - FIXTURE_START < b and t["triggerEndSample"] - FIXTURE_START > a)
        check(f"{name}: level above mask", t["levelDb"] > t["maskDb"], f"{t['levelDb']} > {t['maskDb']}")
        check(f"{name}: span is exactly [trigger - pre, trigger + post)",
              t["firstSample"] == t["triggerFirstSample"] - PRE and t["endSample"] == t["triggerEndSample"] + POST
              and t["triggerEndSample"] - t["triggerFirstSample"] == 2048,
              f"{t['firstSample']}..{t['endSample']} around {t['triggerFirstSample']}..{t['triggerEndSample']}")
        check(f"{name}: trigger window is the burst's first", a - 2048 < t["triggerFirstSample"] - FIXTURE_START <= a,
              f"window starts {t['triggerFirstSample'] - FIXTURE_START - a} samples from the burst")
    if len(triggers) == 2:
        check("recordings do not overlap", triggers[0]["endSample"] <= triggers[1]["firstSample"])
    leftovers = sorted(p.name for p in out_dir.iterdir())
    check("only the two recordings were written", leftovers == ["mask-1.iq", "mask-2.iq"], leftovers)

print(f"{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
