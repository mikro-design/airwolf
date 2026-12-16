// SPDX-License-Identifier: BSD-3-Clause
#include "nbiot_receiver.hpp"
#include "front_end.hpp"
#include "nbiot_bridge.h"
#include <algorithm>
#include <complex>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <exception>
#include <mutex>
#include <stdexcept>
#include <thread>
namespace airwolf {
namespace {
constexpr std::uint32_t kRate = LteFrontEnd::output_rate;
constexpr double kPi = 3.14159265358979323846;
// Channel filter after the carrier shift: the 180 kHz carrier passes, the
// LTE resource blocks of an in-band or guard-band host are attenuated from
// 200 kHz on, so they do not swamp the NPSS search. Kaiser-windowed sinc,
// 6 dB at 140 kHz, about 60 dB from 200 kHz.
constexpr unsigned kChannelTaps = 73, kChannelDelay = kChannelTaps / 2;
// Live input queued for the decoder before it is dropped: 1 s.
constexpr std::size_t kQueueLimit = kRate;
std::vector<float> channel_filter() {
  const double cutoff = 140000.0 / kRate, beta = 5.65;
  auto i0 = [](double x) {
    double sum = 1, term = 1;
    for (int k = 1; k < 50; ++k) {
      term *= (x / (2 * k)) * (x / (2 * k));
      sum += term;
    }
    return sum;
  };
  std::vector<float> taps(kChannelTaps);
  double total = 0;
  for (unsigned k = 0; k < kChannelTaps; ++k) {
    const double n = double(k) - kChannelDelay, ratio = n / kChannelDelay;
    const double sinc = n == 0 ? 2 * cutoff : std::sin(2 * kPi * cutoff * n) / (kPi * n);
    const double value = sinc * i0(beta * std::sqrt(1 - ratio * ratio)) / i0(beta);
    taps[k] = float(value);
    total += value;
  }
  for (auto& t : taps) t = float(t / total);
  return taps;
}
} // namespace

template <class Sample> struct NbiotReceiver::State {
  using Complex = std::complex<float>;
  struct Block {
    std::vector<Complex> values;
    std::uint64_t first = 0;
  };
  NbiotReceiver& owner;
  std::uint32_t rate;
  std::int32_t offset_hz;
  std::function<void(NbiotBlock)> emit;
  bool offline;
  LteFrontEnd front;
  std::vector<float> taps = channel_filter();
  // Shifted samples behind the newest, for the channel filter. Caller thread.
  std::vector<Complex> history, scratch;
  std::uint64_t expected = 0, history_end = 0;
  bool have_history = false;
  // Input of the current contiguous run, for the reported sample spans.
  std::uint64_t raw_first = 0, raw_end = 0;
  std::mutex mutex;
  std::condition_variable ready;
  std::deque<Block> queue;
  std::size_t offset = 0;
  std::uint64_t generation = 0, read_generation = 0;
  bool ended = false, worker_done = false;
  std::exception_ptr failure;
  std::thread worker;

  static std::uint32_t valid_rate(std::uint32_t r) {
    if (r != 8000000 && r != 10000000 && r != 16000000 && r != 20000000)
      throw std::invalid_argument("NB-IoT requires 8, 10, 16 or 20 MS/s");
    return r;
  }
  State(NbiotReceiver& o, std::uint32_t r, std::int32_t carrier, std::function<void(NbiotBlock)> e,
        bool file)
      : owner(o), rate(valid_rate(r)), offset_hz(carrier), emit(std::move(e)), offline(file),
        front(rate) {
    if (!emit) throw std::invalid_argument("NB-IoT callback is required");
    if (carrier > max_offset_hz || carrier < -max_offset_hz)
      throw std::invalid_argument("NB-IoT carrier must be within 500 kHz of the tuning");
    worker = std::thread([this] {
      try {
        airwolf_nbiot_run(this, read, found, event);
      } catch (...) {
        fail();
      }
      {
        std::lock_guard<std::mutex> lock(mutex);
        worker_done = true;
      }
      ready.notify_all();
    });
  }
  ~State() { finish(); }
  void fail() noexcept {
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (!failure) failure = std::current_exception();
      ended = true;
    }
    ready.notify_all();
  }
  void check() {
    std::lock_guard<std::mutex> lock(mutex);
    if (failure) std::rethrow_exception(failure);
  }

  // e^(-j 2 pi offset n / 1.92 MHz) from the exact phase of absolute output n.
  Complex rotation(std::uint64_t n) const {
    const auto hz = std::uint64_t(offset_hz < 0 ? -std::int64_t(offset_hz) : offset_hz);
    const double turns = double((hz * (n % kRate)) % kRate) / kRate;
    const double angle = (offset_hz < 0 ? 2 : -2) * kPi * turns;
    return {float(std::cos(angle)), float(std::sin(angle))};
  }
  // Shift the front end's output to put the carrier at 0 Hz and filter it.
  // Output m keeps the index of its newest front-end sample (causal filter).
  Block channelize(const std::vector<Complex>& in, std::uint64_t first) {
    Block out;
    if (in.empty()) return out;
    if (!have_history || first != history_end) {
      history.assign(kChannelTaps - 1, Complex{});
      have_history = true;
    }
    scratch.assign(history.begin(), history.end());
    scratch.reserve(history.size() + in.size());
    Complex step = rotation(1), phase{};
    for (std::size_t k = 0; k < in.size(); ++k) {
      if (k % 1024 == 0) phase = rotation(first + k);
      scratch.push_back(in[k] * phase);
      phase *= step;
    }
    out.first = first;
    out.values.resize(in.size());
    for (std::size_t k = 0; k < in.size(); ++k) {
      const Complex* x = scratch.data() + k;
      float re = 0, im = 0;
      for (unsigned t = 0; t < kChannelTaps; ++t) {
        re += taps[t] * x[t].real();
        im += taps[t] * x[t].imag();
      }
      out.values[k] = {re, im};
    }
    history.assign(scratch.end() - (kChannelTaps - 1), scratch.end());
    history_end = first + in.size();
    return out;
  }

  static int read(void* opaque, void* destination, std::uint32_t count, std::uint64_t* first) {
    auto& s = *static_cast<State*>(opaque);
    try {
      return s.read_samples(destination, count, first);
    } catch (...) {
      s.fail();
      return 0;
    }
  }
  int read_samples(void* destination, std::uint32_t count, std::uint64_t* first) {
    std::unique_lock<std::mutex> lock(mutex);
    if (failure) return 0;
    auto available = [&] {
      std::size_t n = 0;
      for (const auto& b : queue) n += b.values.size();
      return n - offset;
    };
    ready.wait(lock,
               [&] { return ended || generation != read_generation || available() >= count; });
    if (failure) return 0;
    if (generation != read_generation) {
      read_generation = generation;
      return -1;
    }
    const auto have = available();
    if (have < count) count = std::uint32_t(have);
    if (!count) return 0;
    *first = queue.front().first + offset;
    auto* out = static_cast<Complex*>(destination);
    std::uint32_t done = 0;
    while (done < count) {
      auto& b = queue.front();
      const auto n = std::min<std::size_t>(count - done, b.values.size() - offset);
      std::memcpy(static_cast<void*>(out + done), b.values.data() + offset, n * sizeof(Complex));
      done += std::uint32_t(n);
      offset += n;
      if (offset == b.values.size()) {
        queue.pop_front();
        offset = 0;
      }
    }
    lock.unlock();
    ready.notify_all();
    return int(count);
  }
  static void event(void* opaque, unsigned what) {
    auto& o = static_cast<State*>(opaque)->owner;
    switch (what) {
    case AIRWOLF_NBIOT_SYNC: ++o.syncs; break;
    case AIRWOLF_NBIOT_CELL: ++o.cells; break;
    case AIRWOLF_NBIOT_CANDIDATE: ++o.candidates; break;
    case AIRWOLF_NBIOT_UNCONFIRMED: ++o.unconfirmed; break;
    case AIRWOLF_NBIOT_SIB1_FAILED: ++o.sib1_failures; break;
    case AIRWOLF_NBIOT_LOST: ++o.lost; break;
    default: break;
    }
  }
  static void found(void* opaque, const airwolf_nbiot_block* b) {
    auto& s = *static_cast<State*>(opaque);
    try {
      s.deliver(*b);
    } catch (...) {
      s.fail();
    }
  }
  void deliver(const airwolf_nbiot_block& b) {
    check();
    NbiotBlock out;
    out.sib1 = b.kind == AIRWOLF_NBIOT_SIB1;
    out.bytes.assign(b.bytes, b.bytes + b.length);
    out.n_id_ncell = b.n_id_ncell;
    out.ports = b.ports;
    out.mode = b.mode;
    out.sfn = b.sfn;
    out.subframe = b.subframe;
    out.combined = b.combined;
    out.cfo_hz = b.cfo_hz;
    out.snr_db = b.snr_db;
    out.rsrp_db = b.rsrp_db;
    out.rsrq_db = b.rsrq_db;
    // Output m reads the input up to sample m * rate / 1.92 MHz, back through
    // both causal filters. Keep that support and align to the decimation cycle.
    const std::uint64_t phase = front.cycle();
    const std::uint64_t support =
        front.support() + std::uint64_t(kChannelTaps - 1) * rate / kRate + rate / kRate;
    auto input_first = b.first_sample * rate / kRate;
    input_first = input_first > support ? input_first - support : 0;
    input_first -= input_first % phase;
    const auto input_end = (b.end_sample * rate + kRate - 1) / kRate;
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (generation != read_generation) return;
      out.first_sample = std::max(input_first, (raw_first + phase - 1) / phase * phase);
      out.end_sample = std::min(input_end, raw_end);
    }
    if (out.end_sample <= out.first_sample) return;
    ++owner.frames;
    emit(std::move(out));
  }

  void consume(const Sample* iq, std::size_t values, std::uint64_t first) {
    check();
    if (values % 2 || (!iq && values))
      throw std::invalid_argument("NB-IoT IQ must contain complete interleaved complex samples");
    if (!values) return;
    const bool gap = first != expected;
    expected = first + values / 2;
    if (gap) raw_first = first;
    raw_end = first + values / 2;
    std::vector<Complex> filtered;
    const auto front_first = front.consume(iq, values, first, filtered);
    Block block = channelize(filtered, front_first);
    std::unique_lock<std::mutex> lock(mutex);
    if (gap) {
      queue.clear();
      offset = 0;
      ++generation;
    }
    if (block.values.empty()) return;
    if (offline) {
      ready.wait(lock, [&] {
        std::size_t unread = 0;
        for (const auto& b : queue) unread += b.values.size();
        return worker_done || ended || unread - offset + block.values.size() <= kQueueLimit;
      });
      if (failure) std::rethrow_exception(failure);
      if (worker_done || ended)
        throw std::runtime_error("NB-IoT decoder stopped before consuming the input");
    } else {
      std::size_t unread = 0;
      for (const auto& b : queue) unread += b.values.size();
      unread -= offset;
      if (unread + block.values.size() > kQueueLimit) {
        owner.dropped_samples += unread * rate / kRate;
        queue.clear();
        offset = 0;
        ++generation;
      }
    }
    queue.push_back(std::move(block));
    lock.unlock();
    ready.notify_all();
  }
  void finish() {
    {
      std::lock_guard<std::mutex> lock(mutex);
      ended = true;
    }
    ready.notify_all();
    if (worker.joinable()) worker.join();
  }
};

NbiotReceiver::NbiotReceiver(std::uint32_t rate, std::int32_t carrier_offset_hz,
                             std::function<void(NbiotBlock)> emit, bool offline,
                             bool precise_input) {
  if (precise_input)
    precise_ =
        std::make_unique<State<float>>(*this, rate, carrier_offset_hz, std::move(emit), offline);
  else
    state_ = std::make_unique<State<std::int8_t>>(*this, rate, carrier_offset_hz, std::move(emit),
                                                  offline);
}
NbiotReceiver::~NbiotReceiver() = default;
void NbiotReceiver::consume(const std::int8_t* iq, std::size_t bytes, std::uint64_t first) {
  if (!state_) throw std::logic_error("NB-IoT input format changed");
  state_->consume(iq, bytes, first);
}
void NbiotReceiver::consume_float(const float* iq, std::size_t count, std::uint64_t first) {
  if (!precise_) throw std::logic_error("NB-IoT input format changed");
  precise_->consume(iq, count, first);
}
void NbiotReceiver::finish() {
  if (state_) {
    state_->finish();
    state_->check();
  }
  if (precise_) {
    precise_->finish();
    precise_->check();
  }
}
} // namespace airwolf
