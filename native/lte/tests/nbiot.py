# SPDX-License-Identifier: BSD-3-Clause
"""NB-IoT anchor-carrier reception through the worker's IQ decode path.

Generated standalone carriers (srsRAN transmitter primitives, the spec NSSS
and SIB1-NB schedule) are resampled to the HackRF rates, offset from the LO,
given a carrier frequency offset, noise and a DC spike, and quantized to int8.
Reception gets no bytes, frame numbers or cell ID from the generator: each
row is checked against what was sent, and its SFN against its sample position.
Also: noise alone gives no rows, a padded single-row selection replays the
same row, a gap in the input restarts reception without misdated rows, and a
callback failure ends reception with an error.
"""
import json
import os
from pathlib import Path
import checked_subprocess as subprocess
import sys
import tempfile
import numpy as np
from scipy.signal import resample_poly

fixture, feed, receive, worker = sys.argv[1:5]
rng = np.random.default_rng(0x4EB10)
FRAME = 19200  # samples per 10 ms frame at 1.92 MS/s
# SIB1-NB, 208 bits; the fixture writes the hyper-frame MSBs, zero below 4.
SIB1 = '4340009222060430286e87d04b1390b412a1021e000000000000'
LO_OFFSET = 250000
LEAD = 0.0123  # seconds of silence before the carrier


def generate(path, cell, frames, sfn, hfn, sched, r14=False):
    run = subprocess.run([fixture, str(path), str(cell), str(frames), str(sfn), str(hfn), str(sched),
                          SIB1, '1' if r14 else '0'], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr[-1500:]
    return np.fromfile(path, np.complex64)


def write_iq(path, x, rate, cfo, snr_db):
    """Resample 1.92 MS/s to rate in blocks, shift by -LO_OFFSET + cfo, add
    noise and a DC spike, and write int8 IQ. Returns the lead in samples."""
    g = np.gcd(rate, 1920000)
    up, down = rate // g, 1920000 // g
    x = x / np.sqrt(np.mean(np.abs(x[:FRAME * 50]) ** 2))
    lead = int(rate * LEAD) + 17
    block, overlap = FRAME * 10, 240
    assert block % down == 0 and overlap % down == 0
    noise = 0 if snr_db is None else np.sqrt(10 ** (-snr_db / 10) / 2)
    with open(path, 'wb') as out:
        def emit(y, start):
            n = np.arange(start, start + len(y))
            y = y * np.exp(2j * np.pi * (cfo - LO_OFFSET) * n / rate)
            if noise:
                y = y + noise * (rng.normal(size=len(y)) + 1j * rng.normal(size=len(y))) * np.sqrt(up / down)
            y = y * 20 + 6 + 2j
            d = np.empty(2 * len(y), np.int8)
            d[::2] = np.clip(np.rint(y.real), -127, 127)
            d[1::2] = np.clip(np.rint(y.imag), -127, 127)
            d.tofile(out)
        emit(np.zeros(lead, np.complex128), 0)
        at = lead
        for first in range(0, len(x), block):
            lo, hi = max(0, first - overlap), min(len(x), first + block + overlap)
            y = resample_poly(x[lo:hi].astype(np.complex128), up, down)
            skip = (first - lo) * up // down
            y = y[skip:skip + min(block, len(x) - first) * up // down]
            emit(y, at)
            at += len(y)
    return lead


def decode(path, rate, first=0, count=None):
    count = path.stat().st_size // 2 - first if count is None else count
    carrier = 900000000
    run = subprocess.run([worker, 'decode', str(path), str(first), str(count), 'nbiot', str(rate),
                          str(carrier), str(carrier + LO_OFFSET), '1m', '2391391958', '5592405'],
                         capture_output=True, text=True, timeout=120)
    assert run.returncode == 0 and not run.stderr, run.stderr[-1500:]
    result = json.loads(run.stdout)
    assert result['firstSample'] == first and result['endSample'] == first + count, result
    for p in result['packets']:
        assert p['protocol'] == 'nbiot' and p['integrity'] == 'valid', p
        assert first <= p['firstSample'] < p['endSample'] <= first + count, p
    return result['packets']


def mib_fields(b):
    v = int.from_bytes(bytes(b), 'big') >> 6  # 34 bits
    bit = lambda at, n: (v >> (34 - at - n)) & ((1 << n) - 1)
    return {'sfnHigh': bit(0, 4), 'hfnLow': bit(4, 2), 'sched': bit(6, 4), 'mode': bit(16, 2)}


def check(packets, rate, lead, cell, sfn0, hfn, sched, mibs, sib1s):
    sent = {'bcch-bch': 0, 'bcch-dl-sch': 0}
    for p in packets:
        assert p['nbiotCell'] == cell and p['nbiotMode'] == 'standalone' and p['nbiotPorts'] in (1, 2), p
        # The row starts at most one subframe (FIR and front-end context)
        # before its first contributing subframe.
        frame = (p['firstSample'] - lead + rate // 1000) * 100 // rate
        assert p['nbiotSfn'] == (sfn0 + frame) % 1024, (p['nbiotSfn'], sfn0 + frame, p)
        if p['nbiotChannel'] == 'bcch-bch':
            assert p['nbiotSubframe'] == 0 and len(p['bytes']) == 5, p
            m = mib_fields(p['bytes'])
            assert m['sfnHigh'] == p['nbiotSfn'] >> 6 and m['sched'] == sched and m['mode'] == 3, (m, p)
            # Frames before the first hyper-frame boundary carry the first HFN.
            assert m['hfnLow'] in (hfn % 4, (hfn + 1) % 4), (m, p)
        else:
            assert p['nbiotSubframe'] == 4 and bytes(p['bytes']).hex() == SIB1, p
        assert abs(p['nbiotCfoHz']) < 30000, p
        sent[p['nbiotChannel']] += 1
    assert sent['bcch-bch'] >= mibs and sent['bcch-dl-sch'] >= sib1s, sent


with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    cf32, iq = tmp / 'x.cf32', tmp / 'x.iq'
    # Rel-13, 4 repetitions, noisy, small carrier offset; Rel-14, 16
    # repetitions, an odd cell and a large offset found by the coarse steps.
    cases = [
        dict(rate=8000000, cell=17, frames=300, sfn=3, hfn=1, sched=1, cfo=300, snr=0, r14=False),
        dict(rate=10000000, cell=301, frames=320, sfn=560, hfn=2, sched=2, cfo=-14000, snr=None, r14=True),
        dict(rate=16000000, cell=88, frames=200, sfn=1015, hfn=1, sched=0, cfo=2500, snr=10, r14=False),
    ]
    replay = None
    for c in cases:
        x = generate(cf32, c['cell'], c['frames'], c['sfn'], c['hfn'], c['sched'], c['r14'])
        lead = write_iq(iq, x, c['rate'], c['cfo'], c['snr'])
        packets = decode(iq, c['rate'])
        check(packets, c['rate'], lead, c['cell'], c['sfn'], c['hfn'], c['sched'], mibs=2, sib1s=1)
        print(c, 'rows', len(packets), flush=True)
        if replay is None:
            replay = (iq.read_bytes(), c, lead, packets)

    # Rel-14 SIB1-NB with its subframes buried so deep that no repetition
    # decodes alone: each repetition is scrambled from its own first frame, so
    # a row needs every repetition descrambled with that frame before combining.
    x = generate(cf32, 92, 600, 0, 0, 2, True)
    buried = np.sqrt(np.mean(np.abs(x[:FRAME * 50]) ** 2) * 10 ** 2.4 / 2)
    for f in range(len(x) // FRAME):
        at = f * FRAME + 4 * 1920
        x[at:at + 1920] += buried * (rng.normal(size=1920) + 1j * rng.normal(size=1920))
    lead = write_iq(iq, x, 8000000, 3000, 10)
    packets = decode(iq, 8000000)
    check(packets, 8000000, lead, 92, 0, 0, 2, mibs=2, sib1s=1)
    combined = [p['nbiotCombinedSubframes'] for p in packets if p['nbiotChannel'] == 'bcch-dl-sch']
    assert min(combined) > 8, combined
    print('Rel-14 SIB1-NB combined across repetitions:', combined, flush=True)

    # A row reproduces from its padded selection: 400 ms context each side.
    data, c, lead, packets = replay
    iq.write_bytes(data)
    pad = c['rate'] * 4 // 10
    for target in (next(p for p in packets if p['nbiotChannel'] == 'bcch-dl-sch'),
                   [p for p in packets if p['nbiotChannel'] == 'bcch-bch'][-1]):
        first = max(0, target['firstSample'] - pad)
        count = min(len(data) // 2, target['endSample'] + pad) - first
        again = decode(iq, c['rate'], first, count)
        key = lambda p: (p['nbiotChannel'], p['nbiotSfn'], p['firstSample'], p['endSample'], p['bytes'])
        assert key(target) in [key(p) for p in again], (target, again)
    print('selection replay reproduced MIB-NB and SIB1-NB rows', flush=True)

    # Noise and a DC offset alone: no rows.
    noise = np.clip(np.rint(rng.standard_normal(2 * 16000000, np.float32) * 20 + 6), -127, 127).astype(np.int8)
    noise.tofile(iq)
    assert decode(iq, 16000000) == []
    print('noise: no rows', flush=True)

    # A 156 ms gap: rows on both sides, none across it, none misdated.
    generate(cf32, 101, 600, 0, 0, 1)
    gap_at, gap = 2000000, 300000
    run = subprocess.run([feed, str(cf32), str(gap_at), str(gap)], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr[-1500:]
    rows = [json.loads(l) for l in run.stdout.splitlines() if l.startswith('{') and '"sfn"' in l]
    assert any(r['endSample'] <= gap_at for r in rows) and any(r['firstSample'] >= gap_at + gap for r in rows), rows
    for r in rows:
        assert r['endSample'] <= gap_at or r['firstSample'] >= gap_at + gap, r
        assert r['sfn'] == r['firstSample'] // FRAME % 1024 and r['subframe'] == r['firstSample'] % FRAME // 1920, r
    print('gap: rows on both sides,', len(rows), 'rows', flush=True)

    # A failing packet callback ends reception with its error.
    iq.write_bytes(data)
    run = subprocess.run([receive, str(c['rate']), str(-LO_OFFSET), str(iq)], capture_output=True, text=True,
                         timeout=60, env={**os.environ, 'AIRWOLF_NBIOT_TEST_CALLBACK_FAILURE': '1'})
    assert run.returncode != 0 and 'test callback failure' in run.stderr, (run.returncode, run.stderr[-500:])
    print('callback failure reported', flush=True)
