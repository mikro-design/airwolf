// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include "packets.hpp"
#include <iomanip>
#include <ostream>

namespace airwolf {
// The bits of an RFID packet: bytes hold them MSB first, zero-padded.
inline std::vector<std::uint8_t> rfid_bits_of(const Packet& p) {
  std::vector<std::uint8_t> bits;
  if (p.rfid_bits > p.bytes.size() * 8) return bits;
  for (std::uint32_t i = 0; i < p.rfid_bits; ++i)
    bits.push_back(static_cast<std::uint8_t>((p.bytes[i / 8] >> (7 - i % 8)) & 1));
  return bits;
}
// Integrity checked again from the emitted bits, not taken from the
// demodulator: a reader command's CRC-5 or CRC-16 when it has one, a tag
// reply's CRC-16; commands and RN16 replies without one are "unchecked".
inline const char* rfid_integrity(const Packet& p) {
  const auto bits = rfid_bits_of(p);
  if (bits.empty()) return "invalid";
  if (p.phy == "reader") {
    const auto command = rfid_command(bits);
    if (!command) return "invalid";
    return command->check == RfidCheck::none ? "unchecked" : "valid";
  }
  if (p.rfid_kind == "RN16") return bits.size() == 16 ? "unchecked" : "invalid";
  return rfid_crc16_ok(bits.data(), bits.size()) ? "valid" : "invalid";
}
// Packet-event fields of an RFID command or reply, without integrity.
inline void write_rfid_fields(std::ostream& line, const Packet& p) {
  const auto flags = line.flags();
  const auto precision = line.precision();
  line << std::fixed << std::setprecision(2);
  line << ",\"phy\":\"" << p.phy << "\",\"rfidKind\":\"" << p.rfid_kind
       << "\",\"rfidBits\":" << p.rfid_bits;
  if (p.phy == "reader") {
    line << ",\"rfidTariUs\":" << p.rfid_tari_us << ",\"rfidRtcalUs\":" << p.rfid_rtcal_us;
    if (p.rfid_trcal_us > 0) line << ",\"rfidTrcalUs\":" << p.rfid_trcal_us;
  } else {
    line << std::setprecision(0) << ",\"rfidBlfHz\":" << p.rfid_blf_hz << ",\"rfidEncoding\":\""
         << (p.rfid_miller == 1 ? std::string("FM0") : "Miller-" + std::to_string(p.rfid_miller))
         << "\",\"rfidPilot\":" << (p.rfid_trext ? "true" : "false");
    if (p.rfid_echoed) line << ",\"rfidEchoed\":true";
  }
  line.flags(flags);
  line.precision(precision);
}
inline void write_rfid_metadata(std::ostream& line, const Packet& p) {
  write_rfid_fields(line, p);
  line << ",\"integrity\":\"" << rfid_integrity(p) << '"';
}
} // namespace airwolf
