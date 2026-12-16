// SPDX-License-Identifier: BSD-3-Clause
#pragma once
// UHF RFID, EPC Gen2 (GS1 EPC UHF Gen2 Air Interface / ISO/IEC 18000-63),
// receive-only: reader commands and the tag replies they ask for.
//
// Reader to tag: the reader's carrier, amplitude-keyed (DSB-ASK, SSB-ASK or
// PR-ASK; all three dip the envelope) with pulse-interval encoding. A
// command starts with a delimiter (12.5 us low), then data-0 (one Tari,
// 6.25-25 us), RTcal (data-0 + data-1) and, before a Query only, TRcal.
// Symbols are measured between rising edges of the envelope; a symbol
// shorter than RTcal/2 is a 0. Query carries a CRC-5, most other commands a
// CRC-16; QueryRep, ACK, QueryAdjust and NAK carry none and are only
// checked for their exact length.
//
// Tag to reader: the tag backscatters the reader's continuous carrier,
// starting T1 = max(RTcal, 10/BLF) after the command, at the backscatter link
// frequency BLF = DR / TRcal (DR 8 or 64/3 from the Query) with FM0 or a
// Miller subcarrier (M = 2, 4 or 8) chosen by the Query. A tag's BLF may be
// off by up to 22%, so the receiver searches the preamble over BLF and start
// time, then follows the tag's clock chip by chip. The reply's length
// follows from the command: RN16 after Query/QueryRep/QueryAdjust (16 bits,
// no CRC), PC + EPC + CRC-16 after ACK, handle + CRC-16 after Req_RN and
// Access, header + words + handle + CRC-16 after Read.
//
// Input: channel-centered complex baseband (the reader's carrier near 0 Hz)
// at 4 or 5 MS/s.
#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

namespace airwolf {

inline bool rfid_frequency_valid(std::uint64_t hz) {
  return hz >= 840000000ULL && hz <= 960000000ULL;
}

// Gen2 CRC-5: x^5 + x^3 + 1, preset 01001, MSB first. Over a command and
// its CRC the register ends at zero.
inline unsigned rfid_crc5(const std::uint8_t* bits, std::size_t n) {
  unsigned reg = 0x09;
  for (std::size_t i = 0; i < n; ++i) {
    const unsigned feedback = ((reg >> 4) ^ bits[i]) & 1;
    reg = (reg << 1) & 0x1f;
    if (feedback) reg ^= 0x09;
  }
  return reg;
}
// Gen2 CRC-16 (ISO/IEC 13239: x^16 + x^12 + x^5 + 1, preset 0xFFFF, sent
// inverted, MSB first). Over a message and its CRC the register ends at
// the residue 0x1D0F.
inline unsigned rfid_crc16(const std::uint8_t* bits, std::size_t n) {
  unsigned reg = 0xffff;
  for (std::size_t i = 0; i < n; ++i) {
    const unsigned feedback = ((reg >> 15) ^ bits[i]) & 1;
    reg = (reg << 1) & 0xffff;
    if (feedback) reg ^= 0x1021;
  }
  return reg;
}
inline bool rfid_crc16_ok(const std::uint8_t* bits, std::size_t n) {
  return n > 16 && rfid_crc16(bits, n) == 0x1d0f;
}

inline unsigned rfid_field(const std::vector<std::uint8_t>& bits, std::size_t at,
                           std::size_t width) {
  unsigned value = 0;
  for (std::size_t i = 0; i < width; ++i) value = (value << 1) | bits[at + i];
  return value;
}
// Length of an extensible bit vector (EBV-8) starting at `at`, or 0 if it
// runs past the bits.
inline std::size_t rfid_ebv_bits(const std::vector<std::uint8_t>& bits, std::size_t at) {
  for (std::size_t block = 0; block < 5; ++block) {
    const std::size_t start = at + 8 * block;
    if (start + 8 > bits.size()) return 0;
    if (!bits[start]) return 8 * (block + 1);
  }
  return 0;
}

enum class RfidCheck { none, crc5, crc16 };
struct RfidCommand {
  std::string name;
  RfidCheck check = RfidCheck::none;
};
// Identifies a complete reader command: its code and exact length, and its
// CRC when it has one. Codes outside Gen2's mandatory and optional
// commands are named by their code ("0xD5", "0xE200") and accepted only
// with a valid CRC-16.
inline std::optional<RfidCommand> rfid_command(const std::vector<std::uint8_t>& b) {
  const std::size_t n = b.size();
  if (n < 4) return std::nullopt;
  const auto crc16 = [&](const char* name) -> std::optional<RfidCommand> {
    if (!rfid_crc16_ok(b.data(), n)) return std::nullopt;
    return RfidCommand{name, RfidCheck::crc16};
  };
  if (!b[0] && !b[1]) return n == 4 ? std::optional<RfidCommand>({"QueryRep"}) : std::nullopt;
  if (!b[0]) return n == 18 ? std::optional<RfidCommand>({"ACK"}) : std::nullopt;
  const unsigned code4 = rfid_field(b, 0, 4);
  if (code4 == 0x8) {
    if (n != 22 || rfid_crc5(b.data(), n)) return std::nullopt;
    return RfidCommand{"Query", RfidCheck::crc5};
  }
  if (code4 == 0x9) return n == 9 ? std::optional<RfidCommand>({"QueryAdjust"}) : std::nullopt;
  if (code4 == 0xa) {
    // Target 3, Action 3, MemBank 2, Pointer EBV, Length 8, Mask, Truncate 1, CRC-16.
    const std::size_t pointer = rfid_ebv_bits(b, 12);
    if (!pointer || 12 + pointer + 8 > n) return std::nullopt;
    const std::size_t mask = rfid_field(b, 12 + pointer, 8);
    if (n != 12 + pointer + 8 + mask + 1 + 16) return std::nullopt;
    return crc16("Select");
  }
  if (code4 == 0xb || n < 8) return std::nullopt;
  const unsigned code8 = rfid_field(b, 0, 8);
  if (code8 == 0xc0) return n == 8 ? std::optional<RfidCommand>({"NAK"}) : std::nullopt;
  // Fixed layouts after the code: Req_RN: RN 16; Read: MemBank 2, WordPtr
  // EBV, WordCount 8, RN 16; Write: MemBank 2, WordPtr EBV, Data 16, RN 16;
  // Kill: Password 16, RFU 3, RN 16; Lock: Payload 20, RN 16; Access:
  // Password 16, RN 16; BlockWrite: MemBank 2, WordPtr EBV, WordCount 8,
  // Data, RN 16; BlockErase: MemBank 2, WordPtr EBV, WordCount 8, RN 16.
  const auto pointer = [&](std::size_t extra) -> bool {
    const std::size_t ebv = rfid_ebv_bits(b, 10);
    return ebv && n == 10 + ebv + extra + 32;
  };
  switch (code8) {
  case 0xc1: return n == 40 ? crc16("Req_RN") : std::nullopt;
  case 0xc2: return pointer(8) ? crc16("Read") : std::nullopt;
  case 0xc3: return pointer(16) ? crc16("Write") : std::nullopt;
  case 0xc4: return n == 59 ? crc16("Kill") : std::nullopt;
  case 0xc5: return n == 60 ? crc16("Lock") : std::nullopt;
  case 0xc6: return n == 56 ? crc16("Access") : std::nullopt;
  case 0xc7: {
    const std::size_t ebv = rfid_ebv_bits(b, 10);
    if (!ebv || 10 + ebv + 8 > n) return std::nullopt;
    const std::size_t words = rfid_field(b, 10 + ebv, 8);
    return n == 10 + ebv + 8 + 16 * words + 32 ? crc16("BlockWrite") : std::nullopt;
  }
  case 0xc8: return pointer(8) ? crc16("BlockErase") : std::nullopt;
  default: break;
  }
  if (n < 40) return std::nullopt;
  static constexpr char hex[] = "0123456789ABCDEF";
  std::string name = "0x";
  const unsigned code = (code8 >> 4) == 0xe ? rfid_field(b, 0, 16) : code8;
  for (int shift = (code8 >> 4) == 0xe ? 12 : 4; shift >= 0; shift -= 4)
    name += hex[(code >> shift) & 0xf];
  if (!rfid_crc16_ok(b.data(), n)) return std::nullopt;
  return RfidCommand{name, RfidCheck::crc16};
}

// What a tag answers to a command, as far as this receiver decodes it.
enum class RfidReply { none, rn16, epc, handle, read };
inline RfidReply rfid_reply_to(const std::string& command) {
  if (command == "Query" || command == "QueryRep" || command == "QueryAdjust")
    return RfidReply::rn16;
  if (command == "ACK") return RfidReply::epc;
  if (command == "Req_RN" || command == "Access") return RfidReply::handle;
  if (command == "Read") return RfidReply::read;
  return RfidReply::none;
}
inline const char* rfid_reply_name(RfidReply reply) {
  switch (reply) {
  case RfidReply::rn16: return "RN16";
  case RfidReply::epc: return "EPC";
  case RfidReply::handle: return "Handle";
  case RfidReply::read: return "Data";
  default: return "";
  }
}
// Whether a tag reply of `bits` is complete and, if it carries a CRC,
// whether it passes. RN16 has no CRC; the others end with a CRC-16.
inline RfidCheck rfid_reply_check(RfidReply reply) {
  return reply == RfidReply::rn16 ? RfidCheck::none : RfidCheck::crc16;
}

struct RfidFrame {
  std::vector<std::uint8_t> bits; // one bit per element, in air order
  std::uint64_t first = 0, end = 0;
  bool tag = false;
  std::string kind; // command name or reply kind
  RfidCheck check = RfidCheck::none;
  float tari_us = 0, rtcal_us = 0, trcal_us = 0; // reader; trcal only before Query
  float blf_hz = 0;                              // tag: measured link frequency
  unsigned miller = 0;                           // tag: 1 = FM0, else M
  bool trext = false;                            // tag: pilot tone
  bool echoed = false;                           // RN16: the reader's ACK repeated it
};

class RfidDecoder {
  // Envelope edges and the command in progress.
  struct Edge {
    double at;
    bool rising;
  };
  // Reply parameters of the inventory round, from its Query.
  struct Round {
    bool known = false;
    double blf = 0; // Hz
    unsigned miller = 1;
    bool trext = false;
  };
  struct Pending {
    RfidReply reply;
    double end;        // the command's last rising edge (sample)
    double rtcal;      // samples
    std::size_t words; // Read: requested words; 0 = unknown
    Round round;
    double deadline; // sample by which the longest reply has ended
  };

  std::uint32_t rate_;
  std::function<void(RfidFrame)> emit_;
  std::uint64_t expected_ = 0, index_ = 0;
  // Ring of input samples for tag replies.
  static constexpr std::size_t ring_size = std::size_t(1) << 20;
  std::vector<std::complex<float>> ring_;
  // Envelope level: the maximum over the last `blocks` blocks of 8 us.
  static constexpr std::size_t blocks = 16;
  std::array<float, blocks> block_max_{};
  std::size_t block_at_ = 0;
  std::uint32_t block_len_ = 0, block_count_ = 0;
  float block_peak_ = 0, level_ = 0;
  // Edge detector with hysteresis around half the level.
  bool high_ = false;
  float previous_ = 0;
  // Envelope sums over the command's high and low segments (noise has no
  // steady high level; a carrier does).
  double high_sum_ = 0, low_sum_ = 0, level_sum_ = 0;
  std::uint64_t high_count_ = 0, low_count_ = 0;
  // Command state.
  enum class State { idle, delimiter, symbols } state_ = State::idle;
  double fall_ = 0, delimiter_start_ = 0;
  std::vector<double> rises_; // rising edges after the delimiter
  std::vector<double> lows_;  // low-pulse widths before each rising edge
  Round round_;
  std::optional<Pending> pending_;
  // An RN16 waits for the reader's next command: an ACK that repeats it
  // confirms it; otherwise it is emitted only if every chip looked clean.
  std::optional<RfidFrame> held_;
  bool held_clean_ = false;
  void release(const std::vector<std::uint8_t>* ack) {
    if (!held_) return;
    auto frame = std::move(*held_);
    held_.reset();
    frame.echoed =
        ack && ack->size() == 18 && std::equal(ack->begin() + 2, ack->end(), frame.bits.begin());
    if (!frame.echoed && !held_clean_) return;
    ++frames;
    emit_(std::move(frame));
  }

  double us(double samples) const { return samples * 1e6 / rate_; }
  double samples(double microseconds) const { return microseconds * rate_ / 1e6; }

  void restart() {
    ring_.assign(ring_size, {});
    block_max_.fill(0);
    block_at_ = 0;
    block_count_ = 0;
    block_peak_ = level_ = 0;
    high_ = false;
    previous_ = 0;
    state_ = State::idle;
    rises_.clear();
    lows_.clear();
    round_ = {};
    pending_.reset();
  }

  void reset_sums() {
    high_sum_ = low_sum_ = level_sum_ = 0;
    high_count_ = low_count_ = 0;
  }

  // A falling edge at `at`: the reader keys its carrier, so a pending
  // tag reply has ended; it may also start a delimiter.
  void falling(double at) {
    if (pending_ && at > pending_->end) settle(at - samples(1));
    fall_ = at;
    if (state_ == State::symbols) return;
    state_ = State::delimiter;
    delimiter_start_ = at;
    rises_.clear();
    lows_.clear();
    reset_sums();
  }
  void rising(double at) {
    if (state_ == State::delimiter) {
      const double d = us(at - fall_);
      if (d < 10.5 || d > 16) {
        state_ = State::idle;
        return;
      }
      state_ = State::symbols;
      rises_.assign(1, at);
      lows_.clear();
      return;
    }
    if (state_ != State::symbols) return;
    // A data pulse may be as long as a delimiter (0.525 Tari is 13.1 us at
    // Tari 25 us); symbol_valid() bounds it by Tari.
    const double low = at - fall_;
    rises_.push_back(at);
    lows_.push_back(low);
    if (symbol_valid()) return;
    // The command may have ended just before: close it with the symbols so
    // far, and take this low pulse as the next command's delimiter.
    rises_.pop_back();
    lows_.pop_back();
    finish_command();
    if (us(low) >= 10.5 && us(low) <= 16) {
      state_ = State::symbols;
      delimiter_start_ = fall_;
      reset_sums();
      rises_.assign(1, at);
      lows_.clear();
    }
  }
  // Checks the latest symbol against the preamble seen so far.
  bool symbol_valid() const {
    const std::size_t k = rises_.size() - 1;
    const double d = rises_[k] - rises_[k - 1];
    const double pw = lows_.back();
    if (k == 1) {
      const double tari = us(d);
      return tari >= 5 && tari <= 28 && us(pw) >= 1 && pw <= 0.7 * d;
    }
    const double tari = rises_[1] - rises_[0];
    if (pw > 0.7 * tari || us(pw) < 1) return false;
    if (k == 2) return d >= 2.3 * tari && d <= 3.2 * tari;
    const double rtcal = rises_[2] - rises_[1];
    if (k == 3 && d > 1.05 * rtcal) return d <= 3.1 * rtcal; // TRcal
    // Data-0 is one Tari, data-1 1.5-2 Tari.
    return (d >= 0.7 * tari && d <= 1.3 * tari) || (d >= 1.3 * tari && d <= 2.3 * tari);
  }
  // The command ends when the carrier stays up longer than any symbol.
  void finish_command() {
    state_ = State::idle;
    if (rises_.size() < 4) return release(nullptr);
    const double tari = rises_[1] - rises_[0], rtcal = rises_[2] - rises_[1];
    std::size_t at = 3;
    double trcal = 0;
    if (rises_[3] - rises_[2] > 1.05 * rtcal) {
      trcal = rises_[3] - rises_[2];
      at = 4;
    }
    std::vector<std::uint8_t> bits;
    for (std::size_t k = at; k < rises_.size(); ++k)
      bits.push_back(rises_[k] - rises_[k - 1] > rtcal / 2 ? 1 : 0);
    ++candidates;
    // A carrier: high segments near the level, the low pulses near zero.
    if (!high_count_ || !low_count_ || level_sum_ <= 0) return release(nullptr);
    const double high = high_sum_ / high_count_, low = low_sum_ / low_count_,
                 level = level_sum_ / (high_count_ + low_count_);
    if (high < 0.75 * level || low > 0.4 * level) return release(nullptr);
    const auto command = rfid_command(bits);
    if (!command || (command->name == "Query") != (trcal > 0)) {
      if (bits.size() >= 22) ++crc_failures;
      return release(nullptr);
    }
    release(command->name == "ACK" ? &bits : nullptr);
    const double end = rises_.back();
    RfidFrame frame;
    frame.bits = bits;
    frame.first = static_cast<std::uint64_t>(std::max(0.0, std::floor(delimiter_start_)));
    frame.end = static_cast<std::uint64_t>(std::ceil(end));
    frame.kind = command->name;
    frame.check = command->check;
    frame.tari_us = static_cast<float>(us(tari));
    frame.rtcal_us = static_cast<float>(us(rtcal));
    frame.trcal_us = trcal > 0 ? static_cast<float>(us(trcal)) : 0.f;
    if (command->name == "Query") {
      const double dr = bits[4] ? 64.0 / 3.0 : 8.0;
      round_.known = true;
      round_.blf = dr / (us(trcal) * 1e-6);
      const unsigned m = rfid_field(bits, 5, 2);
      round_.miller = 1u << m;
      round_.trext = bits[7];
    }
    ++frames;
    emit_(std::move(frame));
    const auto reply = rfid_reply_to(command->name);
    if (reply == RfidReply::none || !round_.known) return;
    if (round_.blf < 20000 || round_.blf > 1000000) return;
    Pending p{reply, end, rtcal, 0, round_, 0};
    if (reply == RfidReply::read) p.words = rfid_field(bits, 10 + rfid_ebv_bits(bits, 10), 8);
    const double chip = rate_ / (2 * round_.blf * 0.75); // slowest tag
    const double t1 = std::max(rtcal, 10 * rate_ / round_.blf);
    p.deadline = end + 1.3 * t1 + samples(3) +
                 (reply_bits(p) + pilot_bits(round_) + 7) * 2 * round_.miller * chip;
    // The reader's next command normally settles the reply much earlier;
    // the deadline only bounds a reply nothing follows.
    p.deadline = std::min(p.deadline, end + ring_size / 2.0 - 1);
    pending_ = p;
  }
  static std::size_t max_read_words() { return 32; }
  std::size_t reply_bits(const Pending& p) const {
    switch (p.reply) {
    case RfidReply::rn16: return 16;
    case RfidReply::handle: return 32;
    case RfidReply::epc: return 16 + 32 + 16 * 31 + 16; // PC, XPC words, EPC, CRC
    case RfidReply::read:
      return 1 + 16 * (p.words ? std::min(p.words, max_read_words()) : max_read_words()) + 32;
    default: return 0;
    }
  }
  static std::size_t pilot_bits(const Round& r) {
    return r.trext ? (r.miller == 1 ? 12 : 16) : (r.miller == 1 ? 0 : 4);
  }

  // ---- Tag replies ----
  // Chip levels (+/-1) of the preamble template. FM0: the pilot (12 data-0
  // when TRext) and 1 0 1 0 v 1, v a symbol without the boundary inversion.
  // Miller: 0 1 0 1 1 1 on the subcarrier (the pilot tone before it is left
  // out of the template). Polarity is irrelevant: the search uses |corr|.
  static std::vector<float> preamble(const Round& r) {
    std::vector<float> chips;
    if (r.miller == 1) {
      float level = 1;
      const auto bit = [&](int value) {
        level = -level;
        chips.push_back(level);
        if (!value) level = -level;
        chips.push_back(level);
      };
      if (r.trext)
        for (int i = 0; i < 12; ++i) bit(0);
      bit(1);
      bit(0);
      bit(1);
      bit(0);
      chips.push_back(level); // v: no inversion at the boundary or inside
      chips.push_back(level);
      bit(1);
      return chips;
    }
    float level = 1;
    int previous = 0;
    for (int value : {0, 1, 0, 1, 1, 1}) {
      if (!value && !previous) level = -level;
      for (unsigned c = 0; c < 2 * r.miller; ++c) {
        if (value && c == r.miller) level = -level;
        chips.push_back(level * (c % 2 ? -1.f : 1.f));
      }
      previous = value;
    }
    return chips;
  }
  // Integral of z over [a, b) with z piecewise constant per sample.
  struct Signal {
    std::vector<double> sum; // prefix sums, size n + 1
    std::vector<double> z;
    double at(double x) const {
      if (x <= 0) return 0;
      const auto n = z.size();
      if (x >= static_cast<double>(n)) return sum[n];
      const auto k = static_cast<std::size_t>(x);
      return sum[k] + (x - static_cast<double>(k)) * z[k];
    }
    double integral(double a, double b) const { return at(b) - at(a); }
  };
  // Normalized correlation of the template at start t with chip period P.
  static double correlate(const Signal& s, const std::vector<float>& tmpl, double t, double P) {
    double c = 0, e = 0;
    double left = s.at(t);
    for (std::size_t j = 0; j < tmpl.size(); ++j) {
      const double right = s.at(t + (j + 1) * P);
      const double u = right - left;
      left = right;
      c += tmpl[j] * u;
      e += u * u;
    }
    return e > 0 ? c / std::sqrt(e * tmpl.size()) : 0;
  }

  // Maximum-likelihood bits from chip integrals (template polarity), with
  // FM0 or Miller as the trellis it is. FM0's state is the level at the end
  // of a bit: a bit starts inverted, and a data-0 inverts again inside.
  // Miller's state is that level and the previous bit: the baseband inverts
  // between two data-0 and inside a data-1, and rides on a subcarrier whose
  // chips alternate in sign. The preamble ends with a 1 in both.
  static std::vector<std::uint8_t> viterbi(const std::vector<double>& chips, unsigned miller,
                                           float last_chip, double* score = nullptr) {
    const std::size_t per_bit = 2 * miller, n = chips.size() / per_bit;
    const bool fm0 = miller == 1;
    // State index: (level < 0) + 2 * previous bit (Miller).
    const std::size_t states = fm0 ? 2 : 4;
    const auto level_of = [](std::size_t state) { return state & 1 ? -1.0 : 1.0; };
    std::array<double, 4> metric;
    metric.fill(-1e300);
    // FM0's state is the last chip's level; Miller's last chip has subcarrier
    // sign -1, so the baseband level is its negation.
    const double start = fm0 ? last_chip : -last_chip;
    metric[(start < 0 ? 1 : 0) + (fm0 ? 0 : 2)] = 0;
    std::vector<std::array<std::uint8_t, 4>> from(n), bit_of(n);
    for (std::size_t k = 0; k < n; ++k) {
      double h1 = 0, h2 = 0;
      for (std::size_t j = 0; j < per_bit; ++j) {
        const double v = chips[k * per_bit + j] * (fm0 || j % 2 == 0 ? 1.0 : -1.0);
        (j < per_bit / 2 ? h1 : h2) += v;
      }
      std::array<double, 4> next;
      next.fill(-1e300);
      for (std::size_t state = 0; state < states; ++state) {
        if (metric[state] <= -1e299) continue;
        const double level = level_of(state);
        const bool previous_one = state >= 2;
        for (int b = 0; b < 2; ++b) {
          double e1, e2;
          if (fm0) {
            e1 = -level;
            e2 = b ? -level : level;
          } else if (b) {
            e1 = level;
            e2 = -level;
          } else {
            e1 = e2 = previous_one ? level : -level;
          }
          const std::size_t to = (e2 < 0 ? 1 : 0) + (fm0 ? 0 : 2 * static_cast<std::size_t>(b));
          const double m = metric[state] + e1 * h1 + e2 * h2;
          if (m > next[to]) {
            next[to] = m;
            from[k][to] = static_cast<std::uint8_t>(state);
            bit_of[k][to] = static_cast<std::uint8_t>(b);
          }
        }
      }
      metric = next;
    }
    std::vector<std::uint8_t> bits(n);
    if (score) *score = 0;
    if (!n) return bits;
    std::size_t state = static_cast<std::size_t>(
        std::max_element(metric.begin(), metric.begin() + static_cast<std::ptrdiff_t>(states)) -
        metric.begin());
    if (score) *score = metric[state];
    for (std::size_t k = n; k-- > 0;) {
      bits[k] = bit_of[k][state];
      state = from[k][state];
    }
    return bits;
  }

  // The reply's length in bits if `bits` hold a complete one, else 0.
  std::size_t reply_length(const Pending& p, const std::vector<std::uint8_t>& bits,
                           std::size_t good, double correlation, std::size_t active) const {
    const std::size_t per_bit = 2 * p.round.miller;
    std::size_t length = 0;
    switch (p.reply) {
    case RfidReply::rn16:
      // No CRC: a candidate, held for the reader's ACK (see release()).
      (void)good;
      (void)per_bit;
      if (bits.size() >= 16 && correlation >= 0.5) length = 16;
      break;
    case RfidReply::handle:
      if (bits.size() >= 32 && rfid_crc16_ok(bits.data(), 32)) length = 32;
      break;
    case RfidReply::epc:
      if (bits.size() >= 32) {
        const std::size_t words = rfid_field(bits, 0, 5);
        const bool xi = bits[6];
        for (std::size_t extra : {0, 16, 32}) {
          if (extra && !xi) break;
          const std::size_t n = 16 + extra + 16 * words + 16;
          if (bits.size() >= n && rfid_crc16_ok(bits.data(), n)) {
            length = n;
            break;
          }
        }
      }
      break;
    case RfidReply::read:
      if (!bits.empty() && bits[0]) {
        if (bits.size() >= 41 && rfid_crc16_ok(bits.data(), 41)) length = 41; // error code
      } else {
        // WordCount 0 reads to the end of the bank: only lengths where the
        // backscatter stops (within a bit) are tried against the CRC.
        const std::size_t lo = p.words ? p.words : 1, hi = p.words ? p.words : max_read_words();
        for (std::size_t w = lo; w <= hi; ++w) {
          const std::size_t n = 1 + 16 * w + 32;
          if (!p.words && (n + 2 < active || n > active)) continue;
          if (bits.size() >= n && rfid_crc16_ok(bits.data(), n)) {
            length = n;
            break;
          }
        }
      }
      break;
    default: break;
    }
    return length;
  }

  // Decodes the reply a command asked for from samples up to `until`.
  void settle(double until) {
    const Pending p = *pending_;
    pending_.reset();
    const double blf = p.round.blf, chip = rate_ / (2 * blf);
    const double t1 = std::max(p.rtcal, 10 * rate_ / blf);
    const double from = p.end + std::max(0.0, 0.7 * t1 - samples(3));
    const double last = std::min(until, p.deadline);
    if (last - from < 8 * chip) return;
    const auto first = static_cast<std::uint64_t>(std::floor(from));
    const auto count = static_cast<std::size_t>(std::floor(last)) - first;
    if (count < 16 || count > ring_size / 2 || first + count > expected_) return;
    ++candidates;
    // Remove the reader's frequency offset: the carrier dominates, so the
    // phase advance of a lag product over the window gives it.
    std::vector<std::complex<float>> x(count);
    for (std::size_t i = 0; i < count; ++i) x[i] = ring_[(first + i) % ring_size];
    const std::size_t lag = std::max<std::size_t>(1, rate_ / 100000); // 10 us
    std::complex<double> lagged = 0;
    for (std::size_t i = lag; i < count; ++i)
      lagged += std::complex<double>(x[i]) * std::conj(std::complex<double>(x[i - lag]));
    const double omega = std::arg(lagged) / static_cast<double>(lag);
    std::complex<double> mean = 0;
    std::vector<std::complex<double>> y(count);
    for (std::size_t i = 0; i < count; ++i) {
      y[i] = std::complex<double>(x[i]) * std::polar(1.0, -omega * static_cast<double>(i));
      mean += y[i];
    }
    mean /= static_cast<double>(count);
    // The tag's modulation lies along one direction in the IQ plane.
    std::complex<double> square = 0;
    for (auto& v : y) {
      v -= mean;
      square += v * v;
    }
    const auto axis = std::polar(1.0, -std::arg(square) / 2);
    Signal s;
    s.z.resize(count);
    s.sum.assign(count + 1, 0);
    for (std::size_t i = 0; i < count; ++i) {
      s.z[i] = std::real(y[i] * axis);
      s.sum[i + 1] = s.sum[i] + s.z[i];
    }
    const auto tmpl = preamble(p.round);
    const double pilot_chips =
        p.round.miller == 1 ? 0 : static_cast<double>(pilot_bits(p.round) * 2 * p.round.miller);
    // Preamble search: start (after the pilot for Miller) within T1's
    // tolerance, BLF within +/-25%; coarse, then fine.
    // Relative to `from`, the earliest allowed reply start.
    const double latest = p.end + 1.3 * t1 + samples(3) - from;
    double best = 0, best_t = 0, best_P = chip;
    for (int k = 0; k <= 33; ++k) { // BLF scale 0.75-1.245 in steps of 0.015
      const double P = chip / (0.75 + 0.015 * k);
      const double step = std::max(1.0, P / 4);
      for (std::size_t n = 0;; ++n) {
        const double t = pilot_chips * P + static_cast<double>(n) * step;
        if (t > latest + pilot_chips * P || t + tmpl.size() * P >= count) break;
        const double c = std::abs(correlate(s, tmpl, t, P));
        if (c > best) {
          best = c;
          best_t = t;
          best_P = P;
        }
      }
    }
    {
      const double P0 = best_P, t0 = best_t;
      const double fine = std::max(0.25, P0 / 16);
      for (int k = -6; k <= 6; ++k) { // chip period within +/-1.5%
        const double P = P0 * (1 + 0.0025 * k);
        for (std::size_t n = 0;; ++n) {
          const double dt = -P0 / 4 + static_cast<double>(n) * fine;
          if (dt > P0 / 4 + 1e-9) break;
          const double t = t0 + dt;
          if (t < 0 || t + tmpl.size() * P >= count) continue;
          const double c = std::abs(correlate(s, tmpl, t, P));
          if (c > best) {
            best = c;
            best_t = t;
            best_P = P;
          }
        }
      }
    }
    if (best < 0.5) return;
    double P = best_P, t = best_t;
    // The modulation's direction from the preamble itself (coherent, unlike
    // the window's principal axis, which noise and the carrier's own
    // variation disturb), oriented so the template correlates positively.
    {
      std::complex<double> c = 0;
      for (std::size_t j = 0; j < tmpl.size(); ++j) {
        const double a = t + j * P, b = a + P;
        std::complex<double> chip_sum = 0;
        for (auto i = static_cast<std::size_t>(std::max(0.0, std::floor(a)));
             i < count && static_cast<double>(i) < b; ++i) {
          const double lo = std::max(a, static_cast<double>(i)),
                       hi = std::min(b, static_cast<double>(i) + 1);
          chip_sum += y[i] * (hi - lo);
        }
        c += static_cast<double>(tmpl[j]) * chip_sum;
      }
      const auto refined = std::polar(1.0, -std::arg(c));
      for (std::size_t i = 0; i < count; ++i) {
        s.z[i] = std::real(y[i] * refined);
        s.sum[i + 1] = s.sum[i] + s.z[i];
      }
    }
    double c = 0;
    for (std::size_t j = 0; j < tmpl.size(); ++j)
      c += tmpl[j] * s.integral(t + j * P, t + (j + 1) * P);
    const double polarity = c < 0 ? -1 : 1, amplitude = std::abs(c) / (tmpl.size() * P);
    const double data_start = t + tmpl.size() * P;
    const std::size_t per_bit = 2 * p.round.miller;
    const std::size_t max_bits = reply_bits(p) + 1; // and the dummy 1
    std::vector<double> chips, chip_end;
    std::vector<std::uint8_t> bits, chip_good;
    std::size_t good = 0, length = 0;
    // Data chips with Gardner timing recovery on chip boundaries. A short
    // preamble (12 chips for FM0) can leave the chip period several percent
    // off, and the loop may slip a chip before it pulls in. So the loop
    // starts from chip periods within +/-8% of the preamble's estimate, and
    // the start whose Viterbi path fits the chips best is kept: chosen by
    // likelihood, so the CRC is still checked only once.
    double best_score = -1;
    std::vector<double> kept_chips, kept_end;
    std::vector<std::uint8_t> kept_good;
    for (int step = -8; step <= 8; ++step) {
      t = data_start;
      P = best_P * (1 + 0.01 * step);
      chips.clear();
      chip_end.clear();
      chip_good.clear();
      good = 0;
      double previous = polarity * tmpl.back() * amplitude * best_P;
      for (std::size_t i = 0; i < max_bits * per_bit; ++i) {
        if (t + P >= static_cast<double>(count)) break;
        const double u = polarity * s.integral(t, t + P);
        const double mid = polarity * s.integral(t - P / 2, t + P / 2);
        const double e = mid * (previous - u) / (4 * amplitude * amplitude * P);
        chips.push_back(u);
        chip_end.push_back(t + P);
        const double ratio = std::abs(u) / (amplitude * P);
        chip_good.push_back(ratio > 0.5 && ratio < 1.6);
        good += chip_good.back();
        previous = u;
        // A short preamble leaves the chip period a few percent off: pull in
        // fast over the first 32 chips, then follow with less noise.
        const double delta = std::clamp(e, -0.25 * P, 0.25 * P);
        const bool early = i < 32;
        t += P + (early ? 0.4 : 0.2) * delta;
        P += (early ? 0.06 : 0.01) * delta;
      }
      double score = 0;
      viterbi(chips, p.round.miller, tmpl.back(), &score);
      if (score > best_score) {
        best_score = score;
        kept_chips = chips;
        kept_end = chip_end;
        kept_good = chip_good;
      }
    }
    {
      chips = std::move(kept_chips);
      chip_end = std::move(kept_end);
      chip_good = std::move(kept_good);
      good = static_cast<std::size_t>(std::count(chip_good.begin(), chip_good.end(), 1));
      bits = viterbi(chips, p.round.miller, tmpl.back());
      // Bits with backscatter: up to the last bit whose chips mostly look
      // like the preamble's (the dummy 1 included).
      std::size_t active = 0;
      for (std::size_t k = 0; (k + 1) * per_bit <= chip_good.size(); ++k) {
        std::size_t n = 0;
        for (std::size_t j = 0; j < per_bit; ++j) n += chip_good[k * per_bit + j];
        if (2 * n >= per_bit) active = k + 1;
      }
      length = reply_length(p, bits, good, best, active);
    }
    if (!length) {
      if (p.reply != RfidReply::rn16) ++crc_failures;
      return;
    }
    const auto bits_all = bits;
    bits.resize(length);
    RfidFrame frame;
    frame.bits = std::move(bits);
    frame.tag = true;
    frame.kind = p.reply == RfidReply::read && frame.bits[0] ? "Error" : rfid_reply_name(p.reply);
    frame.check = rfid_reply_check(p.reply);
    const double start = best_t - pilot_chips * best_P;
    frame.first = first + static_cast<std::uint64_t>(std::max(0.0, std::floor(start)));
    // The end of the dummy 1 (or of the last decoded chip), and the mean
    // link frequency over the tracked chips.
    const std::size_t last_chip = std::min(chip_end.size(), (length + 1) * per_bit) - 1;
    frame.end = first + static_cast<std::uint64_t>(std::ceil(chip_end[last_chip]));
    frame.blf_hz =
        static_cast<float>(rate_ * (last_chip + 1) / (2 * (chip_end[last_chip] - data_start)));
    frame.miller = p.round.miller;
    frame.trext = p.round.trext;
    if (p.reply == RfidReply::rn16) {
      // Clean: the dummy 1 follows, nine in ten chips look like the
      // preamble's, and the preamble correlates well.
      const std::size_t needed = 17 * per_bit;
      held_clean_ = bits_all.size() >= 17 && bits_all[16] && 10 * good >= 9 * needed && best >= 0.7;
      held_ = std::move(frame);
      return;
    }
    ++frames;
    emit_(std::move(frame));
  }

public:
  std::uint64_t frames = 0, candidates = 0, crc_failures = 0;

  RfidDecoder(std::uint32_t rate, std::function<void(RfidFrame)> emit)
      : rate_(rate), emit_(std::move(emit)) {
    if (rate != 4000000 && rate != 5000000)
      throw std::runtime_error("UHF RFID decoding runs at 4 or 5 MS/s after channel filtering");
    block_len_ = rate / 125000; // 8 us
    restart();
  }
  void reset() {
    release(nullptr);
    index_ = expected_;
    restart();
  }
  template <class Read>
  void consume_samples(Read sample_at, std::size_t count, std::uint64_t first) {
    if (first != expected_) {
      if (pending_) settle(static_cast<double>(expected_));
      release(nullptr);
      index_ = first;
      restart();
    }
    expected_ = first + count;
    for (std::size_t i = 0; i < count; ++i) {
      const std::uint64_t n = first + i;
      const std::complex<float> x = sample_at(i);
      ring_[n % ring_size] = x;
      const float m = std::abs(x);
      block_peak_ = std::max(block_peak_, m);
      if (++block_count_ == block_len_) {
        block_max_[block_at_] = block_peak_;
        block_at_ = (block_at_ + 1) % blocks;
        block_peak_ = 0;
        block_count_ = 0;
        level_ = *std::max_element(block_max_.begin(), block_max_.end());
      }
      const float level = std::max(level_, block_peak_);
      if (state_ == State::symbols || state_ == State::delimiter) {
        level_sum_ += level;
        (high_ ? high_sum_ : low_sum_) += m;
        ++(high_ ? high_count_ : low_count_);
      }
      const double nd = static_cast<double>(n);
      if (level > 0) {
        if (high_ && m < 0.45f * level) {
          // Crossing of half the level, interpolated.
          const float half = 0.5f * level;
          const double frac =
              previous_ > m ? std::clamp((previous_ - half) / (previous_ - m), 0.f, 1.f) : 1.0;
          const double at = nd - 1 + frac;
          high_ = false;
          falling(at);
        } else if (!high_ && m > 0.55f * level) {
          const float half = 0.5f * level;
          const double frac =
              m > previous_ ? std::clamp((half - previous_) / (m - previous_), 0.f, 1.f) : 1.0;
          const double at = nd - 1 + frac;
          high_ = true;
          rising(at);
        }
      }
      previous_ = m;
      // A command ends when the carrier stays up past any symbol; a
      // delimiter that stays low too long was the carrier going off.
      // After RTcal the next symbol may be TRcal, up to 3 RTcal.
      if (state_ == State::symbols && high_ && rises_.size() >= 3 &&
          nd - rises_.back() > (rises_.size() == 3 ? 3.2 : 1.1) * (rises_[2] - rises_[1]))
        finish_command();
      else if (state_ == State::delimiter && !high_ && us(nd - fall_) > 16)
        state_ = State::idle;
      else if (state_ == State::symbols && !high_ && us(nd - fall_) > 16)
        state_ = State::idle;
      if (pending_ && nd >= pending_->deadline) settle(nd);
    }
  }
  void finish() {
    if (state_ == State::symbols && high_ && rises_.size() >= 3) finish_command();
    if (pending_) settle(static_cast<double>(expected_));
    release(nullptr);
  }
};

} // namespace airwolf
