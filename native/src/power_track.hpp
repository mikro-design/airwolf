#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace airwolf {
// Received power over the last moments of input, in short windows, so that a
// decoded frame can be given its own level: the mean power over the samples
// between its first and end sample. Decoders deliver a frame within the input
// block that completes it, long before the ring wraps.
//
// The level is over the whole sampled band (no channel filter): a stronger
// transmitter on an adjacent channel at the same moment adds to it. 0 dBFS is
// a full-scale constant-envelope signal (|IQ| = full_scale: 127 on HackRF
// 8-bit samples, 128 on the Pluto's samples as the decoders get them).
class PowerTrack {
public:
  static constexpr std::size_t window = 64;
  explicit PowerTrack(std::uint64_t rate, double full_scale = 127.0, double seconds = 1.0)
      : sums_(std::max<std::size_t>(16, static_cast<std::size_t>(rate * seconds / window))),
        full_scale_power_(full_scale * full_scale),
        clip_level_(static_cast<float>(full_scale) - 0.5f) {}
  // Samples with I or Q at full scale since the start: the ADC (or the
  // conversion to 8 bits) clipped them, so the front-end gain is too high.
  std::uint64_t clipped() const { return clipped_; }
  // Interleaved IQ (8-bit integers or floats), `bytes` values from sample `first`.
  template <class Sample> void append(const Sample* iq, std::size_t bytes, std::uint64_t first) {
    const std::size_t samples = bytes / 2;
    if (first != next_ || !started_) {
      // A gap (or the start): what came before is not adjacent to this.
      // Windows count from here.
      base_ = start_ = first;
      filled_ = 0;
      partial_ = 0;
      partial_count_ = 0;
      started_ = true;
    }
    for (std::size_t i = 0; i < samples; ++i) {
      const float a = static_cast<float>(iq[2 * i]), b = static_cast<float>(iq[2 * i + 1]);
      partial_ += a * a + b * b;
      if (std::abs(a) >= clip_level_ || std::abs(b) >= clip_level_) ++clipped_;
      if (++partial_count_ == window) {
        sums_[slot(start_ + filled_ * window)] = partial_;
        ++filled_;
        if (filled_ > sums_.size()) {
          start_ += window;
          --filled_;
        }
        partial_ = 0;
        partial_count_ = 0;
      }
    }
    next_ = first + samples;
  }
  // Mean power over [first, end) in dBFS, or NaN when the span is not held.
  double level(std::uint64_t first, std::uint64_t end) const {
    if (end <= first || !filled_) return NAN;
    const std::uint64_t held_end = start_ + filled_ * window;
    if (first < start_) return NAN;
    // The windows wholly inside the frame, so that its edges do not average
    // in what came before and after; a frame shorter than that takes the
    // windows it touches.
    const std::uint64_t down = first - (first - base_) % window;
    std::uint64_t a = down == first ? first : down + window;
    std::uint64_t b = std::min(held_end, end - (end - base_) % window);
    if (b <= a) {
      a = down;
      b = std::min(held_end, end);
    }
    if (b <= a) return NAN;
    double total = 0;
    std::size_t windows = 0;
    for (std::uint64_t at = a; at < b; at += window, ++windows) total += sums_[slot(at)];
    if (!windows) return NAN;
    const double mean = total / (static_cast<double>(windows) * window * full_scale_power_);
    return 10 * std::log10(mean + 1e-12);
  }

private:
  std::size_t slot(std::uint64_t at) const {
    return static_cast<std::size_t>(((at - base_) / window) % sums_.size());
  }
  std::vector<float> sums_;
  double full_scale_power_;
  float clip_level_;
  std::uint64_t clipped_ = 0;
  std::uint64_t base_ = 0, start_ = 0, next_ = 0;
  bool started_ = false;
  std::size_t filled_ = 0;
  float partial_ = 0;
  unsigned partial_count_ = 0;
};
} // namespace airwolf
