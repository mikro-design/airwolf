"""IEEE 802.15.4 HRP UWB transmitter for receiver tests (802.15.4a/z, BPRF).

Written from the standard's definitions as gathered in docs/uwb.md, without
production decoder code. The chip sequences this builds were compared chip
for chip with IEEE DCN 15-20-0002-01-004z ("15.4z HRP UWB PHY Test
Vectors"): SHR, PHR and PSDU of BPRF sets 1, 1a, 2b and 3a (codes 9-11, SFD
selectors 0 and 2, PHR at 0.85 and 6.81 Mb/s, an SP1 STS, RS shortening on a
127-octet PSDU). The vectors themselves are not redistributed here.

Mean PRF 62.4 MHz (length-127 codes, BPRF and legacy) and 15.6 MHz
(length-31 codes, delta 16) are built. The rate-1 modes, 3.9 MHz and HPRF
are not.
"""
import numpy as np

CHIP_RATE = 499.2e6
CHANNELS = {0: 499.2, 1: 3494.4, 2: 3993.6, 3: 4492.8, 5: 6489.6, 6: 6988.8, 8: 7488.0,
            9: 7987.2, 10: 8486.4, 12: 8985.6, 13: 9484.8, 14: 9984.0}

CODES = {
    1: "-0000+0-0+++0+-000+-+++00-+0-00",
    2: "0+0+-0+0+000-++0-+---00+00++000",
    3: "-+0++000-+-++00++0+00-0000-0+0-",
    4: "0000+-00-00-++++0+-+000+0-0++0-",
    5: "-0+-00+++-+000-+0+++0-0+0000-00",
    6: "++00+00---+-0++-000+0+0-+0+0000",
    7: "+0000+-0+0+00+000+0++---0-+00-+",
    8: "0+00-0-0++0000--+00-+0++-++0+00",
    9: "+00+000-0--00--+0+0+00-+-++0+0000++-000+00-00--0-+0+0--0-+++0++000+-0+00-0++-0+++00-+00+0+0-0++-+--+000000+00000-+0000-0-000--+",
    10: "++00+0-+00+00+000000-000-00--000-0+-+0-0+-0-+00000+-00++0-0+00--+00++-+0+-0+0000-0-0-0-++-+0+00+0+000-+0+++000----+++0000+++0--",
    11: "-+-0000+00--00000-0+0+0+-0+00+00+0-00-+++00+000-+0+0-0000+++++-+0+--0+-0++--0-000+0-+00+0+----000-000000-+00+-0++000++-00++-0-0",
    12: "-+0++000000-0+0-+0---+-++00-+0++0+0+0+000-00-00-+00+-++000-+-0-++0-0++++0-00-0++00+0+00++-00+000+-000-0--+0000-0000--0+00000+--",
    13: "+000--0000--++0-++++0-0++0+0-00-+0++00++-0++0+-+0-00+00-0--000-+-00+0000-0++-00000+-0-000000-00-+-++-+000-0+0+0+++-00--00+0+000",
    14: "+000++0-0+0-00+-0-+0-00+0+0000+0+-0000++00+0+++++-+0-0+-0--+0++--000---0+000+0+0-+-000000+-+-0--00++000-00+00++-00--++-00-00000",
    15: "0+-00+0-000-++0000---++000+0+-0-+00-+000--0-00--0--+++-+0-++00+-++0+00000+0-0+++-00+00+000-0000+00--+0++0+0+0-00-0-+-0+0++00000",
    16: "++0000+000+00+--0+-++0-000--00+-0+00++000+++00+0+0-0-+-0-0+00+00+0++----+00++--+0+-0--+000000-0-0000-+0--00+00000+-++000-0-+0+0",
    17: "+--000-0-0000+-00000+000000+--+-++0-0+0+00+-00+++0-++0-00+0-+000++0+++-0--0+0+-0--00-00+000-++0000+0++-+-00+0+0+--00--0-000+00+",
    18: "--0+++0000+++----000+++0+-000+0+00+0+-++-0-0-0-0000+0-+0+-++00+--00+0-0++00-+00000+-0-+0-0+-+0-000--00-000-000000+00+00+-0+00++",
    19: "-0-++00-++000++0-+00+-000000-000----+0+00+-0+000-0--++0-+0--+0+-+++++0000-0+0+-000+00+++-00-0+00+00+0-+0+0+0-00000--00+0000-+-0",
    20: "--+00000+0--0000-0000+--0-000-+000+00-++00+0+00++0-00-0++++0-0++-0-+-000++-+00+-00-00-000+0+0+0++0+-00++-+---0+-0+0-000000++0+-",
    21: "+0+00--00-+++0+0+0-000+-++-+-00-000000-0-+00000-++0-0000+00-+-000--0-00+00-0+-+0++0-++00++0+-00-0+0++0-0++++-0++--0000--000+000",
    22: "0-00-++--00-++00+00-000++00--0-+-+000000-+-0+0+000+0---000--++0+--0-+0-0+-+++++0+00++0000-+0+0000+0+00-0+-0-+00-0+0-0++000+0000",
    23: "000++0+0-+-0-00-0+0+0++0+--00+0000-000+00+00-+++0-0+00000+0++-+00++-0+-+++--0--00-0--000+-00+-0-+0+000++---0000++-000-0+00-+000",
    24: "+0+-0-000++-+00000+00--0+-0000-0-000000+--0-+0+--++00+----++0+00+00+0-0-+-0-0+0+00+++000++00+0-+00--000-0++-+0--+00+000+0000++0",
}
SFDS = {
    0: "0+0-+00-",
    1: "--+-",
    2: "---+--+-",
    3: "-----++--+-+--+-",
    4: "-------+--+--+-+-+---++---+-++--",
    "long": "0+0-+00-0+0-+00--00+0-0+0+000-0-0-00+0--0-+0000++00---+-++0000++",
}
# Mean PRF (MHz) -> bursts per symbol, hop positions, and chips per burst by
# data rate (kb/s). Rate-1 (uncoded) modes are omitted.
BPM = {
    62.4: (8, 2, {110: 512, 850: 64, 6810: 8, 27240: 2}),
    15.6: (32, 8, {110: 128, 850: 16, 6810: 2}),
}
RATE_FIELD = {110: 0, 850: 1, 6810: 2, 27240: 3}
SYNC_FIELD = {16: 0, 64: 1, 1024: 2, 4096: 3}
STS_SP1_CHIPS = 33792  # BPRF: 512 silent, 64 x 512 chips of STS, 512 silent


def ternary(text):
    return np.array([{"+": 1, "-": -1, "0": 0}[c] for c in text], dtype=np.int8)


def prf(code):
    return 62.4 if code >= 9 else 15.6


def delta(code):
    return 4 if code >= 9 else 16


def preamble_symbol(code):
    s = np.zeros(len(CODES[code]) * delta(code), dtype=np.int8)
    s[:: delta(code)] = ternary(CODES[code])
    return s


def fcs16(data):
    """ITU-T CRC-16, initial 0, LSB first (as for other 802.15.4 PHYs)."""
    reg = 0
    for byte in data:
        for i in range(8):
            feedback = ((reg >> 15) & 1) ^ ((byte >> i) & 1)
            reg = (reg << 1) & 0xFFFF
            if feedback:
                reg ^= 0x1021
    bits = [(reg >> (15 - i)) & 1 for i in range(16)]
    return bytes(sum(bits[8 * j + i] << i for i in range(8)) for j in range(2))


# GF(2^6), field polynomial 1 + x + x^6.
EXP, LOG = [0] * 126, [0] * 64
_v = 1
for _i in range(63):
    EXP[_i] = EXP[_i + 63] = _v
    LOG[_v] = _i
    _v <<= 1
    if _v & 64:
        _v ^= 0x43


def gmul(a, b):
    return 0 if a == 0 or b == 0 else EXP[LOG[a] + LOG[b]]


GENERATOR = [1]
for _k in range(1, 9):
    _n = [0] * (len(GENERATOR) + 1)
    for _i, _c in enumerate(GENERATOR):
        _n[_i] ^= _c
        _n[_i + 1] ^= gmul(_c, EXP[_k])
    GENERATOR = _n
assert GENERATOR == [1, 55, 61, 37, 48, 47, 20, 6, 22]


def reed_solomon(bits):
    """RS6(63,55) per 330-bit block, shortened; data bits then 48 parity bits."""
    out = []
    for start in range(0, len(bits), 330):
        block = list(bits[start : start + 330])
        padded = [0] * (330 - len(block)) + block
        symbols = [sum(padded[6 * k + j] << j for j in range(6)) for k in range(55)]
        remainder = symbols + [0] * 8
        for i in range(55):
            c = remainder[i]
            if c:
                for j in range(9):
                    remainder[i + j] ^= gmul(c, GENERATOR[j])
        out += block + [(p >> j) & 1 for p in remainder[55:] for j in range(6)]
    return out


def secded(b):
    h18 = b[1] ^ b[0] ^ b[8] ^ b[6] ^ b[4] ^ b[3] ^ b[10] ^ b[11]
    h17 = b[0] ^ b[6] ^ b[5] ^ b[3] ^ b[2] ^ b[9] ^ b[10] ^ b[12]
    h16 = b[1] ^ b[8] ^ b[7] ^ b[3] ^ b[2] ^ b[9] ^ b[10]
    h15 = b[8] ^ b[7] ^ b[6] ^ b[5] ^ b[4] ^ b[9] ^ b[10]
    h14 = b[12] ^ b[11]
    h13 = (sum(b) + h14 + h15 + h16 + h17 + h18) & 1
    return [h13, h14, h15, h16, h17, h18]


def phr_bits(length, rate_kbps, sync, ranging=0):
    r = RATE_FIELD[rate_kbps]
    p = SYNC_FIELD[sync]
    info = [r >> 1, r & 1] + [(length >> (6 - i)) & 1 for i in range(7)] + [ranging, 0, p >> 1, p & 1]
    return info + secded(info)


def scrambler(code, count):
    state = [1 if c == "+" else 0 for c in CODES[code] if c != "0"][:15]
    s = list(state)
    for _ in range(count):
        s.append(s[-14] ^ s[-15])
    return np.array(s[15:], dtype=np.int8)


def frame_chips(code, psdu, sync=64, sfd=0, phr_rate=850, data_rate=6810, sp1=False, ranging=0, rng=None,
                rs_errors=()):
    """Chips at 499.2 MHz (-1/0/+1) for SHR [STS] PHR PSDU, and field offsets."""
    bursts, hops, cpb = BPM[prf(code)]
    symbol = preamble_symbol(code)
    shr = np.concatenate([np.tile(symbol, sync), np.kron(ternary(SFDS[sfd]), symbol)])
    sts = np.zeros(0, dtype=np.int8)
    if sp1:
        # BPRF STS: a 512-chip gap, 4096 pulses every 8 chips, a 512-chip gap.
        # Real STS chips come from an AES DRBG; random signs stand in here.
        rng = rng or np.random.default_rng(0)
        sts = np.zeros(STS_SP1_CHIPS, dtype=np.int8)
        sts[512 : 512 + 32768 : 8] = rng.choice([-1, 1], 4096)
    bits = [(byte >> i) & 1 for byte in psdu for i in range(8)]
    coded = reed_solomon(bits)
    for symbol in rs_errors:  # flip all six bits of transmitted RS symbol `symbol`
        for j in range(6):
            coded[6 * symbol + j] ^= 1
    x = phr_bits(len(psdu), data_rate, sync, ranging) + coded
    padded = [0, 0] + x + [0, 0]
    g0 = [padded[n + 1] for n in range(len(x) + 2)]
    g1 = [padded[n + 2] ^ padded[n] for n in range(len(x) + 2)]
    s = scrambler(code, (len(g0) + 1) * max(cpb.values()))
    m = hops.bit_length() - 1
    out, offset = [], 0
    for k in range(len(g0)):
        n_cpb = cpb[phr_rate] if k < 21 else cpb[data_rate]
        chips = bursts * n_cpb
        sym = np.zeros(chips, dtype=np.int8)
        hop = sum(int(s[offset + j]) << j for j in range(m))
        start = g0[k] * chips // 2 + hop * n_cpb
        sym[start : start + n_cpb] = (1 - 2 * g1[k]) * (1 - 2 * s[offset : offset + n_cpb])
        out.append(sym)
        offset += n_cpb
    body = np.concatenate(out)
    phr_chips = 21 * bursts * cpb[phr_rate]
    fields = {"sfd_end": len(shr), "phr": len(shr) + len(sts), "psdu": len(shr) + len(sts) + phr_chips}
    return np.concatenate([shr, sts, body]), fields


def waveform(chips, fs=998.4e6, center_hz=6489.6e6, ppm=0.0, delay_s=1e-6, snr_db=None, taps=None,
             amplitude=0.25, tail_s=2e-6, rng=None, oversample=8):
    """Band-limited complex baseband at fs.

    A transmitter whose reference is off by `ppm` sends chips that much
    faster and its carrier that much higher, as one crystal drives both.
    Pulses are raised cosine (roll-off 0.5) at the chip rate, about 500 MHz
    wide, built on a grid of `oversample` points per chip and then read at
    the receiver's sample times. `taps` is a list of (delay in chips,
    complex gain) paths. SNR is per complex sample over fs, measured while
    the frame is on air.
    """
    rng = rng or np.random.default_rng(1)
    taps = taps or [(0.0, 1.0)]
    span = 8
    u = np.arange(-span * oversample, span * oversample + 1) / oversample
    den = 1 - u**2
    pulse = np.sinc(u) * np.where(np.abs(den) < 1e-9, np.pi / 4, np.cos(np.pi * 0.5 * u) / np.where(np.abs(den) < 1e-9, 1, den))
    pad = int(max(d for d, _ in taps) * oversample) + 2 * span * oversample + 2
    impulses = np.zeros(len(chips) * oversample + pad, dtype=complex)
    for d, gain in taps:
        shift = int(round(d * oversample))
        impulses[shift : shift + len(chips) * oversample : oversample] += gain * chips
    grid = np.convolve(impulses, pulse)[span * oversample :]
    scale = 1 + ppm * 1e-6
    n_out = int((delay_s + len(chips) / (CHIP_RATE * scale) + tail_s) * fs)
    t = np.arange(n_out) / fs
    position = (t - delay_s) * CHIP_RATE * scale * oversample
    inside = (position >= 0) & (position < len(grid) - 1)
    x = np.zeros(n_out, dtype=complex)
    x[inside] = np.interp(position[inside], np.arange(len(grid)), grid.real) + 1j * np.interp(
        position[inside], np.arange(len(grid)), grid.imag)
    x *= amplitude * np.exp(2j * np.pi * (ppm * 1e-6 * center_hz) * t + 1j * rng.uniform(0, 2 * np.pi))
    if snr_db is not None:
        on = x[int(delay_s * fs) : int((delay_s + len(chips) / (CHIP_RATE * scale)) * fs)]
        power = np.mean(np.abs(on) ** 2) / 10 ** (snr_db / 10)
        x += np.sqrt(power / 2) * (rng.standard_normal(n_out) + 1j * rng.standard_normal(n_out))
    return x


def ci16(x, full_scale=1.0):
    """Signed 16-bit interleaved IQ with `full_scale` at 32767, clipped."""
    v = np.empty(2 * len(x))
    v[0::2], v[1::2] = x.real, x.imag
    return np.clip(np.round(v / full_scale * 32767), -32768, 32767).astype("<i2")
