// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <vector>
namespace airwolf {
// One NB-IoT anchor-carrier broadcast: a MIB-NB (BCCH-BCH-Message-NB, 34 bits
// in 5 bytes) whose NPBCH CRC passed and whose frame number a second NPBCH
// block confirmed, or a SIB1-NB (BCCH-DL-SCH-Message-NB) whose NPDSCH CRC
// passed in the subframes that schedule allows.
struct NbiotBlock {
  bool sib1 = false;
  std::vector<std::uint8_t> bytes;
  // mode: 0 in-band same PCI, 1 in-band different PCI, 2 guard band, 3 standalone.
  unsigned n_id_ncell = 0, ports = 0, mode = 0, sfn = 0, subframe = 0, combined = 0;
  // Carrier offset from the nominal carrier; NRS SNR, RSRP (dB re full scale,
  // gain dependent) and RSRQ; NaN when not measured.
  float cfo_hz = 0, snr_db = NAN, rsrp_db = NAN, rsrq_db = NAN;
  // Input samples from the first contributing subframe to the decoding one,
  // with the filter support.
  std::uint64_t first_sample = 0, end_sample = 0;
};
class NbiotReceiver {
public:
  // frames: emitted blocks. syncs: NPSS timing acquisitions. cells: cell and
  // frame alignments two NSSS agreed on. candidates: NPBCH CRC passes.
  // unconfirmed: NPBCH CRC passes whose frame number did not follow.
  // sib1_failures: SIB1-NB grants whose repetitions all failed the CRC.
  // lost: tracked cells lost. dropped_samples: live input the decoder could
  // not keep up with (the search restarts).
  std::atomic<std::uint64_t> frames{0}, syncs{0}, cells{0}, candidates{0}, unconfirmed{0},
      sib1_failures{0}, lost{0}, dropped_samples{0};
  // rate: 8, 10, 16 or 20 MS/s. carrier_offset_hz: carrier minus tuning,
  // within +-500 kHz.
  NbiotReceiver(std::uint32_t rate, std::int32_t carrier_offset_hz,
                std::function<void(NbiotBlock)> emit, bool offline = false,
                bool precise_input = false);
  ~NbiotReceiver();
  void consume(const std::int8_t* iq, std::size_t bytes, std::uint64_t first);
  // Interleaved I/Q floats on the int8 code scale, +-128 (count: floats).
  void consume_float(const float* iq, std::size_t count, std::uint64_t first);
  void finish();
  static constexpr std::int32_t max_offset_hz = 500000;

private:
  template <class Sample> struct State;
  std::unique_ptr<State<std::int8_t>> state_;
  std::unique_ptr<State<float>> precise_;
};
} // namespace airwolf
