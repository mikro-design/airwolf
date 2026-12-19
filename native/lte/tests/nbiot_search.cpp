// SPDX-License-Identifier: BSD-3-Clause
// NbiotSearch over int8 IQ at a HackRF rate: nbiot_search RATE FILE [scan].
// Prints one JSON line per block with its carrier's offset from the tuning,
// then the search counters. A FILE ending in .ci16 holds 12-bit Pluto codes
// (int16 pairs), received at full precision. With "scan", prints only the
// ten strongest NPSS scan results over the first 40 frames, at any ratio.
#include "../nbiot_search.hpp"
#include <array>
#include <complex>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <vector>
int main(int argc, char** argv) {
  if (argc != 3 && !(argc == 4 && std::strcmp(argv[3], "scan") == 0)) return 2;
  auto* input = std::fopen(argv[2], "rb");
  if (!input) return 2;
  const auto rate = std::uint32_t(std::strtoul(argv[1], nullptr, 10));
  try {
    if (argc == 4) {
      const std::size_t length = std::strlen(argv[2]), count = std::size_t(rate) / 100 * 40;
      const bool codes = length > 5 && !std::strcmp(argv[2] + length - 5, ".ci16");
      std::vector<std::complex<float>> x(count);
      for (auto& v : x) {
        if (codes) {
          std::int16_t iq[2];
          if (std::fread(iq, 2, 2, input) != 2) return 2;
          v = {iq[0] / 16.0f, iq[1] / 16.0f};
        } else {
          std::int8_t iq[2];
          if (std::fread(iq, 1, 2, input) != 2) return 2;
          v = {float(iq[0]), float(iq[1])};
        }
      }
      auto hits = airwolf::nbiot_scan(x.data(), x.size(), rate, 0.4 * rate - 100000, 40, 0);
      if (hits.size() > 10) hits.resize(10);
      for (const auto& h : hits) std::printf("{\"offsetHz\":%d,\"ratio\":%.2f}\n", h.offset_hz, h.ratio);
      return 0;
    }
    airwolf::NbiotSearch search(
        rate,
        [](airwolf::NbiotBlock b, std::int32_t carrier) {
          std::printf("{\"kind\":\"%s\",\"carrierOffsetHz\":%d,\"cell\":%u,\"mode\":%u,\"sfn\":%u,"
                      "\"combined\":%u,\"firstSample\":%llu,\"cfoHz\":%.1f,\"bytes\":\"",
                      b.sib1 ? "sib1" : "mib", carrier, b.n_id_ncell, b.mode, b.sfn, b.combined,
                      (unsigned long long)b.first_sample, b.cfo_hz);
          for (auto byte : b.bytes) std::printf("%02x", byte);
          std::printf("\"}\n");
        },
        true);
    std::uint64_t sample = 0;
    std::size_t n;
    const std::size_t length = std::strlen(argv[2]);
    if (length > 5 && !std::strcmp(argv[2] + length - 5, ".ci16")) {
      std::array<std::int16_t, 65536> codes;
      std::vector<float> scaled(codes.size());
      while ((n = std::fread(codes.data(), 2, codes.size(), input)) >= 2) {
        n &= ~std::size_t(1);
        for (std::size_t k = 0; k < n; ++k) scaled[k] = codes[k] / 16.0f;
        search.consume_float(scaled.data(), n, sample);
        sample += n / 2;
      }
    } else {
      std::array<std::int8_t, 65536> buffer;
      while ((n = std::fread(buffer.data(), 1, buffer.size(), input))) {
        search.consume(buffer.data(), n, sample);
        sample += n / 2;
      }
    }
    search.finish();
    std::printf("{\"scans\":%llu,\"hits\":%llu,\"frames\":%llu,\"syncs\":%llu,\"sib1Failures\":%llu}\n",
                (unsigned long long)search.scans.load(), (unsigned long long)search.hits.load(),
                (unsigned long long)search.frames(), (unsigned long long)search.syncs(),
                (unsigned long long)search.sib1_failures());
  } catch (const std::exception& e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 3;
  }
  return 0;
}
