// SPDX-License-Identifier: BSD-3-Clause
#include "receiver.hpp"
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <thread>
#include <cstdlib>
#include <stdexcept>
int main(int argc, char** argv) {
  if (argc != 3 && argc != 4) return 2;
  const unsigned wall_scale = argc == 4 ? std::strtoul(argv[3], nullptr, 10) : 1;
  if (wall_scale < 1 || wall_scale > 24) return 2;
  auto* input = std::fopen(argv[2], "rb");
  if (!input) return 2;
  const auto rate = std::strtoul(argv[1], nullptr, 10);
  // AIRWOLF_LTE_TEST_CALLBACK_FAILURE checks that a failing callback reaches
  // this thread as an exception instead of terminating the worker.
  const bool fail = std::getenv("AIRWOLF_LTE_TEST_CALLBACK_FAILURE") != nullptr;
  try {
    airwolf::LteReceiver rx(rate, [fail](auto mib) {
      if (fail) throw std::runtime_error("test callback failure");
      std::printf(
          "{\"pci\":%u,\"prb\":%u,\"ports\":%u,\"sfn\":%u,\"tdd\":%s,\"firstSample\":%llu,\"endSample\":%llu,\"mib\":\"%02x%02x%02x\",\"snrDb\":%.1f,\"rsrpDb\":%.1f,\"rsrqDb\":%.1f}\n",
          mib.pci, mib.prb, mib.ports, mib.sfn, mib.tdd ? "true" : "false",
          (unsigned long long)mib.first_sample, (unsigned long long)mib.end_sample, mib.bytes[0],
          mib.bytes[1], mib.bytes[2], std::isfinite(mib.snr_db) ? mib.snr_db : -999.,
          std::isfinite(mib.rsrp_db) ? mib.rsrp_db : -999.,
          std::isfinite(mib.rsrq_db) ? mib.rsrq_db : -999.);
    });
    std::array<std::int8_t, 32768> buffer;
    std::uint64_t sample = 0;
    std::size_t n;
    auto start = std::chrono::steady_clock::now();
    while ((n = std::fread(buffer.data(), 1, buffer.size(), input))) {
      rx.consume(buffer.data(), n, sample);
      sample += n / 2;
      std::this_thread::sleep_until(
          start + std::chrono::microseconds(sample * 1000000 * wall_scale / rate));
    }
    rx.finish();
    std::fclose(input);
    std::fprintf(stderr, "frames=%llu dropped_samples=%llu\n", (unsigned long long)rx.frames.load(),
                 (unsigned long long)rx.dropped_samples.load());
    return rx.frames > 0 && rx.dropped_samples == 0 ? 0 : 1;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "error: %s\n", e.what());
    return 3;
  }
}
