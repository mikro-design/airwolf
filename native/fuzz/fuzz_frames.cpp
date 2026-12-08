// SPDX-License-Identifier: BSD-3-Clause
// Frame parsers that see demodulated bytes from the air, which anyone in
// range can transmit: BLE extended advertising headers and their periodic
// ACAD, BLE CONNECT_IND channel maps, Wi-Fi A-MPDU and HT-SIG, EnOcean and
// DSRC integrity, and ESB frames. The first byte picks the parser; where a
// parser stops at a CRC, the harness can supply a correct one (second byte,
// low bit) so mutations reach what follows it.
#include "../src/ble_aux_context.hpp"
#include "../src/ble_connection.hpp"
#include "../src/ble_periodic.hpp"
#include "../src/dsrc.hpp"
#include "../src/enocean.hpp"
#include "../src/esb.hpp"
#include "../src/wifi_ht.hpp"
#include <cstdint>
#include <exception>
#include <vector>

extern "C" int LLVMFuzzerTestOneInput(const std::uint8_t* data, std::size_t size) {
  if (size < 2) return 0;
  const unsigned target = data[0] % 7;
  const bool fix_crc = data[1] & 1;
  const unsigned option = data[1] >> 1;
  std::vector<std::uint8_t> bytes(data + 2, data + size);
  try {
    switch (target) {
    case 0: {
      // As the receiver calls them: the ACAD only after a valid header.
      const auto header = airwolf::ble_extended_header(bytes.data(), bytes.size());
      if (header.valid) airwolf::ble_periodic_acad(bytes, header);
      break;
    }
    case 1: {
      if (fix_crc && bytes.size() >= 7) {
        const auto crc = airwolf::ble_crc(bytes.data() + 4, bytes.size() - 7);
        std::copy(crc.begin(), crc.end(), bytes.end() - 3);
      }
      airwolf::BleChannelSequence::from_connect(bytes, option & 1);
      break;
    }
    case 2: {
      bool complete = false;
      airwolf::wifi_ampdu(bytes, &complete, option & 1);
      break;
    }
    case 3: {
      // HT-SIG arrives as 48 bits, one per byte.
      std::vector<std::uint8_t> bits;
      for (std::size_t i = 0; i < bytes.size() && bits.size() < 48; ++i) bits.push_back(bytes[i] & 1);
      airwolf::WifiHtInfo info;
      airwolf::wifi_ht_signal(bits, info);
      break;
    }
    case 4:
      airwolf::enocean_integrity(bytes);
      break;
    case 5:
      airwolf::dsrc_frame_valid(bytes);
      break;
    default:
      airwolf::esb_frame_valid(bytes, 3 + option % 3, 1 + (option >> 2) % 2);
    }
  } catch (const std::exception&) {
    // Rejecting malformed input with an error is the expected outcome.
  }
  return 0;
}
