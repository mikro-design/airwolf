// SPDX-License-Identifier: BSD-3-Clause
// NbiotReceiver over int8 IQ at a HackRF rate: nbiot_receive RATE OFFSET_HZ FILE.
// Prints one JSON line per block, then the receiver counters.
#include "../nbiot_receiver.hpp"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
int main(int argc, char** argv) {
  if (argc != 4) return 2;
  auto* input = std::fopen(argv[3], "rb");
  if (!input) return 2;
  const auto rate = std::uint32_t(std::strtoul(argv[1], nullptr, 10));
  const auto offset = std::int32_t(std::strtol(argv[2], nullptr, 10));
  const bool fail = std::getenv("AIRWOLF_NBIOT_TEST_CALLBACK_FAILURE") != nullptr;
  try {
    airwolf::NbiotReceiver rx(
        rate, offset,
        [fail](airwolf::NbiotBlock b) {
          if (fail) throw std::runtime_error("test callback failure");
          std::printf(
              "{\"kind\":\"%s\",\"cell\":%u,\"ports\":%u,\"mode\":%u,\"sfn\":%u,\"subframe\":%u,"
              "\"combined\":%u,\"firstSample\":%llu,\"endSample\":%llu,\"cfoHz\":%.1f,"
              "\"snrDb\":%.1f,\"bytes\":\"",
              b.sib1 ? "sib1" : "mib", b.n_id_ncell, b.ports, b.mode, b.sfn, b.subframe, b.combined,
              (unsigned long long)b.first_sample, (unsigned long long)b.end_sample, b.cfo_hz,
              std::isfinite(b.snr_db) ? b.snr_db : -999.);
          for (auto byte : b.bytes) std::printf("%02x", byte);
          std::printf("\"}\n");
        },
        true);
    std::array<std::int8_t, 32768> buffer;
    std::uint64_t sample = 0;
    std::size_t n;
    while ((n = std::fread(buffer.data(), 1, buffer.size(), input))) {
      rx.consume(buffer.data(), n, sample);
      sample += n / 2;
    }
    rx.finish();
    std::printf("{\"frames\":%llu,\"syncs\":%llu,\"cells\":%llu,\"candidates\":%llu,"
                "\"unconfirmed\":%llu,\"sib1Failures\":%llu,\"lost\":%llu}\n",
                (unsigned long long)rx.frames, (unsigned long long)rx.syncs,
                (unsigned long long)rx.cells, (unsigned long long)rx.candidates,
                (unsigned long long)rx.unconfirmed, (unsigned long long)rx.sib1_failures,
                (unsigned long long)rx.lost);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 3;
  }
  return 0;
}
