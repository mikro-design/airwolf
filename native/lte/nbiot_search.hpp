// SPDX-License-Identifier: BSD-3-Clause
#pragma once
// NB-IoT carrier search across a whole tuning: find which frequencies carry
// an NPSS, then receive each of the strongest few as an anchor carrier.
#include "nbiot_receiver.hpp"
#include <atomic>
#include <complex>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <vector>
namespace airwolf {

struct NbiotScanHit {
  // Carrier minus tuning, on the scan's 5 kHz grid.
  std::int32_t offset_hz = 0;
  // Peak over median of the frame-folded NPSS metric: about 1 to 2.5 without
  // an NPSS, rising with the carrier's SNR.
  float ratio = 0;
};

// The NPSS scan (TS 36.211 10.2.7.1.1): for every frequency on a 5 kHz grid
// within +-span_hz of the tuning, correlate the 11 NPSS symbols noncoherently
// against `frames` 10 ms frames of input and fold the result over the frame.
// Input: complex samples at `rate`; at least frames * rate / 100 of them.
// Returns hits at or above `threshold`, strongest first, at least 180 kHz
// apart (one NB-IoT carrier wide: a strong NPSS also correlates weakly
// about 100 kHz away).
std::vector<NbiotScanHit> nbiot_scan(const std::complex<float>* x, std::size_t count,
                                     std::uint32_t rate, double span_hz, unsigned frames,
                                     float threshold);

// Live or offline search: collects kScanFrames of contiguous input, scans it,
// then receives up to kMaxCarriers found carriers, each shifted to 0 Hz
// before its own NbiotReceiver. Rows carry their carrier's offset from the
// tuning. A gap in the input before the scan restarts the collection.
class NbiotSearch {
public:
  static constexpr unsigned kScanFrames = 40, kMaxCarriers = 3;
  static constexpr float kThreshold = 4.0f;
  // scans: scans finished. hits: carriers the scan found (all scans).
  std::atomic<std::uint64_t> scans{0}, hits{0};
  NbiotSearch(std::uint32_t rate, std::function<void(NbiotBlock, std::int32_t)> emit,
              bool offline = false);
  ~NbiotSearch();
  void consume(const std::int8_t* iq, std::size_t bytes, std::uint64_t first);
  // Interleaved I/Q floats on the int8 code scale (count: floats).
  void consume_float(const float* iq, std::size_t count, std::uint64_t first);
  void finish();
  // The receivers' counters, summed.
  std::uint64_t frames() const, syncs() const, cells() const, candidates() const,
      unconfirmed() const, sib1_failures() const, lost() const, dropped_samples() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace airwolf
