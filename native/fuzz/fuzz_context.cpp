// SPDX-License-Identifier: BSD-3-Clause
// Packet-context parsers that read capture files a person opens, so their
// input is untrusted: EnOcean (AFER) and GPS (AWGP) contexts and the LoRa
// (AWLR) radio metadata. The first byte picks the parser. The second byte's
// low bit asks the harness to supply valid pcap and record framing around the
// remaining bytes, so mutations reach the record contents rather than stopping
// at the magic numbers; its other bits pick the selected packet.
#include "../src/dissect_enocean.hpp"
#include "../src/dissect_gps.hpp"
#include "../src/dissect_lora.hpp"
#include <cstdint>
#include <cstring>
#include <exception>
#include <vector>

namespace {
void put32(std::vector<std::uint8_t>& out, std::uint32_t value) {
  for (int i = 0; i < 4; ++i) out.push_back(static_cast<std::uint8_t>(value >> (8 * i)));
}
std::vector<std::uint8_t> pcap_header() {
  std::vector<std::uint8_t> out;
  put32(out, 0xa1b2c3d4);
  out.insert(out.end(), {2, 0, 4, 0});
  put32(out, 0);
  put32(out, 0);
  put32(out, 65535);
  put32(out, 147);
  return out;
}
void record(std::vector<std::uint8_t>& out, const std::uint8_t* data, std::size_t size) {
  put32(out, 1700000000);
  put32(out, 0);
  put32(out, static_cast<std::uint32_t>(size));
  put32(out, static_cast<std::uint32_t>(size));
  out.insert(out.end(), data, data + size);
}

// Records of (1 + length byte) each: an AFER envelope followed by fuzz bytes.
std::vector<std::uint8_t> enocean(const std::uint8_t* data, std::size_t size) {
  auto out = pcap_header();
  while (size) {
    const std::size_t n = std::min<std::size_t>(data[0] % 40, size - 1);
    std::vector<std::uint8_t> payload = {
        'A', 'F', 'E', 'R', 1, static_cast<std::uint8_t>(1 + (data[0] >> 7)), 0, 0, 0, 0, 0, 0};
    payload.insert(payload.end(), data + 1, data + 1 + n);
    record(out, payload.data(), payload.size());
    data += 1 + n;
    size -= 1 + n;
  }
  return out;
}

std::uint32_t le32(const std::uint8_t* p) {
  return std::uint32_t(p[0]) | std::uint32_t(p[1]) << 8 | std::uint32_t(p[2]) << 16 |
         std::uint32_t(p[3]) << 24;
}

// Fixed 48-byte AWGP records: a PRN byte, then 40 subframe bytes.
std::vector<std::uint8_t> gps(const std::uint8_t* data, std::size_t size) {
  auto out = pcap_header();
  for (; size >= 41; data += 41, size -= 41) {
    std::uint8_t payload[48] = {'A', 'W', 'G', 'P', 1, static_cast<std::uint8_t>(data[0] % 33),
                                0,   0};
    std::memcpy(payload + 8, data + 1, 40);
    record(out, payload, sizeof payload);
  }
  return out;
}
} // namespace

extern "C" int LLVMFuzzerTestOneInput(const std::uint8_t* data, std::size_t size) {
  if (size < 2) return 0;
  const unsigned target = data[0] % 3;
  const bool framed = data[1] & 1;
  const unsigned selected = data[1] >> 1;
  data += 2;
  size -= 2;
  try {
    switch (target) {
    case 0: {
      const auto input =
          framed ? enocean(data, size) : std::vector<std::uint8_t>(data, data + size);
      airwolf::dissect_enocean_pcap(input, selected);
      break;
    }
    case 1: {
      const auto input = framed ? gps(data, size) : std::vector<std::uint8_t>(data, data + size);
      airwolf::gps::inspect_context(input, selected);
      break;
    }
    default: {
      // dissect() hands parse() a 20-byte metadata header and the payload.
      if (size < 20) return 0;
      std::uint8_t header[20];
      std::memcpy(header, data, sizeof header);
      std::vector<std::uint8_t> payload(data + 20, data + size);
      if (framed) {
        // Every field mapped into its valid range; unframed inputs exercise
        // the rejections.
        static const std::uint32_t bandwidths[] = {125000, 250000, 500000};
        static const std::uint8_t sync_words[] = {0x12, 0x34, 0x2b};
        std::memcpy(header, "AWLR", 4);
        header[4] = 1;
        auto flags = static_cast<std::uint8_t>(header[5] & 31);
        if (flags & 4) flags |= 8;
        if (flags & 16) flags &= static_cast<std::uint8_t>(~8);
        header[5] = flags;
        header[6] = static_cast<std::uint8_t>(7 + header[6] % 6);
        header[7] = static_cast<std::uint8_t>(1 + header[7] % 4);
        const auto bandwidth = bandwidths[header[8] % 3];
        const auto frequency = 137000000u + le32(header + 12) % (2500000000u - 137000000u);
        for (int i = 0; i < 4; ++i) {
          header[8 + i] = static_cast<std::uint8_t>(bandwidth >> (8 * i));
          header[12 + i] = static_cast<std::uint8_t>(frequency >> (8 * i));
        }
        header[16] = sync_words[header[16] % 3];
        header[17] = static_cast<std::uint8_t>(header[17] % 3);
        if (!(flags & 1)) header[18] = header[19] = 0;
        if (payload.size() > 255) payload.resize(255);
        if (payload.empty() && (!(flags & 1) || (flags & 16))) payload.push_back(0);
      }
      airwolf::lora_inspect::parse(header, payload.data(), static_cast<unsigned>(payload.size()));
    }
    }
  } catch (const std::exception&) {
    // Rejecting malformed input with an error is the expected outcome.
  }
  return 0;
}
