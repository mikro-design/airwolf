// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include "channel.hpp"
#include "packets.hpp"
#include "../lte/nbiot_receiver.hpp"
#include <cmath>
#include <iomanip>
#include <ostream>
namespace airwolf {
inline Packet nbiot_packet(const NbiotBlock& block, std::uint32_t rate) {
  Packet packet{"nbiot", block.bytes, block.first_sample, block.end_sample, 0, "", 0};
  packet.nbiot_sib1 = block.sib1;
  packet.nbiot_cell = block.n_id_ncell;
  packet.nbiot_ports = block.ports;
  packet.nbiot_mode = block.mode;
  packet.nbiot_sfn = block.sfn;
  packet.nbiot_subframe = block.subframe;
  packet.nbiot_combined = block.combined;
  packet.nbiot_cfo_hz = block.cfo_hz;
  packet.nbiot_snr_db = block.snr_db;
  packet.nbiot_rsrp_db = block.rsrp_db;
  packet.nbiot_rsrq_db = block.rsrq_db;
  packet.time_uncertainty_us =
      static_cast<std::int64_t>((block.end_sample - block.first_sample) * 1000000 / rate);
  return packet;
}
// A row from the carrier search: frequencyHz stays the tuning.
inline Packet nbiot_search_packet(const NbiotBlock& block, std::uint32_t rate,
                                  std::int32_t carrier_offset_hz) {
  auto packet = nbiot_packet(block, rate);
  packet.nbiot_searched = true;
  packet.nbiot_carrier_offset_hz = carrier_offset_hz;
  return packet;
}
inline const char* nbiot_mode_name(unsigned mode) {
  static const char* const names[] = {"inband-same-pci", "inband-different-pci", "guardband",
                                      "standalone"};
  return mode < 4 ? names[mode] : "unknown";
}
inline void write_nbiot_metadata(std::ostream& out, const Packet& packet) {
  out << ",\"nbiotChannel\":\"" << (packet.nbiot_sib1 ? "bcch-dl-sch" : "bcch-bch")
      << "\",\"nbiotCell\":" << packet.nbiot_cell << ",\"nbiotSfn\":" << packet.nbiot_sfn
      << ",\"nbiotSubframe\":" << packet.nbiot_subframe << ",\"nbiotPorts\":" << packet.nbiot_ports
      << ",\"nbiotMode\":\"" << nbiot_mode_name(packet.nbiot_mode)
      << "\",\"nbiotCombinedSubframes\":" << packet.nbiot_combined
      << ",\"timeUncertaintyUs\":" << packet.time_uncertainty_us;
  if (packet.nbiot_searched) out << ",\"nbiotCarrierOffsetHz\":" << packet.nbiot_carrier_offset_hz;
  // NRS measurements, 0.1 dB; RSRP is relative to full-scale input.
  const auto measure = [&](const char* key, float value, float low, float high) {
    if (!std::isfinite(value) || value < low || value > high) return;
    const auto precision = out.precision();
    out << ",\"" << key << "\":" << std::fixed << std::setprecision(1) << value
        << std::defaultfloat;
    out.precision(precision);
  };
  measure("nbiotCfoHz", packet.nbiot_cfo_hz, -100000, 100000);
  measure("nbiotSnrDb", packet.nbiot_snr_db, -50, 100);
  measure("nbiotRsrpDb", packet.nbiot_rsrp_db, -200, 50);
  measure("nbiotRsrqDb", packet.nbiot_rsrq_db, -50, 10);
}
} // namespace airwolf
