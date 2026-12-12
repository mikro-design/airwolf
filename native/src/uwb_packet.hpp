// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include "packets.hpp"
#include "uwb_hrp.hpp"
#include <iomanip>
#include <ostream>
namespace airwolf {
inline Packet uwb_packet(uwb::Frame frame, int channel) {
  Packet packet{"uwb", std::move(frame.psdu), frame.first, frame.end, channel, "", 0};
  packet.uwb = std::move(frame);
  return packet;
}
// first: the sample number of the samples' start, for RMARKER on the capture timeline.
inline void write_uwb_metadata(std::ostream& out, const Packet& packet, std::uint64_t first = 0) {
  const auto& f = packet.uwb;
  const auto precision = out.precision();
  out << ",\"uwb\":{\"code\":" << f.code << ",\"prfMhz\":" << std::setprecision(1) << f.prf_mhz
      << ",\"rateKbps\":" << f.rate_kbps << ",\"phrRateKbps\":" << f.phr_rate_kbps << ",\"sfd\":\""
      << f.sfd << "\",\"sts\":" << (f.sts ? "true" : "false")
      << ",\"ranging\":" << (f.ranging ? "true" : "false") << ",\"fcsBits\":" << f.fcs_bits
      << ",\"preambleSymbols\":" << f.preamble_symbols << ",\"preambleField\":" << f.preamble_field
      << ",\"rsCorrections\":" << f.rs_corrections
      << ",\"phrCorrected\":" << (f.phr_corrected ? "true" : "false")
      << ",\"cfoHz\":" << std::setprecision(0) << f.cfo_hz
      << ",\"rmarkerSample\":" << std::setprecision(3) << double(first) + f.rmarker << '}';
  out.precision(precision);
}
} // namespace airwolf
