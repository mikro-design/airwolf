// Test-only source. Linked instead of libiio; never included in a shipped worker.
#include <stdexcept>
#include "../source.hpp"
#include <algorithm>
#include <cmath>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <fstream>
#include <string>
#include <thread>
namespace airwolf::iio {
struct Source::State {
  Config config;
  std::vector<std::int16_t> data;
  std::uint64_t samples = 0;
  std::atomic<bool> cancelled{false};
};
Source::Source(const std::string& uri) : state_(std::make_unique<State>()) {
  state_->config.uri = uri;
  if (const auto* file = std::getenv("AIRWOLF_IIO_TEST_IQ")) {
    std::ifstream input(file, std::ios::binary);
    if (!input) throw std::runtime_error("Cannot open fake IIO fixture");
    char bytes[2];
    while (input.read(bytes, 2)) {
      const unsigned code = static_cast<unsigned char>(bytes[0]) |
                            (unsigned(static_cast<unsigned char>(bytes[1])) << 8);
      state_->data.push_back(std::int16_t(int(code ^ 32768U) - 32768));
    }
    if (!input.eof() || state_->data.size() % 2) throw std::runtime_error("Incomplete fake IQ");
  }
}
Source::~Source() = default;
const char* Source::name() { return "Pluto"; }
std::uint64_t Source::max_sample_rate() { return 61440000; }
std::vector<std::pair<std::string, std::string>> Source::discover() {
  return {{"usb:1.2.3", "Pluto test source"}};
}
DeviceInfo Source::info() const {
  DeviceInfo info;
  info.uri = state_->config.uri;
  info.description = "Pluto test source";
  info.receive_channels = 2;
  info.format = {16, 12, 0, true, false};
  return info;
}
// Reads back the LO as an AD9361 synthesizes it: VCO in 6-12 GHz, a
// fractional-N step of 40 MHz/8388593, truncated to whole Hz. Most channels
// read back a Hz or two off the request.
Config Source::configure(const Config& config) {
  state_->config = config;
  auto actual = config;
  if (const char* lo = std::getenv("AIRWOLF_IIO_TEST_LO_OFFSET_HZ"))
    actual.frequency += std::stoll(lo);
  else {
    long double divider = 2;
    while (config.frequency * divider < 6e9L) divider *= 2;
    const long double step = 40e6L / 8388593;
    actual.frequency = static_cast<std::uint64_t>(
        std::floor(std::round(config.frequency * divider / step) * step / divider));
  }
  return actual;
}
void Source::start() {}
void Source::stop() noexcept {}
Config Source::tune(std::uint64_t frequency) {
  auto request = state_->config;
  request.frequency = frequency;
  return configure(request);
}
namespace {
// AIRWOLF_IIO_TEST_TONES="hz:dbfs,...": carriers on the air. Each block
// carries those within the receive filter (+-9 MHz of the LO), over a faint
// deterministic noise floor, so a stepped sweep can find them.
struct Tone {
  double hz, amplitude;
};
std::vector<Tone> tones() {
  std::vector<Tone> out;
  const char* text = std::getenv("AIRWOLF_IIO_TEST_TONES");
  if (!text) return out;
  std::string list = text;
  std::size_t at = 0;
  while (at < list.size()) {
    const auto end = std::min(list.find(',', at), list.size()), colon = list.find(':', at);
    if (colon >= end) throw std::runtime_error("Invalid fake tone");
    out.push_back({std::stod(list.substr(at, colon - at)),
                   2047 * std::pow(10.0, std::stod(list.substr(colon + 1, end - colon - 1)) / 20)});
    at = end + 1;
  }
  return out;
}
} // namespace
void Source::read(Block& b) {
  auto& s = *state_;
  // AIRWOLF_IIO_TEST_BURST_BLOCKS: deliver the first N blocks at once, as a
  // host stall followed by the driver's buffered backlog would.
  static const std::uint64_t burst = std::getenv("AIRWOLF_IIO_TEST_BURST_BLOCKS")
                                         ? std::stoull(std::getenv("AIRWOLF_IIO_TEST_BURST_BLOCKS"))
                                         : 0;
  if (s.samples / 65536 >= burst)
    std::this_thread::sleep_for(
        std::chrono::microseconds(65536ULL * 1000000 / s.config.sample_rate));
  if (s.cancelled.load()) throw std::runtime_error("Test source cancelled");
  if (std::getenv("AIRWOLF_IIO_TEST_DISCONNECT") && s.samples >= 262144)
    throw std::runtime_error("Test device disconnected");
  // AIRWOLF_IIO_TEST_OVERFLOW_BLOCK=N: the device reports a receive
  // overflow before block N that lost 12345 samples; every block is checked.
  static const char* overflow = std::getenv("AIRWOLF_IIO_TEST_OVERFLOW_BLOCK");
  b.gap_before = 0;
  b.continuity_checked = overflow != nullptr;
  if (overflow && s.samples == 65536 * std::stoull(overflow)) {
    b.gap_before = 12345;
    s.samples += 12345;
  }
  b.first_sample = s.samples;
  b.valid_bits = 12;
  b.iq.assign(131072, 0);
  if (s.samples * 2 < s.data.size())
    std::copy_n(s.data.data() + s.samples * 2,
                std::min<std::size_t>(b.iq.size(), s.data.size() - s.samples * 2), b.iq.data());
  static const auto on_air = tones();
  if (!on_air.empty()) {
    std::uint32_t seed = static_cast<std::uint32_t>(s.samples * 2654435761ULL + s.config.frequency);
    const auto noise = [&] {
      seed = seed * 1664525U + 1013904223U;
      return int(seed >> 29) - 4;
    };
    for (std::size_t n = 0; n < 65536; ++n) {
      double i = noise(), q = noise();
      for (const auto& t : on_air) {
        const double offset = t.hz - double(s.config.frequency);
        if (std::abs(offset) > 9e6) continue;
        const double phase = 2 * 3.14159265358979323846 * offset * double(n) / s.config.sample_rate;
        i += t.amplitude * std::cos(phase);
        q += t.amplitude * std::sin(phase);
      }
      b.iq[2 * n] = std::int16_t(std::clamp(std::lround(i), -2048L, 2047L));
      b.iq[2 * n + 1] = std::int16_t(std::clamp(std::lround(q), -2048L, 2047L));
    }
  }
  s.samples += 65536;
}
void Source::cancel() noexcept { state_->cancelled.store(true); }
// The fake is a Pluto: no analyzer sweep.
bool Source::analyzer() { return false; }
AnalyzerTrace Source::analyzer_sweep(double, double, std::size_t, double, double) {
  throw std::runtime_error("The Pluto has no analyzer sweep");
}
} // namespace airwolf::iio
