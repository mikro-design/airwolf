"""Independent EPC Gen2 (ISO/IEC 18000-63) generator and receiver checks.

Commands and replies are built here from the air-interface definition:
CRCs by polynomial division (a preset register equals the message with its
first bits inverted), PIE envelopes with DSB-ASK or PR-ASK, and tag
backscatter as a weak FM0 or Miller-subcarrier modulation of the reader's
carrier at an arbitrary phase, starting T1 after the command, with the
tag's link frequency off by up to 20%. Nothing is shared with the receiver.

Usage: rfid.py airwolf-iq-feed [airwolf-follow-transport-tests airwolf-iq]
With the last two, a capture also runs through the production HackRF worker
(fake libhackrf) and IQ replay, checking event metadata and integrity.
"""
import json, os, subprocess, sys, tempfile, time
from pathlib import Path
import numpy as np
import gen


# ---- Frames ----

def poly_remainder(bits, generator, degree, preset):
    """CRC register after `bits` for a preset register: the remainder of
    (message with its first `degree` bits XORed with the preset) * x^degree."""
    message = list(bits)
    for i in range(degree):
        message[i] ^= (preset >> (degree - 1 - i)) & 1
    value = int(''.join(map(str, message)) or '0', 2) << degree
    top = len(message) + degree
    for shift in range(top - 1, degree - 1, -1):
        if value >> shift & 1:
            value ^= generator << (shift - degree)
    return value


def crc5(bits):
    return to_bits(poly_remainder(bits, 0b101001, 5, 0b01001), 5)


def crc16(bits):
    return to_bits(poly_remainder(bits, 0x11021, 16, 0xFFFF) ^ 0xFFFF, 16)


def to_bits(value, width):
    return [(value >> (width - 1 - i)) & 1 for i in range(width)]


def ebv(value):
    assert value < 128
    return [0] + to_bits(value, 7)


def query(dr, m, trext, q=4, sel=0, session=1, target=0):
    body = [1, 0, 0, 0, dr] + to_bits(m, 2) + [trext] + to_bits(sel, 2) + to_bits(session, 2) + [target] + to_bits(q, 4)
    return body + crc5(body)


def query_rep(session=1):
    return [0, 0] + to_bits(session, 2)


def query_adjust(session=1, updn=0b110):
    return [1, 0, 0, 1] + to_bits(session, 2) + to_bits(updn, 3)


def ack(rn):
    return [0, 1] + rn


def nak():
    return to_bits(0xC0, 8)


def with_crc16(body):
    return body + crc16(body)


def req_rn(rn):
    return with_crc16(to_bits(0xC1, 8) + rn)


def read(bank, pointer, words, rn):
    return with_crc16(to_bits(0xC2, 8) + to_bits(bank, 2) + ebv(pointer) + to_bits(words, 8) + rn)


def select(mask_bits, pointer=32, bank=1, target=4, action=0):
    body = to_bits(0xA, 4) + to_bits(target, 3) + to_bits(action, 3) + to_bits(bank, 2) + ebv(pointer) + \
        to_bits(len(mask_bits), 8) + mask_bits + [0]
    return with_crc16(body)


def epc_reply(epc_words, rng, xpc=False):
    pc = to_bits(len(epc_words), 5) + [0, 1 if xpc else 0, 0] + to_bits(0, 8)
    body = pc + (to_bits(int(rng.integers(0, 1 << 15)), 16) if xpc else [])
    for w in epc_words:
        body += to_bits(w, 16)
    return with_crc16(body)


def handle_reply(handle):
    return with_crc16(handle)


def read_reply(words, handle):
    body = [0]
    for w in words:
        body += to_bits(w, 16)
    return with_crc16(body + handle)


# ---- Reader: PIE envelope ----

def pie(bits, fs, tari_us, data1=1.8, rtcal=2.75, trcal_us=None, pw=0.5):
    """Envelope segments (level, microseconds): delimiter, data-0, RTcal,
    [TRcal], data symbols; each symbol is high, then a low pulse of pw*Tari."""
    low = pw * tari_us
    segments = [(0, 12.5)]
    symbols = [tari_us, rtcal * tari_us] + ([trcal_us] if trcal_us else []) + \
        [tari_us * (data1 if b else 1) for b in bits]
    for length in symbols:
        segments += [(1, length - low), (0, low)]
    return segments


def render(segments, fs, depth=0.95, pr_ask=False):
    """Carrier from envelope segments with about 0.6 us edges. PR-ASK flips
    the carrier's phase in every low pulse, so its envelope dips to zero."""
    levels, signs, sign = [], [], 1
    for level, us in segments:
        n = int(round(us * fs / 1e6))
        if pr_ask:
            levels.append(np.full(n, float(level)))
            if level == 0:
                sign = -sign
        else:
            levels.append(np.full(n, 1.0 if level else 1 - depth))
        signs.append(np.full(n, sign, float))
    wave = np.concatenate(levels) * np.concatenate(signs)
    k = max(1, int(0.6e-6 * fs))
    return np.convolve(wave, np.hanning(k + 2)[1:-1] / np.hanning(k + 2)[1:-1].sum(), mode='same'), sign


# ---- Tag: backscatter chips ----

def fm0_chips(bits, trext):
    """FM0: the level inverts at every bit boundary and inside a data-0.
    Preamble 1 0 1 0 v 1 (chips 110100100011), after 12 data-0 with TRext."""
    chips, level = [], 1
    if trext:
        for _ in range(12):
            level = -level
            chips += [level, -level]
            level = -level
    first = -level if chips else 1
    chips += [first * c for c in (1, 1, -1, 1, -1, -1, 1, -1, -1, -1, 1, 1)]
    level = chips[-1]
    for b in bits + [1]:  # and the dummy 1
        level = -level
        chips.append(level)
        if b == 0:
            level = -level
        chips.append(level)
    return chips


def miller_chips(bits, m, trext, pilot_inverts=False):
    """Miller: the baseband inverts between two data-0 and inside a data-1,
    times a square subcarrier of M cycles per bit. The pilot is 4 (16 with
    TRext) bit periods of subcarrier, then 0 1 0 1 1 1."""
    base, level, previous = [], 1, 1
    pilot = 16 if trext else 4
    for i in range(pilot):
        if pilot_inverts and i:
            level = -level
        base.append((level, level))
    previous = 0 if pilot_inverts else 1
    for b in [0, 1, 0, 1, 1, 1] + bits + [1]:
        if b == 0 and previous == 0:
            level = -level
        h1 = level
        if b:
            level = -level
        base.append((h1, level))
        previous = b
    chips = []
    for h1, h2 in base:
        for c in range(2 * m):
            chips.append((h1 if c < m else h2) * (1 if c % 2 == 0 else -1))
    return chips


def backscatter(chips, fs, blf, level, phase):
    """Chip c occupies [c, c+1) / (2 BLF); returns the complex modulation."""
    n = int(np.ceil(len(chips) * fs / (2 * blf)))
    index = np.minimum((np.arange(n) * 2 * blf / fs).astype(int), len(chips) - 1)
    return level * np.exp(1j * phase) * np.array(chips, float)[index]


# ---- A session ----

class Session:
    """Builds reader commands and tag replies on one carrier."""

    def __init__(self, fs, rng, tari, dr, m, trext, trcal, pr_ask=False, level=0.05, blf_error=0.0, rtcal=2.75):
        self.fs, self.rng = fs, rng
        self.tari, self.dr, self.m, self.trext, self.trcal = tari, dr, m, trext, trcal
        self.rtcal = rtcal * tari
        self.pr_ask, self.level, self.blf_error = pr_ask, level, blf_error
        self.blf = (64 / 3 if dr else 8) / (trcal * 1e-6)
        self.parts, self.length = [], 0
        self.expected, self.spans = [], []
        self.sign = 1
        self.cw(200)

    def add(self, part):
        self.parts.append(part)
        self.length += len(part)

    def cw(self, us):
        self.add(np.full(int(us * self.fs / 1e6), self.sign, complex))

    def command(self, bits, kind, trcal=False, data1=1.8):
        wave, flip = render(pie(bits, self.fs, self.tari, data1, self.rtcal / self.tari,
                                self.trcal if trcal else None), self.fs, pr_ask=self.pr_ask)
        start = self.length
        self.add(self.sign * wave.astype(complex))
        self.sign *= flip
        self.expected.append(('reader', kind, bits))
        self.spans.append((start, self.length))

    def reply(self, bits, kind, t1_error=0.0):
        t1 = max(self.rtcal, 10e6 / self.blf) * (1 + t1_error)
        self.cw(t1)
        blf = self.blf * (1 + self.blf_error)
        chips = fm0_chips(bits, self.trext) if self.m == 1 else \
            miller_chips(bits, self.m, self.trext, bool(self.rng.integers(0, 2)))
        mod = backscatter(chips, self.fs, blf, self.level, self.rng.uniform(0, 2 * np.pi))
        start = self.length
        self.add(self.sign * (1 + mod))
        self.spans.append((start, self.length))
        self.cw(8e6 / self.blf)  # T2: 8 Tpri
        self.expected.append(('tag', kind, bits))

    def silence(self, us):
        self.add(np.zeros(int(us * self.fs / 1e6), complex))

    def wave(self):
        self.cw(300)
        return np.concatenate(self.parts)


def inventory(s, rng, tags=2, read_words=2):
    """Select, Query, then per tag: RN16, ACK, EPC, Req_RN, handle, Read, data;
    an empty slot (QueryRep without reply) and a QueryAdjust between tags."""
    s.command(select(to_bits(0x3008, 16)), 'Select')
    s.cw(2 * s.rtcal)  # T4
    s.command(query(s.dr, {1: 0, 2: 1, 4: 2, 8: 3}[s.m], s.trext), 'Query', trcal=True)
    for tag in range(tags):
        rn = to_bits(int(rng.integers(0, 1 << 16)), 16)
        s.reply(rn, 'RN16', float(rng.uniform(-0.15, 0.15)))
        s.command(ack(rn), 'ACK')
        epc = [int(w) for w in rng.integers(0, 1 << 16, 6)]
        s.reply(epc_reply(epc, rng, xpc=tag == 1), 'EPC')
        s.command(req_rn(rn), 'Req_RN')
        handle = to_bits(int(rng.integers(0, 1 << 16)), 16)
        s.reply(handle_reply(handle), 'Handle')
        s.command(read(2, 0, read_words, handle), 'Read')
        s.reply(read_reply([int(w) for w in rng.integers(0, 1 << 16, read_words)], handle), 'Data')
        s.command(query_rep(), 'QueryRep')
        s.cw(max(s.rtcal, 10e6 / s.blf) * 1.5 + 40)  # empty slot
        s.command(query_adjust(), 'QueryAdjust') if tag == 0 else s.command(query_rep(), 'QueryRep')
    s.cw(50)
    s.command(nak(), 'NAK')


# ---- Receiver ----

def run(feed, raw, fs, gap=()):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / 'rfid.iq'
        raw.tofile(path)
        out = subprocess.run([feed, 'rfid', '0', str(fs), '-', '0', '0', str(path), *map(str, gap)],
                             capture_output=True, text=True, timeout=300)
    assert out.returncode == 0, out.stderr
    rows = []
    for line in out.stdout.splitlines():
        r = line.split()
        bits = int(r[4])
        value = bytes.fromhex(r[3])
        rows.append(dict(first=int(r[0]), end=int(r[1]), link=r[2], kind=r[5], check=int(r[6]),
                         bits=[(value[i // 8] >> (7 - i % 8)) & 1 for i in range(bits)],
                         tari=float(r[7]), rtcal=float(r[8]), trcal=float(r[9]), blf=float(r[10]),
                         m=int(r[11]), trext=int(r[12]), echoed=int(r[13])))
    return rows, out.stderr


def radio(wave, fs, cfo, sigma, seed, amplitude=100):
    return gen.to_radio(wave, fs, cfo, amplitude, sigma, 2, np.random.default_rng(seed))


CHECKS = {'Query': 1, 'Select': 2, 'Req_RN': 2, 'Read': 2, 'EPC': 2, 'Handle': 2, 'Data': 2}

PROFILES = [
    # Tari us, DR (1 = 64/3), M, TRext, TRcal us: BLF 250, 320, 640, 40, 160 kHz
    # (TRcal 1.1-3 RTcal; RTcal is 2.75 Tari).
    (25, 1, 4, 0, 85.33),
    (12.5, 1, 1, 0, 66.67),
    (6.25, 1, 1, 1, 33.33),
    (25, 0, 8, 1, 200),
    (12.5, 0, 2, 0, 50),
]


def check(got, s, label):
    seen = [(g['link'], g['kind'], g['bits']) for g in got]
    assert seen == s.expected, (label, [(a, b) for a, b, _ in seen], [(a, b) for a, b, _ in s.expected])
    for g, (first, end) in zip(got, s.spans):
        assert g['check'] == CHECKS.get(g['kind'], 0), (label, g)
        # Every RN16 here is followed by the reader's ACK, which repeats it.
        assert g['echoed'] == (g['kind'] == 'RN16'), (label, g)
        # Positions in input samples: reader commands from the delimiter to
        # the last rising edge; tag replies from the pilot or preamble to
        # the dummy 1.
        slack = s.fs * 2e-6 + (s.fs / (2 * s.blf) * 2 if g['link'] == 'tag' else 0)
        assert abs(g['first'] - first) <= slack and abs(g['end'] - end) <= slack, \
            (label, g['kind'], g['first'] - first, g['end'] - end, slack)
        if g['link'] == 'reader':
            assert abs(g['tari'] - s.tari) <= 0.03 * s.tari + 0.3, (label, g['tari'], s.tari)
            assert abs(g['rtcal'] - s.rtcal) <= 0.03 * s.rtcal + 0.3, (label, g['rtcal'], s.rtcal)
            if g['kind'] == 'Query':
                assert abs(g['trcal'] - s.trcal) <= 0.03 * s.trcal + 0.3, (label, g['trcal'], s.trcal)
        else:
            blf = s.blf * (1 + s.blf_error)
            assert abs(g['blf'] - blf) <= 0.02 * blf, (label, g['blf'], blf)
            assert g['m'] == s.m and g['trext'] == s.trext, (label, g)


def main(feed):
    rng = np.random.default_rng(18000)
    cases = 0
    # Every rate and link profile, DSB- and PR-ASK, reader frequency error,
    # tag clock error up to 20% (Gen2 allows 22% at some settings).
    for fs in (8000000, 10000000, 16000000, 20000000):
        for k, (tari, dr, m, trext, trcal) in enumerate(PROFILES):
            pr_ask = (k + fs // 1000000) % 2 == 1
            error = [0.0, 0.12, -0.18, 0.2, -0.07][(k + cases) % 5]
            s = Session(fs, rng, tari, dr, m, trext, trcal, pr_ask=pr_ask, blf_error=error)
            inventory(s, rng)
            cfo = float(rng.uniform(-20000, 20000))
            got, err = run(feed, radio(s.wave(), fs, cfo, 1.5, cases), fs)
            check(got, s, (fs, tari, m, trext, 'PR' if pr_ask else 'DSB', error, round(cfo)))
            cases += 1
    print(f'{cases} UHF RFID sessions decoded exactly: every command, RN16, EPC, handle and read reply')
    negative(feed, rng)
    edges(feed, rng)
    weak(feed, rng)


def subsequence(got, s):
    """Every emitted row is the next expected row of its kind, in order."""
    k = 0
    for g in got:
        while k < len(s.expected) and s.expected[k][:2] != (g['link'], g['kind']):
            k += 1
        assert k < len(s.expected) and s.expected[k][2] == g['bits'], (g['kind'], k)
        k += 1


def negative(feed, rng):
    """Noise, a bare carrier, random keying and random backscatter: no rows."""
    for fs in (8000000, 20000000):
        seconds = 1
        n = seconds * fs
        t = np.arange(n) / fs
        noise = radio(np.zeros(n, complex), fs, 0, 6, 21)
        carrier = radio(np.ones(n, complex), fs, 15000, 1.5, 22)
        # Random keying: low pulses of 1-20 us every 5-120 us.
        env = np.ones(n)
        at = 0
        while at < n:
            at += int(rng.uniform(5, 120) * fs / 1e6)
            env[at:at + int(rng.uniform(1, 20) * fs / 1e6)] = 0.05
        keyed = radio(env.astype(complex), fs, 0, 1.5, 23)
        # Random FM0-like backscatter at 250 kHz on a carrier.
        chips = rng.choice([-1.0, 1.0], int(seconds * 500000) + 1)
        back = 1 + 0.05 * chips[(t * 500000).astype(int)]
        backscattered = radio(back.astype(complex), fs, 5000, 1.5, 24)
        for name, raw in (('noise', noise), ('carrier', carrier), ('random keying', keyed),
                          ('random backscatter', backscattered)):
            got, err = run(feed, raw, fs)
            assert not got, (fs, name, [(g['link'], g['kind']) for g in got])
    print('Noise, carrier, random keying and random backscatter: no rows')


def edges(feed, rng):
    fs = 10000000
    # A Query with a corrupted CRC is dropped, and without its round the
    # replies that follow are not decoded; the commands still are.
    s = Session(fs, rng, 12.5, 1, 1, 0, 66.67)
    bad = query(1, 0, 0)
    bad[-1] ^= 1
    s.command(bad, 'Query', trcal=True)
    s.reply(to_bits(0x1234, 16), 'RN16')
    s.command(ack(to_bits(0x1234, 16)), 'ACK')
    got, _ = run(feed, radio(s.wave(), fs, 0, 1.5, 31), fs)
    assert [(g['link'], g['kind']) for g in got] == [('reader', 'ACK')], got
    # 150 empty slots after a Query: QueryRep rows only, never an RN16.
    s = Session(fs, rng, 12.5, 1, 1, 0, 66.67)
    s.command(query(1, 0, 0), 'Query', trcal=True)
    for _ in range(150):
        s.cw(max(s.rtcal, 10e6 / s.blf) * 1.5 + 30)
        s.command(query_rep(), 'QueryRep')
    got, _ = run(feed, radio(s.wave(), fs, 8000, 1.5, 32), fs)
    assert [g['kind'] for g in got] == ['Query'] + ['QueryRep'] * 150, [g['kind'] for g in got]
    # A strong RN16 the reader does not ACK (say, after a collision) is
    # still listed, not marked as echoed; a weak one is not.
    for level, want in ((0.05, [('Query', 0), ('RN16', 0), ('QueryRep', 0)]), (0.006, [('Query', 0), ('QueryRep', 0)])):
        s = Session(fs, rng, 12.5, 1, 1, 0, 66.67, level=level)
        s.command(query(1, 0, 0), 'Query', trcal=True)
        s.reply(to_bits(0xBEEF, 16), 'RN16')
        s.command(query_rep(), 'QueryRep')
        got, _ = run(feed, radio(s.wave(), fs, 0, 1.5, 34), fs)
        assert [(g['kind'], g['echoed']) for g in got] == want, (level, got)
        if level == 0.05:
            assert got[1]['bits'] == to_bits(0xBEEF, 16)
    # A source gap inside a session: what follows the gap decodes again.
    s = Session(fs, rng, 12.5, 1, 4, 0, 85.33)
    inventory(s, rng, tags=1)
    split = s.spans[4][1] + int(50e-6 * fs)  # after the EPC reply
    s2 = Session(fs, rng, 12.5, 1, 4, 0, 85.33)
    inventory(s2, rng, tags=1)
    wave = np.concatenate([s.wave(), s2.wave()])
    got, _ = run(feed, radio(wave, fs, 0, 1.5, 33), fs, gap=(split, 1000))
    kinds = [g['kind'] for g in got]
    assert kinds[:5] == ['Select', 'Query', 'RN16', 'ACK', 'EPC'] and kinds[-12:] == [e[1] for e in s2.expected], kinds
    print('Corrupted Query, 150 empty slots and a source gap: as expected')


def weak(feed, rng):
    """Tag replies 38 dB below the carrier (backscatter 0.012 of it, about
    -5 dB per sample at 8-10 MS/s): CRC-checked replies and the RN16s their
    ACKs confirm decode, and no row is ever wrong."""
    total = decoded = rn16_sent = rn16_got = 0
    for k in range(12):
        fs = (8000000, 10000000)[k % 2]
        tari, dr, m, trext, trcal = PROFILES[k % 2]
        s = Session(fs, rng, tari, dr, m, trext, trcal, level=0.012, blf_error=float(rng.uniform(-0.1, 0.1)))
        inventory(s, rng, tags=2)
        got, _ = run(feed, radio(s.wave(), fs, float(rng.uniform(-20000, 20000)), 1.5, 100 + k), fs)
        subsequence(got, s)
        total += sum(e[0] == 'tag' and e[1] != 'RN16' for e in s.expected)
        decoded += sum(g['link'] == 'tag' and g['kind'] != 'RN16' for g in got)
        rn16_sent += sum(e[1] == 'RN16' for e in s.expected)
        rn16_got += sum(g['kind'] == 'RN16' for g in got)
    assert decoded >= 0.95 * total and rn16_got >= 0.9 * rn16_sent, (decoded, total, rn16_got, rn16_sent)
    print(f'Weak tags (-38 dB): {decoded}/{total} CRC replies, {rn16_got}/{rn16_sent} RN16, none wrong')


def production(transport, iq_tool, pluto=None):
    """The HackRF worker (fake libhackrf) and IQ replay report exactly the
    rows the receiver chain does, with metadata and integrity."""
    fs, carrier = 10000000, 866300000
    rng = np.random.default_rng(302208)
    s = Session(fs, rng, 12.5, 1, 4, 0, 85.33, blf_error=0.05)
    inventory(s, rng, tags=1)
    raw = radio(s.wave(), fs, 9000, 1.5, 41)
    integrity = {1: 'valid', 2: 'valid', 0: 'unchecked'}

    def summary(packets):
        rows = []
        for p in packets:
            assert p['protocol'] == 'rfid' and p['channel'] == 0 and p['frequencyHz'] == carrier, p
            assert p['integrity'] == integrity[CHECKS.get(p['rfidKind'], 0)], p
            bits = [(p['bytes'][i // 8] >> (7 - i % 8)) & 1 for i in range(p['rfidBits'])]
            assert len(p['bytes']) == (len(bits) + 7) // 8
            if p['phy'] == 'reader':
                assert abs(p['rfidTariUs'] - 12.5) < 0.4 and 'rfidBlfHz' not in p, p
                assert ('rfidTrcalUs' in p) == (p['rfidKind'] == 'Query'), p
            else:
                assert abs(p['rfidBlfHz'] - s.blf * 1.05) < 0.02 * s.blf, p
                assert p['rfidEncoding'] == 'Miller-4' and p['rfidPilot'] is False, p
                assert p.get('rfidEchoed', False) == (p['rfidKind'] == 'RN16'), p
            rows.append((p['phy'], p['rfidKind'], bits))
        return rows

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / 'rfid.iq'
        raw.tofile(path)
        env = {k: v for k, v in os.environ.items() if not k.startswith('AIRWOLF_FAKE_')}
        env['AIRWOLF_FAKE_IQ_FILE'] = str(path)
        out = subprocess.run([transport, '--decoder', 'rfid', '--frequency', str(carrier), '--sample-rate', str(fs),
                              '--duration-ms', str(len(raw) // 2 * 1000 // fs + 200)], env=env,
                             capture_output=True, text=True, timeout=120)
        assert out.returncode == 0, out.stderr
        events = [json.loads(line) for line in out.stdout.splitlines() if line.startswith('{')]
        packets = [e for e in events if e.get('type') == 'packet']
        assert summary(packets) == s.expected, [(p['phy'], p['rfidKind']) for p in packets]
        spectra = [e for e in events if e.get('type') == 'spectrum']
        assert spectra and spectra[-1]['decoder'] == 'rfid' and spectra[-1]['decodedFrames'] == len(s.expected)
        assert all(e['centerFrequencyHz'] == carrier + fs // 4 for e in spectra), spectra[-1]['centerFrequencyHz']
        replay = subprocess.run([iq_tool, 'decode', str(path), '0', str(len(raw) // 2), 'rfid', str(fs), str(carrier),
                                 str(carrier + fs // 4), '1m', '0', '0'], capture_output=True, text=True, timeout=120)
        assert replay.returncode == 0, replay.stderr
        again = json.loads(replay.stdout)['packets']
        assert summary(again) == s.expected
        for key in ('firstSample', 'endSample'):
            deltas = [a[key] - b[key] for a, b in zip(packets, again)]
            assert max(deltas) - min(deltas) <= 10, (key, deltas)
        if pluto:
            # The Pluto worker with its 12-bit test source: the same samples
            # scaled to 12 bits, streamed in real time, then zeros until stdin closes.
            codes = Path(tmp) / 'rfid.ci16'
            (raw.astype('<i2') * 16).tofile(codes)
            env_p = {**env, 'AIRWOLF_IIO_TEST_IQ': str(codes)}
            proc = subprocess.Popen([pluto, '--live', '--uri', 'usb:1.2.3', '--frequency', str(carrier), '--sample-rate',
                                     str(fs), '--bandwidth', str(fs), '--decoder', 'rfid', '--stop-on-stdin-eof'],
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                    env=env_p)
            time.sleep(len(raw) / 2 / fs + 1.5)
            out_p, err_p = proc.communicate('', timeout=60)
            assert proc.returncode == 0, err_p
            pluto_events = [json.loads(line) for line in out_p.splitlines() if line.startswith('{')]
            pluto_packets = [e for e in pluto_events if e.get('type') == 'packet']
            assert summary(pluto_packets) == s.expected, [(p['phy'], p['rfidKind']) for p in pluto_packets]
            assert all(e['centerFrequencyHz'] == carrier + fs // 4 for e in pluto_events if e.get('type') == 'spectrum')
        refused = subprocess.run([transport, '--decoder', 'rfid', '--frequency', '2440000000', '--sample-rate', str(fs),
                                  '--duration-ms', '50'], env=env, capture_output=True, text=True, timeout=60)
        assert refused.returncode != 0 and 'UHF RFID' in refused.stderr, refused.stderr
    print(f"UHF RFID through the HackRF worker{', the Pluto worker' if pluto else ''} and IQ replay: exact rows, metadata and integrity")


if __name__ == '__main__':
    main(sys.argv[1])
    if len(sys.argv) > 3:
        production(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)
