// Feeds signed 16-bit interleaved IQ at 998.4 MS/s through the HRP UWB
// receiver, scaled as the Pluto/FSW pipeline scales it, and prints frames.
// Usage: airwolf-uwb-feed FILE CENTER_HZ [CHUNK_SAMPLES [GAP_AT_SAMPLE]]
#include "uwb_hrp.hpp"
#include <cstdio>
#include <cstdlib>
#include <iostream>
int main(int argc, char** argv) {
  if (argc < 3 || argc > 5) return 2;
  FILE* file = std::fopen(argv[1], "rb");
  if (!file) return 2;
  const auto center = std::strtoull(argv[2], nullptr, 10);
  const int channel = airwolf::uwb::channel_number(center);
  if (channel < 0) return 2;
  const std::size_t chunk = argc >= 4 ? std::strtoul(argv[3], nullptr, 10) : 1048576;
  const std::uint64_t gap_at = argc == 5 ? std::strtoull(argv[4], nullptr, 10) : 0;
  if (!chunk || chunk > (1u << 24)) return 2;
  airwolf::uwb::HrpReceiver rx(
      center, airwolf::uwb::channel_codes(channel), [](airwolf::uwb::Frame f) {
        std::printf("%llu %llu %.3f %u %u %u %s %d %u %u %u %u %d %.0f ",
                    (unsigned long long)f.first, (unsigned long long)f.end, f.rmarker, f.code,
                    f.rate_kbps, f.phr_rate_kbps, f.sfd.c_str(), f.sts ? 1 : 0, f.fcs_bits,
                    f.rs_corrections, f.preamble_symbols, f.preamble_field, f.ranging ? 1 : 0,
                    f.cfo_hz);
        for (auto b : f.psdu) std::printf("%02x", b);
        std::printf("\n");
      });
  std::vector<std::int16_t> raw(chunk * 2);
  std::vector<float> iq(chunk * 2);
  std::uint64_t sample = 0;
  std::size_t count;
  // A gap of one million samples after GAP_AT_SAMPLE, as between FSW captures.
  bool gapped = false;
  while ((count = std::fread(raw.data(), sizeof(std::int16_t), raw.size(), file))) {
    for (std::size_t i = 0; i < count; ++i) iq[i] = float(raw[i]) * (128.f / 32768.f);
    if (gap_at && !gapped && sample >= gap_at) {
      sample += 1000000;
      gapped = true;
    }
    rx.consume(iq.data(), count, sample);
    sample += count / 2;
  }
  rx.finish();
  std::fclose(file);
  std::cerr << "candidates=" << rx.candidates << " frames=" << rx.frames
            << " crc_failures=" << rx.crc_failures << '\n';
}
