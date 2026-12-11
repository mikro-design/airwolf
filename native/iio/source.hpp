// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include "sample_format.hpp"
#include <cstddef>
#include <cstdint>
#include <functional>
#include <limits>
#include <memory>
#include <string>
#include <vector>
namespace airwolf::iio {
struct DeviceInfo {
  std::string uri, description, serial, frequency_range, rate_range, gain_range, bandwidth_range;
  unsigned receive_channels = 0;
  SampleFormat format;
};
struct Config {
  std::string uri;
  unsigned channel = 0;
  std::uint64_t frequency = 2402000000ULL;
  std::uint32_t sample_rate = 4000000, bandwidth = 3000000;
  double gain_db = 30;
  std::string gain_mode = "manual";
  // Burst sources (an analyzer capturing to memory): the level at 0 dBFS,
  // and samples per capture (0 = the source's default).
  double reference_level_dbm = -20;
  std::uint64_t capture_samples = 0;
  // Burst sources: start each capture when the IF power crosses this level
  // (dBm); NaN captures at once (free run).
  double trigger_level_dbm = std::numeric_limits<double>::quiet_NaN();
  // Streaming sources: samples per transfer block, 0 = the source's choice
  // for the sample rate. The sweep asks for short blocks to retune quickly.
  std::size_t block_samples = 0;
  // Streaming sources: check the device's receive-overflow flag per block
  // (the sweep reads one block per tuning and skips it).
  bool overflow_check = true;
};
// The AD9361 RX synthesizer is fractional-N: with a 40 MHz reference its LO
// steps by about 4.8 Hz at the VCO (1.2 Hz at 2.4 GHz, 2.4 Hz below 3 GHz
// at most), and the driver reads back what it synthesized, truncated to whole
// Hz. Samples keep the requested label: that error is a part per billion,
// far below the reference oscillator's ppm tolerance. A larger difference
// (a rejected or clamped setting) and any rate difference are refused.
constexpr std::uint64_t lo_readback_tolerance_hz = 10;
inline bool same_tuning(const Config& request, const Config& actual) {
  const auto difference = actual.frequency > request.frequency
                              ? actual.frequency - request.frequency
                              : request.frequency - actual.frequency;
  return actual.sample_rate == request.sample_rate && difference <= lo_readback_tolerance_hz;
}
struct Block {
  // Canonical signed I,Q values: all ADC bits retained, no 8-bit quantization.
  std::vector<std::int16_t> iq;
  unsigned valid_bits = 12;
  std::uint64_t first_sample = 0;
  // Burst sources: samples on the timeline just before this block that were
  // never captured (the time between captures). For a stream, the samples
  // the device lost to a receive overflow just before this block, estimated
  // from the host clock (at least 1): first_sample skips them, so consumers
  // restart at the gap instead of splicing.
  std::uint64_t gap_before = 0;
  // The source checked the device's receive-overflow flag for this block.
  bool continuity_checked = false;
};
// One swept spectrum from an analyzer: trace points evenly spaced from the
// first point's frequency to the last's, in dB relative to the reference
// level (dBFS on Airwolf's scale), from a positive-peak and an RMS detector.
struct AnalyzerTrace {
  double first_hz = 0, last_hz = 0, rbw_hz = 0;
  std::vector<float> peak, rms;
};
class Source {
  struct State;
  std::unique_ptr<State> state_;

public:
  explicit Source(const std::string& uri);
  ~Source();
  Source(const Source&) = delete;
  Source& operator=(const Source&) = delete;
  static std::vector<std::pair<std::string, std::string>> discover();
  // "Pluto" or "FSW": names the receiver in errors and bounds its settings.
  static const char* name();
  static std::uint64_t max_sample_rate();
  DeviceInfo info() const;
  Config configure(const Config& request);
  void start();
  // Ends the stream; configure() or tune() may follow, then start() again.
  void stop() noexcept;
  // Moves only the RX LO of an idle, configured receiver: no rate, filter or
  // gain change (their recalibration takes far longer than an LO retune).
  // Refuses a readback beyond lo_readback_tolerance_hz.
  Config tune(std::uint64_t frequency);
  // Fills block with the next samples, reusing its storage: the receive
  // loops hand consumed blocks back, so a stream allocates nothing per block.
  void read(Block& block);
  void cancel() noexcept;
  // Swept spectrum analysis in the instrument itself (FSW); false for a
  // receiver that streams IQ only (Pluto).
  static bool analyzer();
  // `points` trace points from first_hz to last_hz at resolution bandwidth
  // rbw_hz, 0 dB at reference_dbm. Waits for the sweep to finish; cancel()
  // aborts it.
  AnalyzerTrace analyzer_sweep(double first_hz, double last_hz, std::size_t points, double rbw_hz,
                               double reference_dbm);
};
} // namespace airwolf::iio
