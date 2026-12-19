# SPDX-License-Identifier: BSD-3-Clause
"""NB-IoT carrier search across a whole tuning (NbiotSearch).

Two generated standalone cells, resampled to 16 MS/s, sit megahertz from the
tuning and off the scan's 5 kHz grid, one 6 dB below the other, in noise,
with a DC spike, quantized to int8. The search gets nothing from the
generator: it must find both carriers, report each carrier's offset within
one grid step, and decode each cell's MIB-NB and SIB1-NB under its own cell
ID. Replaying the recording for one found carrier, megahertz from the LO,
decodes that cell alone. Noise alone (with the same DC spike) must give no
carriers and no rows.
"""
import json
from pathlib import Path
import checked_subprocess as subprocess
import sys
import tempfile
import numpy as np
from scipy.signal import resample_poly

fixture, search, worker = sys.argv[1:4]
rng = np.random.default_rng(0x5EA7C)
SIB1 = '4340009222060430286e87d04b1390b412a1021e000000000000'
RATE = 16000000
FRAMES = 260


def generate(path, cell, sfn, sched, r14):
    run = subprocess.run([fixture, str(path), str(cell), str(FRAMES), str(sfn), '1', str(sched),
                          SIB1, '1' if r14 else '0'], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr[-1500:]
    x = np.fromfile(path, np.complex64).astype(np.complex128)
    x /= np.sqrt(np.mean(np.abs(x[:19200 * 50]) ** 2))
    return resample_poly(x, RATE // 160000, 1920000 // 160000)


def run(path):
    out = subprocess.run([search, str(RATE), str(path)], capture_output=True, text=True, timeout=180)
    assert out.returncode == 0, out.stderr[-1500:]
    lines = [json.loads(line) for line in out.stdout.splitlines()]
    return lines[:-1], lines[-1]


def write(path, y):
    y = y * 18 + 5 - 3j
    d = np.empty(2 * len(y), np.int8)
    d[::2] = np.clip(np.rint(y.real), -127, 127)
    d[1::2] = np.clip(np.rint(y.imag), -127, 127)
    d.tofile(path)


with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    cf32, iq = tmp / 'x.cf32', tmp / 'x.iq'
    # (cell, carrier offset Hz, amplitude, sfn, sched, Rel-14 SIB1 scrambling)
    cells = [(92, 4602500, 1.0, 40, 2, True), (311, -2147500, 0.5, 700, 1, False)]
    n = None
    y = 0
    for cell, offset, amplitude, sfn, sched, r14 in cells:
        x = generate(cf32, cell, sfn, sched, r14)
        n = len(x) if n is None else min(n, len(x))
        x = x[:n] * amplitude * np.exp(2j * np.pi * (offset + 900) * np.arange(n) / RATE)
        y = x if isinstance(y, int) else y[:n] + x
    noise = 10 ** (-3 / 20) / np.sqrt(2) * np.sqrt(RATE / 180000) * 0.25
    y = y + noise * (rng.normal(size=n) + 1j * rng.normal(size=n))
    write(iq, y)
    rows, stats = run(iq)
    print('stats', stats, flush=True)
    assert stats['scans'] >= 1 and stats['hits'] == 2, stats
    assert stats['sib1Failures'] <= 1, stats
    for cell, offset, _, _, _, _ in cells:
        own = [r for r in rows if r['cell'] == cell]
        assert own, (cell, rows[:3])
        assert all(abs(r['carrierOffsetHz'] - offset) <= 5000 for r in own), (cell, own[:3])
        mibs = [r for r in own if r['kind'] == 'mib']
        sib1s = [r for r in own if r['kind'] == 'sib1']
        assert len(mibs) >= 2 and sib1s, (cell, len(mibs), len(sib1s))
        assert all(r['bytes'].startswith(SIB1[:40]) for r in sib1s), sib1s
        print('cell', cell, 'offset', own[0]['carrierOffsetHz'], 'mib', len(mibs), 'sib1', len(sib1s),
              flush=True)
    assert all(r['cell'] in (92, 311) for r in rows), rows

    # Replay for the strong carrier at the offset the search reported.
    lo = 900000000
    offset = next(r['carrierOffsetHz'] for r in rows if r['cell'] == 92)
    out = subprocess.run([worker, 'decode', str(iq), '0', str(n), 'nbiot', str(RATE), str(lo + offset),
                          str(lo), '1m', '2391391958', '5592405'], capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and not out.stderr, out.stderr[-1500:]
    replayed = json.loads(out.stdout)['packets']
    assert replayed and all(p['nbiotCell'] == 92 and p['frequencyHz'] == lo + offset for p in replayed), replayed[:3]
    print('replay', len(replayed), flush=True)

    # Noise and the DC spike alone: no carrier, no rows.
    write(iq, noise * (rng.normal(size=n) + 1j * rng.normal(size=n)))
    rows, stats = run(iq)
    print('noise', stats, flush=True)
    assert not rows and stats['hits'] == 0, (rows[:3], stats)
