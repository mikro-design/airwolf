// Frame levels from PowerTrack: the mean power over a frame's own samples.
#include "power_track.hpp"
#include <cmath>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <vector>
using airwolf::PowerTrack;
static void check(bool ok, const char* message) {
  if (!ok) throw std::runtime_error(message);
}
static bool near(double a, double b, double tolerance = 0.05) {
  return std::abs(a - b) <= tolerance;
}
int main() {
  try {
    // 8-bit: noise-free quiet, then a full-scale-ish burst at |IQ| = 127/2
    // (-6.02 dBFS) for samples 10,000..12,000, in blocks of 1,000 samples.
    PowerTrack power(2'000'000);
    std::vector<std::int8_t> block(2000);
    for (std::uint64_t first = 0; first < 20'000; first += 1000) {
      for (std::size_t i = 0; i < 1000; ++i) {
        const auto at = first + i;
        const bool burst = at >= 10'000 && at < 12'000;
        // Constant envelope: I = A cos, Q = A sin over four phases.
        const int phase = static_cast<int>(at % 4);
        const std::int8_t a = burst ? 63 : 1;
        block[2 * i] = phase == 0 ? a : phase == 2 ? static_cast<std::int8_t>(-a) : 0;
        block[2 * i + 1] = phase == 1 ? a : phase == 3 ? static_cast<std::int8_t>(-a) : 0;
      }
      power.append(block.data(), block.size(), first);
    }
    const double frame = power.level(10'000, 12'000);
    check(near(frame, 20 * std::log10(63.0 / 127.0)), "burst level is the mean over its samples");
    check(near(power.level(0, 8'000), 20 * std::log10(1.0 / 127.0)), "quiet level");
    // A span half in the burst reads 3 dB below it.
    check(near(power.level(11'000, 13'000), frame - 3.01, 0.1), "a partial span averages");
    check(std::isnan(power.level(30'000, 31'000)), "not yet received: unmeasured");
    check(std::isnan(power.level(5, 5)), "an empty span is unmeasured");
    // A gap restarts the track: what came before is no longer held.
    power.append(block.data(), block.size(), 1'000'000);
    check(std::isnan(power.level(10'000, 12'000)), "samples before a gap are dropped");
    check(!std::isnan(power.level(1'000'000, 1'000'500)), "after a gap, new samples are held");
    // The ring holds about a second: older spans are unmeasured, not wrong.
    PowerTrack short_track(64 * 100, 127.0, 1.0); // 100 windows
    std::vector<std::int8_t> loud(2 * 64 * 300, 50);
    short_track.append(loud.data(), loud.size(), 0);
    check(std::isnan(short_track.level(0, 640)), "overwritten windows are unmeasured");
    check(!std::isnan(short_track.level(64 * 250, 64 * 260)), "recent windows are held");
    // Floats at another full scale (the Pluto's normalized samples).
    PowerTrack pluto(1'000'000, 128.0);
    std::vector<float> f(2 * 6400);
    for (std::size_t i = 0; i < 6400; ++i) f[2 * i] = 128.f, f[2 * i + 1] = 0.f;
    pluto.append(f.data(), f.size(), 7);
    check(near(pluto.level(7, 6407), 0.0), "full-scale float carrier is 0 dBFS");
    check(pluto.clipped() == 6400, "every full-scale float sample counts as clipped");
    // Clipping: only samples with I or Q at the 8-bit rails.
    PowerTrack rails(1'000'000);
    const std::int8_t edge[] = {127, 0, -128, 5, 126, -127, 3, 4};
    rails.append(edge, 8, 0);
    check(rails.clipped() == 3, "clipped samples are those at the rails");
    check(power.clipped() == 0, "the quiet and -6 dBFS burst never clipped");
    std::cout << "power track ok\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << e.what() << "\n";
    return 1;
  }
}
