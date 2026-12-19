// SPDX-License-Identifier: BSD-3-Clause
#include "nbiot_search.hpp"
#include <fftw3.h>
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <mutex>
#include <numeric>
#include <stdexcept>
#include <thread>
namespace airwolf {
namespace {
constexpr double kPi = 3.14159265358979323846;
// The scan works at 240 kS/s: an OFDM symbol is 16 samples, a subframe 240
// and a frame 2400, so NPSS symbol positions are exact to half a sample.
constexpr unsigned kNarrowRate = 240000, kSymbol = 16, kSubframe = 240, kFrame = 2400;
constexpr int kStepHz = 5000;
using Complex = std::complex<float>;

struct FftwFree {
  void operator()(void* p) const { fftwf_free(p); }
};
template <class T> using Buffer = std::unique_ptr<T[], FftwFree>;
template <class T> Buffer<T> allocate(std::size_t n) {
  auto* p = static_cast<T*>(fftwf_malloc(sizeof(T) * n));
  if (!p) throw std::bad_alloc();
  return Buffer<T>(p);
}
// The body of NPSS symbol l (3..13) in subframe 5, at 240 kS/s from the
// subframe start: normal CP, 10 samples before symbol 0 of each slot and 9
// before the others, at 1.92 MS/s.
double symbol_start(unsigned l) {
  const unsigned slot = l / 7, s = l % 7;
  const unsigned at = slot * 960 + (s == 0 ? 10 : 138 + (s - 1) * 137 + 9);
  return at / 8.0;
}
} // namespace

std::vector<NbiotScanHit> nbiot_scan(const Complex* x, std::size_t count, std::uint32_t rate,
                                     double span_hz, unsigned frames, float threshold) {
  const std::size_t n = std::size_t(rate) / 100 * frames, m = std::size_t(kFrame) * frames;
  if (count < n || frames < 4 || rate % 100) throw std::invalid_argument("NB-IoT scan input");
  // Per-symbol template (TS 36.211 10.2.7.1.1): Zadoff-Chu root 5 on
  // subcarriers 0..10, each at (k - 5.5) * 15 kHz from the carrier. The cover
  // code only flips signs, so one template serves all eleven symbols.
  std::vector<Complex> symbol(kSymbol);
  for (unsigned t = 0; t < kSymbol; ++t) {
    std::complex<double> v{};
    for (unsigned k = 0; k < 11; ++k) {
      const double zc = -kPi * 5 * k * (k + 1) / 11.0,
                   carrier = 2 * kPi * (k - 5.5) * 15000.0 * t / kNarrowRate;
      v += std::polar(1.0, zc + carrier);
    }
    symbol[t] = Complex(v);
  }
  unsigned starts[11];
  for (unsigned l = 3; l < 14; ++l) starts[l - 3] = unsigned(std::lround(symbol_start(l)));

  auto wide = allocate<fftwf_complex>(n);
  auto narrow_in = allocate<fftwf_complex>(m), narrow_out = allocate<fftwf_complex>(m);
  fftwf_plan forward = fftwf_plan_dft_1d(int(n), wide.get(), wide.get(), FFTW_FORWARD,
                                         FFTW_ESTIMATE),
             small_forward = fftwf_plan_dft_1d(int(m), narrow_in.get(), narrow_out.get(),
                                               FFTW_FORWARD, FFTW_ESTIMATE),
             backward = fftwf_plan_dft_1d(int(m), narrow_in.get(), narrow_out.get(),
                                          FFTW_BACKWARD, FFTW_ESTIMATE);
  if (!forward || !small_forward || !backward) throw std::runtime_error("NB-IoT scan FFT plan");
  struct Plans {
    fftwf_plan a, b, c;
    ~Plans() {
      fftwf_destroy_plan(a);
      fftwf_destroy_plan(b);
      fftwf_destroy_plan(c);
    }
  } plans{forward, small_forward, backward};
  for (std::size_t k = 0; k < n; ++k) {
    wide[k][0] = x[k].real();
    wide[k][1] = x[k].imag();
  }
  fftwf_execute(forward);
  // Conjugate spectrum of the template, for correlation by multiplication.
  for (std::size_t k = 0; k < m; ++k) narrow_in[k][0] = narrow_in[k][1] = 0;
  for (unsigned t = 0; t < kSymbol; ++t) {
    narrow_in[t][0] = symbol[t].real();
    narrow_in[t][1] = symbol[t].imag();
  }
  fftwf_execute(small_forward);
  std::vector<Complex> pattern(m);
  for (std::size_t k = 0; k < m; ++k) pattern[k] = {narrow_out[k][0], -narrow_out[k][1]};

  // Frequencies on the grid within the span, one result each.
  const int steps = int(span_hz / kStepHz);
  const std::size_t total = std::size_t(2 * steps + 1);
  std::vector<float> ratio(total);
  const double bin_hz = double(rate) / double(n);
  auto work = [&](std::size_t from, std::size_t to) {
    auto in = allocate<fftwf_complex>(m), out = allocate<fftwf_complex>(m),
         energy = allocate<fftwf_complex>(m);
    std::vector<float> power(m), sum(m), fold(kFrame), sorted(kFrame);
    for (std::size_t h = from; h < to; ++h) {
      const long long centre = std::llround((int(h) - steps) * kStepHz / bin_hz);
      // m bins around the hypothesis: a 240 kS/s signal with it at 0 Hz.
      for (std::size_t j = 0; j < m; ++j) {
        const long long offset = j < m / 2 ? (long long)j : (long long)j - (long long)m;
        long long bin = (centre + offset) % (long long)n;
        if (bin < 0) bin += (long long)n;
        energy[j][0] = wide[bin][0];
        energy[j][1] = wide[bin][1];
        const Complex v = Complex(wide[bin][0], wide[bin][1]) * pattern[j];
        in[j][0] = v.real();
        in[j][1] = v.imag();
      }
      fftwf_execute_dft(backward, in.get(), out.get());
      for (std::size_t j = 0; j < m; ++j) power[j] = out[j][0] * out[j][0] + out[j][1] * out[j][1];
      fftwf_execute_dft(backward, energy.get(), in.get());
      // Energy of the subframe starting at each sample (circular).
      double running = 0;
      for (unsigned j = 0; j < kSubframe; ++j) running += in[j][0] * in[j][0] + in[j][1] * in[j][1];
      for (std::size_t j = 0; j < m; ++j) {
        sum[j] = float(running);
        const std::size_t drop = j, add = (j + kSubframe) % m;
        running += in[add][0] * in[add][0] + in[add][1] * in[add][1] -
                   (in[drop][0] * in[drop][0] + in[drop][1] * in[drop][1]);
      }
      std::fill(fold.begin(), fold.end(), 0.f);
      for (std::size_t j = 0; j < m; ++j) {
        float metric = 0;
        for (unsigned s : starts) metric += power[(j + s) % m];
        fold[j % kFrame] += sum[j] > 0 ? metric / sum[j] : 0;
      }
      sorted = fold;
      std::nth_element(sorted.begin(), sorted.begin() + kFrame / 2, sorted.end());
      const float median = sorted[kFrame / 2], peak = *std::max_element(fold.begin(), fold.end());
      ratio[h] = median > 0 ? peak / median : 0;
    }
  };
  const unsigned threads =
      std::max(1u, std::min(4u, std::thread::hardware_concurrency() / 2));
  std::vector<std::thread> pool;
  const std::size_t chunk = (total + threads - 1) / threads;
  for (unsigned t = 1; t < threads; ++t) {
    const std::size_t from = std::min(total, t * chunk), to = std::min(total, from + chunk);
    if (from < to) pool.emplace_back(work, from, to);
  }
  work(0, std::min(total, chunk));
  for (auto& t : pool) t.join();

  std::vector<std::size_t> order(total);
  std::iota(order.begin(), order.end(), 0);
  std::sort(order.begin(), order.end(), [&](auto a, auto b) { return ratio[a] > ratio[b]; });
  std::vector<NbiotScanHit> hits;
  for (auto h : order) {
    if (ratio[h] < threshold) break;
    const auto offset = std::int32_t((int(h) - steps) * kStepHz);
    if (std::any_of(hits.begin(), hits.end(),
                    [&](const NbiotScanHit& x) { return std::abs(x.offset_hz - offset) < 180000; }))
      continue;
    hits.push_back({offset, ratio[h]});
  }
  return hits;
}

struct NbiotSearch::State {
  struct Carrier {
    std::int32_t offset_hz;
    // e^(-j 2 pi shift n / rate) over its period; empty when not shifted.
    std::vector<Complex> rotation;
    std::unique_ptr<NbiotReceiver> receiver;
  };
  NbiotSearch& owner;
  std::uint32_t rate;
  std::function<void(NbiotBlock, std::int32_t)> emit;
  bool offline;
  std::size_t needed;
  std::vector<Complex> collected;
  std::uint64_t collected_first = 0;
  enum { kCollect, kScanning, kReceive } phase = kCollect;
  std::thread scanner;
  std::mutex mutex;
  bool scan_done = false;
  std::vector<NbiotScanHit> found;
  std::exception_ptr failure;
  // Written by the input thread; counted from any.
  mutable std::mutex carriers_mutex;
  std::vector<Carrier> carriers;
  std::vector<float> shifted;

  State(NbiotSearch& o, std::uint32_t r, std::function<void(NbiotBlock, std::int32_t)> e,
        bool file)
      : owner(o), rate(r), emit(std::move(e)), offline(file),
        needed(std::size_t(r) / 100 * kScanFrames) {
    if (r != 8000000 && r != 10000000 && r != 16000000 && r != 20000000)
      throw std::invalid_argument("NB-IoT requires 8, 10, 16 or 20 MS/s");
    if (!emit) throw std::invalid_argument("NB-IoT callback is required");
    collected.reserve(needed);
  }
  ~State() {
    if (scanner.joinable()) scanner.join();
  }
  // The receivable span: the carrier stays inside the radio's own filter.
  double span() const { return 0.4 * rate - 100000; }
  void scan() {
    try {
      auto hits = nbiot_scan(collected.data(), collected.size(), rate, span(), kScanFrames,
                             kThreshold);
      if (hits.size() > kMaxCarriers) hits.resize(kMaxCarriers);
      std::lock_guard<std::mutex> lock(mutex);
      found = std::move(hits);
      scan_done = true;
    } catch (...) {
      std::lock_guard<std::mutex> lock(mutex);
      failure = std::current_exception();
      scan_done = true;
    }
  }
  void start_receivers() {
    ++owner.scans;
    owner.hits += found.size();
    for (const auto& hit : found) {
      Carrier c{hit.offset_hz, {}, nullptr};
      std::int32_t residual = hit.offset_hz;
      // Far carriers are shifted to 0 Hz first: the receiver's front end
      // passes only +-500 kHz of the tuning.
      if (std::abs(hit.offset_hz) > NbiotReceiver::max_offset_hz) {
        const auto hz = std::abs(hit.offset_hz);
        const std::uint32_t period = rate / std::gcd(std::uint32_t(hz), rate);
        c.rotation.resize(period);
        for (std::uint32_t k = 0; k < period; ++k) {
          const double turns = double((std::uint64_t(hz) * k) % rate) / rate;
          c.rotation[k] = std::polar(1.0f, float((hit.offset_hz > 0 ? -2 : 2) * kPi * turns));
        }
        residual = 0;
      }
      const auto offset = hit.offset_hz;
      c.receiver = std::make_unique<NbiotReceiver>(
          rate, residual, [this, offset](NbiotBlock b) { emit(std::move(b), offset); }, offline,
          true);
      std::lock_guard<std::mutex> lock(carriers_mutex);
      carriers.push_back(std::move(c));
    }
    found.clear();
    collected.clear();
    collected.shrink_to_fit();
    phase = kReceive;
  }
  // Offline, nothing is lost: the scanned samples are received too.
  void scan_offline() {
    const unsigned frames = unsigned(collected.size() / (rate / 100));
    try {
      found = nbiot_scan(collected.data(), collected.size(), rate, span(), frames, kThreshold);
    } catch (...) {
      failure = std::current_exception();
    }
    if (failure) std::rethrow_exception(failure);
    if (found.size() > kMaxCarriers) found.resize(kMaxCarriers);
    const auto scanned = std::move(collected);
    const auto scanned_first = collected_first;
    start_receivers();
    feed(scanned.size(), scanned_first, [&](std::size_t k) { return scanned[k]; });
  }
  template <class Read> void feed(std::size_t samples, std::uint64_t first, Read read) {
    shifted.resize(2 * samples);
    for (auto& c : carriers) {
      if (c.rotation.empty())
        for (std::size_t k = 0; k < samples; ++k) {
          const Complex v = read(k);
          shifted[2 * k] = v.real();
          shifted[2 * k + 1] = v.imag();
        }
      else {
        const std::size_t period = c.rotation.size();
        std::size_t at = std::size_t(first % period);
        for (std::size_t k = 0; k < samples; ++k) {
          const Complex v = read(k) * c.rotation[at];
          if (++at == period) at = 0;
          shifted[2 * k] = v.real();
          shifted[2 * k + 1] = v.imag();
        }
      }
      c.receiver->consume_float(shifted.data(), 2 * samples, first);
    }
  }
  template <class Read> void consume(std::size_t samples, std::uint64_t first, Read read) {
    if (phase == kScanning) {
      bool done;
      {
        std::lock_guard<std::mutex> lock(mutex);
        done = scan_done;
      }
      if (!done) return; // live input during the scan is not kept
      scanner.join();
      if (failure) std::rethrow_exception(failure);
      start_receivers();
    }
    if (phase == kReceive) {
      feed(samples, first, read);
      return;
    }
    if (!collected.empty() && first != collected_first + collected.size()) collected.clear();
    if (collected.empty()) collected_first = first;
    const std::size_t take = std::min(samples, needed - collected.size());
    for (std::size_t k = 0; k < take; ++k) collected.push_back(read(k));
    if (collected.size() < needed) return;
    if (offline) {
      scan_offline();
      if (take < samples)
        feed(samples - take, first + take, [&](std::size_t k) { return read(take + k); });
      return;
    }
    phase = kScanning;
    scanner = std::thread([this] { scan(); });
  }
  void finish() {
    if (phase == kScanning) {
      scanner.join();
      if (failure) std::rethrow_exception(failure);
      start_receivers();
    }
    if (phase == kCollect && offline && collected.size() >= std::size_t(rate) / 100 * 8) {
      // A short offline input is scanned in whole frames as it is.
      collected.resize(collected.size() / (rate / 100) * (rate / 100));
      scan_offline();
    }
    for (auto& c : carriers) c.receiver->finish();
  }
};

NbiotSearch::NbiotSearch(std::uint32_t rate, std::function<void(NbiotBlock, std::int32_t)> emit,
                         bool offline)
    : state_(std::make_unique<State>(*this, rate, std::move(emit), offline)) {}
NbiotSearch::~NbiotSearch() = default;
void NbiotSearch::consume(const std::int8_t* iq, std::size_t bytes, std::uint64_t first) {
  state_->consume(bytes / 2, first,
                  [iq](std::size_t k) { return Complex(float(iq[2 * k]), float(iq[2 * k + 1])); });
}
void NbiotSearch::consume_float(const float* iq, std::size_t count, std::uint64_t first) {
  state_->consume(count / 2, first, [iq](std::size_t k) { return Complex(iq[2 * k], iq[2 * k + 1]); });
}
void NbiotSearch::finish() { state_->finish(); }
#define AIRWOLF_SUM(name)                                                                          \
  std::uint64_t NbiotSearch::name() const {                                                        \
    std::uint64_t total = 0;                                                                       \
    std::lock_guard<std::mutex> lock(state_->carriers_mutex);                                      \
    for (const auto& c : state_->carriers) total += c.receiver->name.load();                      \
    return total;                                                                                  \
  }
AIRWOLF_SUM(frames)
AIRWOLF_SUM(syncs)
AIRWOLF_SUM(cells)
AIRWOLF_SUM(candidates)
AIRWOLF_SUM(unconfirmed)
AIRWOLF_SUM(lost)
AIRWOLF_SUM(sib1_failures)
AIRWOLF_SUM(dropped_samples)
#undef AIRWOLF_SUM
} // namespace airwolf
