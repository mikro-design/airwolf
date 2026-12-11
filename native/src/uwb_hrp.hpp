// SPDX-License-Identifier: BSD-3-Clause
// IEEE 802.15.4 HRP UWB receiver: 802.15.4a/z BPRF (mean PRF 62.4 MHz,
// length-127 codes) and legacy 15.6 MHz (length-31 codes, delta 16), at 2
// samples per chip (998.4 MS/s). HPRF, 3.9 MHz PRF and the uncoded modes are
// not received. STS (802.15.4z SP1) is skipped, not verified.
//
// Acquisition finds the preamble's periodicity, then the code and strongest
// path by correlation. The preamble is tracked symbol by symbol for carrier
// offset; the chip clock is taken to share the carrier's reference, as in
// UWB transceivers, and is also tracked during the data. The SFD is matched
// coherently, the channel is estimated from the preamble for RAKE combining,
// and BPM-BPSK symbols are demodulated coherently with decision-directed
// phase and early-late timing tracking, then Viterbi (K=3), RS6(63,55) and
// the FCS.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>
#include <deque>
#include <functional>
#include <string>
#include <vector>

namespace airwolf::uwb {
using cf = std::complex<float>;
constexpr std::uint32_t sample_rate = 998400000;
constexpr double chip_rate = 499.2e6;
constexpr double pi = 3.14159265358979323846;

inline const char* code_text(unsigned index) {
  static const char* const table[25] = {
      "",
      "-0000+0-0+++0+-000+-+++00-+0-00",
      "0+0+-0+0+000-++0-+---00+00++000",
      "-+0++000-+-++00++0+00-0000-0+0-",
      "0000+-00-00-++++0+-+000+0-0++0-",
      "-0+-00+++-+000-+0+++0-0+0000-00",
      "++00+00---+-0++-000+0+0-+0+0000",
      "+0000+-0+0+00+000+0++---0-+00-+",
      "0+00-0-0++0000--+00-+0++-++0+00",
      "+00+000-0--00--+0+0+00-+-++0+0000++-000+00-00--0-+0+0--0-+++0++000+-0+00-0++-0+++00-+00+0+0-0++-+--+000000+00000-+0000-0-000--+",
      "++00+0-+00+00+000000-000-00--000-0+-+0-0+-0-+00000+-00++0-0+00--+00++-+0+-0+0000-0-0-0-++-+0+00+0+000-+0+++000----+++0000+++0--",
      "-+-0000+00--00000-0+0+0+-0+00+00+0-00-+++00+000-+0+0-0000+++++-+0+--0+-0++--0-000+0-+00+0+----000-000000-+00+-0++000++-00++-0-0",
      "-+0++000000-0+0-+0---+-++00-+0++0+0+0+000-00-00-+00+-++000-+-0-++0-0++++0-00-0++00+0+00++-00+000+-000-0--+0000-0000--0+00000+--",
      "+000--0000--++0-++++0-0++0+0-00-+0++00++-0++0+-+0-00+00-0--000-+-00+0000-0++-00000+-0-000000-00-+-++-+000-0+0+0+++-00--00+0+000",
      "+000++0-0+0-00+-0-+0-00+0+0000+0+-0000++00+0+++++-+0-0+-0--+0++--000---0+000+0+0-+-000000+-+-0--00++000-00+00++-00--++-00-00000",
      "0+-00+0-000-++0000---++000+0+-0-+00-+000--0-00--0--+++-+0-++00+-++0+00000+0-0+++-00+00+000-0000+00--+0++0+0+0-00-0-+-0+0++00000",
      "++0000+000+00+--0+-++0-000--00+-0+00++000+++00+0+0-0-+-0-0+00+00+0++----+00++--+0+-0--+000000-0-0000-+0--00+00000+-++000-0-+0+0",
      "+--000-0-0000+-00000+000000+--+-++0-0+0+00+-00+++0-++0-00+0-+000++0+++-0--0+0+-0--00-00+000-++0000+0++-+-00+0+0+--00--0-000+00+",
      "--0+++0000+++----000+++0+-000+0+00+0+-++-0-0-0-0000+0-+0+-++00+--00+0-0++00-+00000+-0-+0-0+-+0-000--00-000-000000+00+00+-0+00++",
      "-0-++00-++000++0-+00+-000000-000----+0+00+-0+000-0--++0-+0--+0+-+++++0000-0+0+-000+00+++-00-0+00+00+0-+0+0+0-00000--00+0000-+-0",
      "--+00000+0--0000-0000+--0-000-+000+00-++00+0+00++0-00-0++++0-0++-0-+-000++-+00+-00-00-000+0+0+0++0+-00++-+---0+-0+0-000000++0+-",
      "+0+00--00-+++0+0+0-000+-++-+-00-000000-0-+00000-++0-0000+00-+-000--0-00+00-0+-+0++0-++00++0+-00-0+0++0-0++++-0++--0000--000+000",
      "0-00-++--00-++00+00-000++00--0-+-+000000-+-0+0+000+0---000--++0+--0-+0-0+-+++++0+00++0000-+0+0000+0+00-0+-0-+00-0+0-0++000+0000",
      "000++0+0-+-0-00-0+0+0++0+--00+0000-000+00+00-+++0-0+00000+0++-+00++-0+-+++--0--00-0--000+-00+-0-+0+000++---0000++-000-0+00-+000",
      "+0+-0-000++-+00000+00--0+-0000-0-000000+--0-+0+--++00+----++0+00+00+0-0-+-0-0+0+00+++000++00+0-+00--000-0++-+0--+00+000+0000++0",
  };
  return index >= 1 && index <= 24 ? table[index] : "";
}
// Narrowband channel numbers by centre frequency, -1 if none.
inline int channel_number(std::uint64_t hz) {
  static const std::pair<int, std::uint64_t> channels[] = {
      {0, 499200000ULL},   {1, 3494400000ULL},  {2, 3993600000ULL},  {3, 4492800000ULL},
      {5, 6489600000ULL},  {6, 6988800000ULL},  {8, 7488000000ULL},  {9, 7987200000ULL},
      {10, 8486400000ULL}, {12, 8985600000ULL}, {13, 9484800000ULL}, {14, 9984000000ULL}};
  for (const auto& c : channels)
    if (c.second == hz) return c.first;
  return -1;
}
// Preamble codes allowed on a narrowband channel: its two length-31 codes,
// the length-127 codes 9-12 and the DPS codes 13-16 and 21-24.
inline std::vector<unsigned> channel_codes(int channel) {
  std::vector<unsigned> codes;
  switch (channel) {
  case 0:
  case 1:
  case 8:
  case 12: codes = {1, 2}; break;
  case 2:
  case 5:
  case 9:
  case 13: codes = {3, 4}; break;
  case 3:
  case 6:
  case 10:
  case 14: codes = {5, 6}; break;
  default: break;
  }
  for (unsigned c : {9u, 10u, 11u, 12u, 13u, 14u, 15u, 16u, 21u, 22u, 23u, 24u}) codes.push_back(c);
  return codes;
}

// GF(2^6), field polynomial 1 + x + x^6.
struct Gf64 {
  std::array<std::uint8_t, 126> exp{};
  std::array<std::uint8_t, 64> log{};
  Gf64() {
    unsigned v = 1;
    for (int i = 0; i < 63; ++i) {
      exp[i] = exp[i + 63] = std::uint8_t(v);
      log[v] = std::uint8_t(i);
      v <<= 1;
      if (v & 64) v ^= 0x43;
    }
  }
  std::uint8_t mul(std::uint8_t a, std::uint8_t b) const {
    return a && b ? exp[log[a] + log[b]] : 0;
  }
  std::uint8_t div(std::uint8_t a, std::uint8_t b) const {
    return a ? exp[(log[a] + 63 - log[b]) % 63] : 0;
  }
  std::uint8_t pow(int e) const {
    e %= 63;
    return exp[e < 0 ? e + 63 : e];
  }
};
inline const Gf64& gf64() {
  static const Gf64 g;
  return g;
}

// One RS6(63,55) block as sent: I data bits (I <= 330) then 48 parity bits.
// Corrects up to four symbol errors in place; false if uncorrectable or a
// correction would touch the shortened (zero) part.
inline bool rs_correct(std::uint8_t* bits, std::size_t data_bits, unsigned& corrected) {
  const auto& g = gf64();
  const std::size_t pad = 330 - data_bits;
  std::array<std::uint8_t, 63> c{}; // c[d]: coefficient of x^d
  for (int k = 0; k < 55; ++k) {
    unsigned v = 0;
    for (int j = 0; j < 6; ++j) {
      const std::size_t p = std::size_t(6 * k + j);
      if (p >= pad) v |= unsigned(bits[p - pad] & 1) << j;
    }
    c[62 - k] = std::uint8_t(v);
  }
  for (int k = 0; k < 8; ++k) {
    unsigned v = 0;
    for (int j = 0; j < 6; ++j) v |= unsigned(bits[data_bits + 6 * k + j] & 1) << j;
    c[7 - k] = std::uint8_t(v);
  }
  auto syndromes = [&](std::array<std::uint8_t, 9>& s) {
    bool zero = true;
    for (int i = 1; i <= 8; ++i) {
      std::uint8_t v = 0;
      for (int d = 0; d < 63; ++d)
        if (c[d]) v ^= g.mul(c[d], g.pow(i * d));
      s[i] = v;
      zero &= !v;
    }
    return zero;
  };
  std::array<std::uint8_t, 9> s{};
  if (syndromes(s)) return true;
  // Berlekamp-Massey.
  std::array<std::uint8_t, 9> lambda{1}, b{1};
  int degree = 0, shift = 1;
  std::uint8_t last = 1;
  for (int n = 0; n < 8; ++n) {
    std::uint8_t d = s[n + 1];
    for (int i = 1; i <= degree; ++i) d ^= g.mul(lambda[i], s[n + 1 - i]);
    if (!d) {
      ++shift;
      continue;
    }
    const auto previous = lambda;
    const auto coefficient = g.div(d, last);
    for (int i = 0; i + shift < 9; ++i) lambda[i + shift] ^= g.mul(coefficient, b[i]);
    if (2 * degree <= n) {
      degree = n + 1 - degree;
      b = previous;
      last = d;
      shift = 1;
    } else
      ++shift;
  }
  if (degree > 4) return false;
  std::vector<int> positions;
  for (int d = 0; d < 63; ++d) {
    std::uint8_t v = 0;
    for (int i = 0; i <= degree; ++i) v ^= g.mul(lambda[i], g.pow(-i * d));
    if (!v) positions.push_back(d);
  }
  if (int(positions.size()) != degree) return false;
  // Forney with first root alpha^1: e = Omega(X^-1) / Lambda'(X^-1).
  std::array<std::uint8_t, 8> omega{};
  for (int i = 0; i < 8; ++i)
    for (int j = 0; j <= std::min(i, degree); ++j) omega[i] ^= g.mul(lambda[j], s[i - j + 1]);
  for (int d : positions) {
    std::uint8_t numerator = 0, denominator = 0;
    for (int i = 0; i < 8; ++i) numerator ^= g.mul(omega[i], g.pow(-d * i));
    for (int i = 1; i <= degree; i += 2) denominator ^= g.mul(lambda[i], g.pow(-d * (i - 1)));
    if (!denominator) return false;
    c[d] ^= g.div(numerator, denominator);
  }
  if (!syndromes(s)) return false;
  for (int k = 0; k < 55; ++k)
    for (int j = 0; j < 6; ++j) {
      const std::size_t p = std::size_t(6 * k + j);
      const std::uint8_t bit = (c[62 - k] >> j) & 1;
      if (p < pad) {
        if (bit) return false;
      } else
        bits[p - pad] = bit;
    }
  for (int k = 0; k < 8; ++k)
    for (int j = 0; j < 6; ++j) bits[data_bits + 6 * k + j] = (c[7 - k] >> j) & 1;
  corrected += unsigned(positions.size());
  return true;
}

// PHR SECDED parity H13..H18 from H0..H12.
inline std::array<std::uint8_t, 6> phr_parity(const std::uint8_t* b) {
  const std::uint8_t h18 = b[1] ^ b[0] ^ b[8] ^ b[6] ^ b[4] ^ b[3] ^ b[10] ^ b[11];
  const std::uint8_t h17 = b[0] ^ b[6] ^ b[5] ^ b[3] ^ b[2] ^ b[9] ^ b[10] ^ b[12];
  const std::uint8_t h16 = b[1] ^ b[8] ^ b[7] ^ b[3] ^ b[2] ^ b[9] ^ b[10];
  const std::uint8_t h15 = b[8] ^ b[7] ^ b[6] ^ b[5] ^ b[4] ^ b[9] ^ b[10];
  const std::uint8_t h14 = b[12] ^ b[11];
  std::uint8_t h13 = h14 ^ h15 ^ h16 ^ h17 ^ h18;
  for (int i = 0; i < 13; ++i) h13 ^= b[i];
  return {h13, h14, h15, h16, h17, h18};
}
inline bool phr_valid(const std::uint8_t* h) {
  const auto p = phr_parity(h);
  for (int i = 0; i < 6; ++i)
    if (p[i] != h[13 + i]) return false;
  return true;
}

// K=3 rate-1/2 code: g0 = x[n-1] (burst position), g1 = x[n] ^ x[n-2]
// (polarity). metrics[k] = correlation of symbol k's first and second
// half-symbol burst; hypothesis (g0, g1) scores metrics[k][g0] * (1 - 2 g1).
inline std::vector<std::uint8_t> viterbi(const std::vector<std::array<float, 2>>& metrics,
                                         bool terminated) {
  const std::size_t n = metrics.size();
  std::vector<std::array<std::uint8_t, 4>> from(n);
  const double none = -1e300;
  std::array<double, 4> score{0, none, none, none};
  for (std::size_t k = 0; k < n; ++k) {
    std::array<double, 4> next{none, none, none, none};
    for (int s = 0; s < 4; ++s) {
      if (score[s] <= none) continue;
      for (int bit = 0; bit < 2; ++bit) {
        const int g0 = s & 1, g1 = bit ^ (s >> 1), to = bit | ((s & 1) << 1);
        const double v = score[s] + double(metrics[k][g0]) * (g1 ? -1 : 1);
        if (v > next[to]) {
          next[to] = v;
          from[k][to] = std::uint8_t(s);
        }
      }
    }
    score = next;
  }
  int s = 0;
  if (!terminated) s = int(std::max_element(score.begin(), score.end()) - score.begin());
  std::vector<std::uint8_t> bits(n);
  for (std::size_t k = n; k-- > 0;) {
    bits[k] = std::uint8_t(s & 1);
    s = from[k][s];
  }
  return bits;
}

inline std::uint16_t crc16(const std::uint8_t* bytes, std::size_t size) {
  std::uint16_t crc = 0;
  for (std::size_t i = 0; i < size; ++i) {
    crc ^= bytes[i];
    for (int bit = 0; bit < 8; ++bit) crc = std::uint16_t((crc >> 1) ^ ((crc & 1) ? 0x8408 : 0));
  }
  return crc;
}
inline std::uint32_t crc32(const std::uint8_t* bytes, std::size_t size) {
  std::uint32_t crc = 0xffffffffU;
  for (std::size_t i = 0; i < size; ++i) {
    crc ^= bytes[i];
    for (int bit = 0; bit < 8; ++bit) crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320U : 0);
  }
  return ~crc;
}

struct Frame {
  std::vector<std::uint8_t> psdu; // including the FCS
  std::uint64_t first = 0, end = 0;
  double rmarker = 0; // sample of the first chip after the SFD (strongest path)
  unsigned code = 0, rate_kbps = 0, phr_rate_kbps = 0, fcs_bits = 16, preamble_symbols = 0,
           preamble_field = 0, rs_corrections = 0;
  std::string sfd; // "0".."4" (802.15.4z selector; 0 is the 802.15.4a short SFD) or "long"
  bool sts = false, ranging = false, phr_corrected = false;
  double cfo_hz = 0, prf_mhz = 0;
};

class HrpReceiver {
  struct Code {
    unsigned index = 0, length = 0, delta = 0, period = 0, zeroes = 0;
    std::vector<int> offsets;
    std::vector<float> signs;
    std::vector<std::uint8_t> scrambler; // s_0, s_1, ...
  };
  struct Rates {
    unsigned bursts, hops, cpb_110, cpb_850, cpb_6810, cpb_27240;
  };
  enum class Outcome { done, failed, more };
  struct Result {
    Outcome outcome;
    std::uint64_t next;
  };
  struct Pattern {
    const char* name;
    std::vector<int> chips;
  };

  double center_;
  std::function<void(Frame)> emit_;
  std::vector<Code> codes_;
  std::vector<unsigned> periods_;
  std::vector<cf> buffer_;
  std::uint64_t base_ = 0, scan_ = 0;
  bool started_ = false;
  std::vector<Pattern> patterns_;
  static constexpr std::size_t step_ = 496;
  static constexpr std::size_t history_ = 64 * 1016;
  static constexpr std::size_t max_pending_ = 24000000;

  cf at(std::uint64_t n) const { return buffer_[std::size_t(n - base_)]; }
  std::uint64_t end() const { return base_ + buffer_.size(); }
  static Rates rates(const Code& c) {
    return c.length == 127 ? Rates{8, 2, 512, 64, 8, 2} : Rates{32, 8, 128, 16, 2, 0};
  }
  static unsigned cpb(const Rates& r, unsigned kbps) {
    return kbps == 110     ? r.cpb_110
           : kbps == 850   ? r.cpb_850
           : kbps == 6810  ? r.cpb_6810
           : kbps == 27240 ? r.cpb_27240
                           : 0;
  }
  static cf interpolate(cf a, cf b, cf c, cf d, double mu) {
    const float t = float(mu);
    const cf c0 = b, c1 = 0.5f * (c - a), c2 = a - 2.5f * b + 2.f * c - 0.5f * d,
             c3 = 0.5f * (d - a) + 1.5f * (b - c);
    return ((c3 * t + c2) * t + c1) * t + c0;
  }
  cf correlate(const Code& c, std::uint64_t n) const {
    const cf* x = buffer_.data() + (n - base_);
    cf sum{};
    for (std::size_t k = 0; k < c.offsets.size(); ++k) sum += c.signs[k] * x[c.offsets[k]];
    return sum;
  }
  // Correlation at a fractional sample; needs [t-1, t+2+span] in the buffer.
  cf correlate_at(const Code& c, double t) const {
    const auto n = std::uint64_t(std::floor(t));
    return interpolate(correlate(c, n - 1), correlate(c, n), correlate(c, n + 1),
                       correlate(c, n + 2), t - double(n));
  }
  bool available(double t, double span) const {
    return t - 2 >= double(base_) && t + span + 3 < double(end());
  }

  // Normalized correlation of the signal with itself one preamble period
  // later, against the same at a lag where the preamble's periodic
  // autocorrelation is zero: a tone or DC correlates equally at both lags, a
  // preamble only at the period. Sums are kept per half-period chunk and
  // windows of 16 and 32 chunks (about 8 and 16 symbols) are tested, the
  // longer one at a lower threshold. For noise the statistic is Rayleigh
  // with scale 1/sqrt(2 W): the thresholds sit 5.7 and 5.3 scales up, about
  // one false start per thousand million-sample captures.
  struct Sums {
    std::complex<double> a{}, z{};
    double e = 0, f = 0, g = 0;
  };
  std::vector<std::deque<Sums>> sums_;
  std::uint64_t origin_ = 0;
  Sums chunk(std::uint64_t n, unsigned period) const {
    const unsigned zero_lag = period == 1016 ? 504 : 480;
    const cf* x = buffer_.data() + (n - base_);
    Sums s;
    for (std::size_t i = 0; i < step_; ++i) {
      const auto v = std::complex<double>(x[i]);
      s.a += v * std::conj(std::complex<double>(x[i + period]));
      s.z += v * std::conj(std::complex<double>(x[i + zero_lag]));
      s.e += std::norm(v);
      s.f += std::norm(x[i + period]);
      s.g += std::norm(x[i + zero_lag]);
    }
    return s;
  }
  bool periodic(std::uint64_t n, std::size_t slot, double& cfo) {
    if (n < origin_ || (n - origin_) % step_) {
      origin_ = n;
      for (auto& d : sums_) d.clear();
    }
    while (origin_ < n) {
      for (auto& d : sums_)
        if (!d.empty()) d.pop_front();
      origin_ += step_;
    }
    auto& d = sums_[slot];
    const unsigned period = periods_[slot];
    while (d.size() < 32) d.push_back(chunk(origin_ + d.size() * step_, period));
    Sums total;
    for (std::size_t k = 0; k < 32; ++k) {
      total.a += d[k].a;
      total.z += d[k].z;
      total.e += d[k].e;
      total.f += d[k].f;
      total.g += d[k].g;
      if (k != 15 && k != 31) continue;
      if (total.e <= 0 || total.f <= 0 || total.g <= 0) return false;
      const double rho = std::abs(total.a) / std::sqrt(total.e * total.f),
                   rho0 = std::abs(total.z) / std::sqrt(total.e * total.g);
      if (rho > (k == 15 ? 0.045 : 0.03) && rho > 3 * rho0) {
        // x[i] conj(x[i+P]) turns by -2 pi cfo P / fs.
        cfo = -std::arg(total.a) * sample_rate / (2 * pi * period);
        return true;
      }
    }
    return false;
  }

  Result acquire(std::uint64_t n0, unsigned period, double cfo, bool final);
  Result decode(const Code& code, double anchor, const std::vector<double>& q,
                const std::vector<cf>& v, std::size_t sfd_start, double rmarker, double cfo,
                std::uint64_t first, unsigned preamble_symbols, const char* sfd, bool final,
                bool& crc_failure);

public:
  std::uint64_t frames = 0, candidates = 0, crc_failures = 0;
  HrpReceiver(std::uint64_t center_hz, const std::vector<unsigned>& codes,
              std::function<void(Frame)> emit)
      : center_(double(center_hz)), emit_(std::move(emit)) {
    for (unsigned index : codes) {
      Code c;
      const std::string text = code_text(index);
      if (text.empty()) continue;
      c.index = index;
      c.length = unsigned(text.size());
      c.delta = c.length == 127 ? 4 : 16;
      c.period = 2 * c.delta * c.length;
      std::vector<std::uint8_t> s;
      for (unsigned k = 0; k < c.length; ++k) {
        if (text[k] == '0') continue;
        c.offsets.push_back(int(2 * c.delta * k));
        c.signs.push_back(text[k] == '+' ? 1.f : -1.f);
        if (s.size() < 15) s.push_back(text[k] == '+');
      }
      // s_n = s_(n-14) ^ s_(n-15), seeded with s_-15..s_-1. Long enough for
      // a 127-octet PSDU at 110 kb/s (1229 symbols of 512 chips).
      for (std::size_t n = 0; n < 1300 * 512; ++n) s.push_back(s[s.size() - 14] ^ s[s.size() - 15]);
      c.scrambler.assign(s.begin() + 15, s.end());
      if (std::find(periods_.begin(), periods_.end(), c.period) == periods_.end())
        periods_.push_back(c.period);
      sums_.resize(periods_.size());
      codes_.push_back(std::move(c));
    }
    auto ternary = [](const char* text) {
      std::vector<int> v;
      for (const char* p = text; *p; ++p) v.push_back(*p == '+' ? 1 : *p == '-' ? -1 : 0);
      return v;
    };
    // Longest first: the 802.15.4a long SFD begins with the short one, and
    // every candidate is tried in turn until a frame checks out.
    patterns_ = {
        {"long", ternary("0+0-+00-0+0-+00--00+0-0+0+000-0-0-00+0--0-+0000++00---+-++0000++")},
        {"4", ternary("-------+--+--+-+-+---++---+-++--")},
        {"3", ternary("-----++--+-+--+-")},
        {"2", ternary("---+--+-")},
        {"0", ternary("0+0-+00-")},
        {"1", ternary("--+-")}};
  }
  void before_input(std::uint64_t first) {
    if (started_ && first != end()) {
      process(true);
      buffer_.clear();
      for (auto& d : sums_) d.clear();
      started_ = false;
    }
  }
  // Interleaved I/Q floats.
  void consume(const float* iq, std::size_t count, std::uint64_t first) {
    before_input(first);
    if (!started_) {
      started_ = true;
      base_ = scan_ = first;
    }
    const std::size_t n = count / 2;
    buffer_.reserve(buffer_.size() + n);
    for (std::size_t i = 0; i < n; ++i) buffer_.emplace_back(iq[2 * i], iq[2 * i + 1]);
    process(false);
  }
  void finish() {
    if (started_) process(true);
    buffer_.clear();
    for (auto& d : sums_) d.clear();
    started_ = false;
  }

  void process(bool final) {
    for (;;) {
      if (scan_ < base_) scan_ = base_;
      if (scan_ + 32 * step_ + 21 * 1016 > end()) break;
      unsigned period = 0;
      double cfo = 0;
      for (std::size_t slot = 0; slot < periods_.size(); ++slot)
        if (periodic(scan_, slot, cfo)) {
          period = periods_[slot];
          break;
        }
      if (!period) {
        scan_ += step_;
        continue;
      }
      const auto r = acquire(scan_, period, cfo, final);
      if (r.outcome == Outcome::more) {
        if (end() - scan_ < max_pending_) return;
        ++candidates;
        scan_ += step_;
        continue;
      }
      ++candidates;
      scan_ = std::max<std::uint64_t>(r.next, scan_ + step_);
    }
    if (final) {
      scan_ = end();
      return;
    }
    if (scan_ > base_ + history_) {
      const auto drop = std::size_t(scan_ - history_ - base_);
      buffer_.erase(buffer_.begin(), buffer_.begin() + std::ptrdiff_t(drop));
      base_ += drop;
    }
  }
};

inline HrpReceiver::Result HrpReceiver::acquire(std::uint64_t n0, unsigned period, double cfo,
                                                bool final) {
  // Code and strongest path: sixteen periods accumulated non-coherently.
  const Code* best = nullptr;
  double best_energy = 0, best_ratio = 0;
  std::uint64_t peak = 0;
  std::vector<double> energy(period);
  for (const auto& c : codes_) {
    if (c.period != period) continue;
    for (unsigned lag = 0; lag < period; ++lag) {
      double e = 0;
      for (unsigned j = 0; j < 16; ++j)
        e += std::norm(correlate(c, n0 + period + lag + std::uint64_t(j) * period));
      energy[lag] = e;
    }
    const auto top = std::max_element(energy.begin(), energy.end());
    const double maximum = *top;
    const auto lag = unsigned(top - energy.begin());
    std::nth_element(energy.begin(), energy.begin() + period / 2, energy.end());
    const double ratio = maximum / std::max(1e-30, energy[period / 2]);
    if (ratio > best_ratio) {
      best_ratio = ratio;
      best = &c;
      best_energy = maximum;
      peak = n0 + period + lag;
    }
  }
  // Sixteen periods: for noise each lag is Gamma(16)-distributed, and the
  // largest of 16 codes x 1016 lags stays below 2.4 times the median.
  if (!best || best_ratio < 2.8) return {Outcome::failed, n0 + step_};
  const Code& code = *best;
  const double reference = best_energy / 16;
  auto symbol = [&](double frequency) { return double(period) / (1 + frequency / center_); };
  double samples = symbol(cfo);
  // The detection window can start before the preamble does: move the
  // anchor to the first symbol that is present, then count earlier
  // preamble symbols still in the buffer.
  double anchor = double(peak);
  for (unsigned k = 0; k < 16 && std::norm(correlate_at(code, anchor)) < 0.2 * reference; ++k)
    anchor += samples;
  unsigned back = 0;
  while (back < 4096) {
    const double t = anchor - (back + 1) * samples;
    if (!available(t, 0) || std::norm(correlate_at(code, t)) < 0.2 * reference) break;
    ++back;
  }
  const auto first = std::uint64_t(std::max(double(base_), anchor - back * samples - 24));
  // Carrier offset from the code correlations of the first sixteen
  // symbols: far cleaner than the detector's estimate, which may include
  // noise before the preamble.
  std::complex<double> turn{};
  unsigned turns = 0, last_strong = 0;
  for (unsigned j = 0; j + 1 < 16 && available(anchor + (j + 1) * samples, period); ++j) {
    turn += std::complex<double>(correlate_at(code, anchor + (j + 1) * samples)) *
            std::conj(std::complex<double>(correlate_at(code, anchor + j * samples)));
    ++turns;
  }
  if (turns) {
    cfo = std::arg(turn) * sample_rate / (2 * pi * samples);
    samples = symbol(cfo);
  }
  std::vector<double> q;
  std::vector<cf> v;
  std::vector<std::pair<std::size_t, const char*>> tried;
  bool crc_failure = false;
  auto failed = [&](std::uint64_t next) {
    if (crc_failure) ++crc_failures;
    return Result{Outcome::failed, next};
  };
  auto derotated = [&](std::size_t i) {
    return v[i] * std::polar(1.f, float(-2 * pi * cfo * (q[i] - anchor) / sample_rate));
  };
  for (std::size_t j = 0; j < 4096 + 200; ++j) {
    const double t = anchor + double(j) * samples;
    if (!available(t, period)) {
      if (final) return failed(std::uint64_t(t));
      return {Outcome::more, 0};
    }
    q.push_back(t);
    v.push_back(correlate_at(code, t));
    // Reference: the mean of the eight previous derotated symbols.
    cf ref{};
    if (j >= 8) {
      for (std::size_t i = j - 8; i < j; ++i) ref += derotated(i);
      ref /= 8.f;
    } else
      ref = derotated(0);
    const cf d = derotated(j);
    const float level = std::abs(ref);
    if (std::abs(d) > 0.3f * std::sqrt(float(reference))) last_strong = unsigned(j);
    if (j >= 1 && j > last_strong + 80) break;
    // Carrier offset from consecutive symbols that both look like preamble.
    if (j >= 1 && level > 0) {
      const cf u = std::conj(ref) / level, a = derotated(j - 1) * u, b = d * u;
      if (a.real() > 0.5f * level && b.real() > 0.5f * level) {
        turn += std::complex<double>(v[j]) * std::conj(std::complex<double>(v[j - 1]));
        if (++turns >= 4) {
          cfo = std::arg(turn) * sample_rate / (2 * pi * samples);
          samples = symbol(cfo);
        }
      }
    }
    if (j < 12) continue;
    for (const auto& p : patterns_) {
      const std::size_t length = p.chips.size();
      if (j + 1 < length + 8) continue;
      const std::size_t start = j + 1 - length;
      cf r{};
      for (std::size_t i = start - 8; i < start; ++i) r += derotated(i);
      const float rl = std::abs(r) / 8;
      if (rl <= 0) continue;
      const cf u = std::conj(r) / std::abs(r);
      double dot = 0, power = 0, weight = 0;
      for (std::size_t k = 0; k < length; ++k) {
        const cf s = derotated(start + k);
        dot += p.chips[k] * (s * u).real();
        power += std::norm(s);
        weight += std::abs(p.chips[k]);
      }
      if (power <= 0 || dot / std::sqrt(weight * power) < 0.6 || dot / weight < 0.5 * rl) continue;
      bool seen = false;
      for (const auto& t2 : tried) seen |= t2.first == start && t2.second == p.name;
      if (seen) continue;
      tried.emplace_back(start, p.name);
      const auto r2 = decode(code, anchor, q, v, start, t + samples, cfo, first,
                             back + unsigned(start), p.name, final, crc_failure);
      if (r2.outcome == Outcome::done) return r2;
      if (r2.outcome == Outcome::more) return r2;
    }
  }
  return failed(std::uint64_t(q.empty() ? double(n0 + step_) : q.back()));
}

inline HrpReceiver::Result HrpReceiver::decode(const Code& code, double anchor,
                                               const std::vector<double>& q,
                                               const std::vector<cf>& v, std::size_t sfd_start,
                                               double rmarker, double cfo, std::uint64_t first,
                                               unsigned preamble_symbols, const char* sfd,
                                               bool final, bool& crc_failure) {
  (void)v;
  const double omega = 2 * pi * cfo / sample_rate;
  const double spc = 2 / (1 + cfo / center_);
  // Code with the carrier offset removed: correlation of the derotated
  // signal at n is turn(n) * sum(w_k x[n + o_k]).
  std::vector<cf> w(code.offsets.size());
  for (std::size_t k = 0; k < w.size(); ++k)
    w[k] = code.signs[k] * std::polar(1.f, float(-omega * code.offsets[k]));
  auto turn = [&](double n) { return std::polar(1.f, float(-omega * (n - anchor))); };
  auto correlate_d = [&](std::uint64_t n) {
    const cf* x = buffer_.data() + (n - base_);
    cf sum{};
    for (std::size_t k = 0; k < w.size(); ++k) sum += w[k] * x[code.offsets[k]];
    return sum * turn(double(n));
  };
  // Channel estimate from up to 32 preamble symbols before the SFD, as
  // taps from 24 samples before to 48 after the strongest path.
  constexpr int before = 24, after = 48, taps = before + after + 1;
  const std::size_t from = sfd_start > 34 ? sfd_start - 34 : 0,
                    to = sfd_start > 2 ? sfd_start - 2 : 0;
  if (to < from + 4) return {Outcome::failed, 0};
  std::vector<cf> h(taps);
  for (std::size_t i = from; i < to; ++i) {
    const double t = q[i];
    const auto n = std::uint64_t(std::floor(t));
    const double mu = t - double(n);
    if (n < base_ + before + 2) return {Outcome::failed, 0};
    std::vector<cf> r(taps + 3);
    for (int k = 0; k < taps + 3; ++k) r[k] = correlate_d(n - before - 1 + std::uint64_t(k));
    for (int k = 0; k < taps; ++k) h[k] += interpolate(r[k], r[k + 1], r[k + 2], r[k + 3], mu);
  }
  float strongest = 0;
  for (auto& tap : h) {
    tap /= float((to - from) * code.offsets.size());
    strongest = std::max(strongest, std::norm(tap));
  }
  for (auto& tap : h)
    if (std::norm(tap) < 0.03f * strongest) tap = 0;
  // RAKE output y[n] = turn(n) * sum(g_k x[n + k - before]).
  std::vector<cf> g(taps);
  for (int k = 0; k < taps; ++k)
    g[k] = std::conj(h[k]) * std::polar(1.f, float(-omega * (k - before)));
  const auto y_base = std::uint64_t(std::max(double(base_ + before + 2), rmarker - 64));
  std::vector<cf> y;
  std::vector<std::uint8_t> have;
  auto y_at = [&](std::uint64_t n) -> cf {
    const auto i = std::size_t(n - y_base);
    if (i >= y.size()) {
      y.resize(i + 4096);
      have.resize(i + 4096);
    }
    if (!have[i]) {
      const cf* x = buffer_.data() + (n - before - base_);
      cf sum{};
      for (int k = 0; k < taps; ++k)
        if (g[k] != cf{}) sum += g[k] * x[k];
      y[i] = sum * turn(double(n));
      have[i] = 1;
    }
    return y[i];
  };
  auto y_interp = [&](double t) {
    const auto n = std::uint64_t(std::floor(t));
    return interpolate(y_at(n - 1), y_at(n), y_at(n + 1), y_at(n + 2), t - double(n));
  };
  const Rates rate = rates(code);
  const std::vector<std::uint64_t> sts_offsets =
      code.length == 127 ? std::vector<std::uint64_t>{0, 33792} : std::vector<std::uint64_t>{0};
  std::vector<unsigned> phr_rates = {850, 110};
  if (code.length == 127) phr_rates.insert(phr_rates.begin() + 1, 6810);
  // Two passes: PHRs that check out exactly first; single-bit corrections
  // only once no hypothesis decodes without one.
  for (int pass = 0; pass < 2; ++pass)
    for (auto sts : sts_offsets)
      for (unsigned phr_rate : phr_rates) {
        double theta = 0, timing = 0;
        std::vector<std::array<float, 2>> metrics;
        std::size_t scrambled = 0;
        std::uint64_t chip = sts;
        // Demodulates symbols at `chips_per_burst`; false if the samples are not here yet.
        auto demodulate = [&](std::size_t count, unsigned chips_per_burst) {
          const unsigned m = rate.hops == 2 ? 1 : 3, symbol_chips = rate.bursts * chips_per_burst,
                         half = symbol_chips / 2;
          for (std::size_t k = 0; k < count; ++k) {
            const auto* s = code.scrambler.data() + scrambled;
            unsigned hop = 0;
            for (unsigned j = 0; j < m; ++j) hop |= unsigned(s[j]) << j;
            const double last = rmarker + timing + double(chip + symbol_chips) * spc;
            if (!available(last, after + 2)) return false;
            cf z[2];
            for (int b = 0; b < 2; ++b) {
              cf sum{};
              const std::uint64_t start = chip + b * half + hop * chips_per_burst;
              for (unsigned n = 0; n < chips_per_burst; ++n) {
                const cf value = y_interp(rmarker + timing + double(start + n) * spc);
                sum += s[n] ? -value : value;
              }
              z[b] = sum;
            }
            const int winner = std::norm(z[1]) > std::norm(z[0]) ? 1 : 0;
            const cf unit = std::polar(1.f, float(-theta));
            metrics.push_back({(z[0] * unit).real(), (z[1] * unit).real()});
            const cf u = z[winner] * unit;
            theta += 0.2 * 0.5 * std::arg(u * u);
            // Early-late timing on the stronger burst.
            float early = 0, late = 0;
            {
              cf e{}, l{};
              const std::uint64_t start = chip + winner * half + hop * chips_per_burst;
              for (unsigned n = 0; n < chips_per_burst; ++n) {
                const double t = rmarker + timing + double(start + n) * spc;
                const cf ev = y_interp(t - 0.5), lv = y_interp(t + 0.5);
                e += s[n] ? -ev : ev;
                l += s[n] ? -lv : lv;
              }
              early = std::abs(e);
              late = std::abs(l);
            }
            if (early + late > 0) timing += 0.1 * (late - early) / (late + early);
            chip += symbol_chips;
            scrambled += chips_per_burst;
          }
          return true;
        };
        if (!demodulate(21, cpb(rate, phr_rate))) {
          if (final) continue;
          return {Outcome::more, 0};
        }
        auto x = viterbi(metrics, false);
        std::array<std::uint8_t, 19> header{};
        std::copy(x.begin(), x.begin() + 19, header.begin());
        bool corrected = false;
        if (!phr_valid(header.data())) {
          if (pass == 0) continue;
          bool fixed = false;
          for (int i = 0; i < 19 && !fixed; ++i) {
            header[i] ^= 1;
            fixed = phr_valid(header.data());
            if (!fixed) header[i] ^= 1;
          }
          if (!fixed) continue;
          corrected = true;
        }
        if (header[10]) continue;
        static const unsigned kbps[4] = {110, 850, 6810, 27240};
        const unsigned data_rate = kbps[header[0] << 1 | header[1]];
        unsigned length = 0;
        for (int i = 2; i <= 8; ++i) length = length << 1 | header[i];
        if (phr_rate == 110 && data_rate != 110) continue;
        if (phr_rate == 850 && data_rate == 110) continue;
        if (phr_rate == 6810 && data_rate != 6810) continue;
        const unsigned data_cpb = cpb(rate, data_rate);
        if (!data_cpb || length < 2) continue;
        const std::size_t data_bits = 8 * std::size_t(length), blocks = (data_bits + 329) / 330,
                          coded = data_bits + 48 * blocks;
        if (!demodulate(coded, data_cpb)) {
          if (final) continue;
          return {Outcome::more, 0};
        }
        x = viterbi(metrics, true);
        std::vector<std::uint8_t> bits(x.begin() + 19, x.begin() + 19 + std::ptrdiff_t(coded));
        unsigned corrections = 0;
        std::vector<std::uint8_t> data;
        bool ok = true;
        for (std::size_t b = 0, at = 0; b < blocks && ok; ++b) {
          const std::size_t size = std::min<std::size_t>(330, data_bits - b * 330);
          ok = rs_correct(bits.data() + at, size, corrections);
          data.insert(data.end(), bits.begin() + std::ptrdiff_t(at),
                      bits.begin() + std::ptrdiff_t(at + size));
          at += size + 48;
        }
        if (!ok) {
          crc_failure = true;
          continue;
        }
        std::vector<std::uint8_t> psdu(length);
        for (std::size_t i = 0; i < data_bits; ++i) psdu[i / 8] |= std::uint8_t(data[i] << (i % 8));
        unsigned fcs = 0;
        const std::uint16_t c16 = crc16(psdu.data(), length - 2);
        if (psdu[length - 2] == (c16 & 0xff) && psdu[length - 1] == (c16 >> 8))
          fcs = 16;
        else if (length >= 4) {
          const std::uint32_t c32 = crc32(psdu.data(), length - 4);
          if (psdu[length - 4] == (c32 & 0xff) && psdu[length - 3] == ((c32 >> 8) & 0xff) &&
              psdu[length - 2] == ((c32 >> 16) & 0xff) && psdu[length - 1] == (c32 >> 24))
            fcs = 32;
        }
        if (!fcs) {
          crc_failure = true;
          continue;
        }
        Frame f;
        f.psdu = std::move(psdu);
        f.first = first;
        f.end = std::uint64_t(std::ceil(rmarker + timing + double(chip) * spc));
        f.rmarker = rmarker;
        f.code = code.index;
        f.rate_kbps = data_rate;
        f.phr_rate_kbps = phr_rate;
        f.fcs_bits = fcs;
        f.preamble_symbols = preamble_symbols;
        static const unsigned durations[4] = {16, 64, 1024, 4096};
        f.preamble_field = durations[header[11] << 1 | header[12]];
        f.rs_corrections = corrections;
        f.sfd = sfd;
        f.sts = sts != 0;
        f.ranging = header[9];
        f.phr_corrected = corrected;
        f.cfo_hz = cfo;
        f.prf_mhz = code.length == 127 ? 62.4 : 15.6;
        ++frames;
        crc_failure = false;
        const auto next = f.end;
        emit_(std::move(f));
        return {Outcome::done, next};
      }
  return {Outcome::failed, 0};
}
} // namespace airwolf::uwb
