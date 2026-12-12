// SPDX-License-Identifier: BSD-3-Clause
#include "receiver.hpp"
#include "bridge.h"
#include "channel.hpp"
#include "front_end.hpp"
#include "band_resampler.hpp"
#include "system_information.h"
#include <array>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <exception>
#include <map>
#include <mutex>
#include <thread>
#include <type_traits>
namespace airwolf {
template <class Sample> struct LteReceiver::State {
  using Complex = std::complex<float>;
  using RawSample = std::conditional_t<std::is_same_v<Sample, float>, std::int16_t, std::int8_t>;
  struct Block {
    std::vector<Complex> values;
    std::uint64_t first;
  };
  LteReceiver& owner;
  std::uint32_t rate;
  std::function<void(LteMib)> emit;
  std::function<void(LteBroadcast)> broadcast;
  std::optional<LteReceiveContext> supplied_context;
  std::vector<RawSample> raw;
  std::uint64_t raw_first = 0, raw_end = 0, last_scan = 0, scan_generation = 0;
  // Only the broadcast worker touches these decoder/deduplication fields.
  // SI and paging streams are deduplicated per cell (PCI).
  std::map<unsigned, std::array<std::uint64_t, 2>> last_broadcast_end;
  std::uint64_t broadcast_generation = 0;
  // One full-band snapshot serves every recently confirmed cell: the IQ is
  // copied once and each cell is decoded from it in turn.
  struct BroadcastJob {
    std::vector<LteReceiveContext> cells;
    std::vector<RawSample> iq;
    std::uint64_t first, end, generation;
  };
  // Cells with a confirmed MIB, by PCI, with the input sample of their latest
  // MIB. Under mutex. Snapshots include the cells seen within one second.
  struct KnownCell {
    LteReceiveContext context;
    std::uint64_t seen = 0;
    unsigned required = 0;
  };
  std::map<unsigned, KnownCell> cells;
  std::deque<BroadcastJob> broadcasts;
  bool scans_done = false;
  std::condition_variable scan_ready;
  std::mutex emit_mutex;
  // Full-band resamplers by cell bandwidth; cells of one band can differ.
  std::map<unsigned, std::unique_ptr<LteBandResampler>> band_resamplers;
  LteFrontEnd front;
  std::uint64_t expected = 0, generation = 0, read_generation = 0;
  bool ended = false, worker_done = false, offline = false;
  std::mutex mutex;
  std::condition_variable ready;
  std::deque<Block> queue;
  std::size_t offset = 0;
  // Callbacks run on the worker under C frames. An exception there must not
  // unwind through C or escape the thread (std::terminate); it is recorded,
  // the worker ends, and the caller's next consume()/finish() rethrows it.
  std::exception_ptr failure;
  void fail() noexcept {
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (!failure) failure = std::current_exception();
      ended = true;
    }
    ready.notify_all();
    scan_ready.notify_all();
  }
  void check() {
    std::lock_guard<std::mutex> lock(mutex);
    if (failure) std::rethrow_exception(failure);
  }
  std::thread worker, broadcast_worker;
  static std::uint32_t valid_rate(std::uint32_t rate) {
    if (rate != 8000000 && rate != 10000000 && rate != 16000000 && rate != 20000000)
      throw std::invalid_argument("LTE requires 8, 10, 16 or 20 MS/s");
    return rate;
  }
  State(LteReceiver& o, std::uint32_t r, std::function<void(LteMib)> e, bool file,
        std::function<void(LteBroadcast)> b, std::optional<LteReceiveContext> context)
      : owner(o), rate(valid_rate(r)), emit(std::move(e)), broadcast(std::move(b)),
        supplied_context(context), front(rate), offline(file) {
    if (!emit) throw std::invalid_argument("LTE MIB callback is required");
    if (context && (context->pci > 503 || !airwolf_lte_si_sample_rate(context->prb) ||
                    (context->ports != 1 && context->ports != 2 && context->ports != 4) ||
                    context->phich_resources > 3 || !std::isfinite(context->cfo_hz) ||
                    std::abs(context->cfo_hz) > 250000))
      throw std::invalid_argument("Invalid LTE receive context");
    // One second of signed8-bit IQ, only when full-band broadcasts are enabled.
    // This covers the bounded narrowband queue and acquisition look-back.
    if (broadcast) raw.resize(static_cast<std::size_t>(rate) * 2);
    if (broadcast) broadcast_worker = std::thread([this] { run_broadcasts(); });
    try {
      worker = std::thread([this] {
        airwolf_lte_search_context hint{};
        if (supplied_context)
          hint = {supplied_context->pci,
                  supplied_context->prb,
                  supplied_context->ports,
                  supplied_context->tdd,
                  supplied_context->extended_cp,
                  supplied_context->phich_extended,
                  supplied_context->phich_resources,
                  supplied_context->cfo_hz};
        airwolf_lte_run(this, read, found, searched, candidate, supplied_context ? &hint : nullptr,
                        !offline);
        try {
          check();
          scan_hinted(true);
        } catch (...) {
          fail();
        }
        {
          std::lock_guard<std::mutex> lock(mutex);
          worker_done = true;
        }
        ready.notify_all();
      });
    } catch (...) {
      {
        std::lock_guard<std::mutex> lock(mutex);
        scans_done = true;
      }
      scan_ready.notify_all();
      if (broadcast_worker.joinable()) broadcast_worker.join();
      throw;
    }
  }
  static void candidate(void* opaque) {
    static_cast<State*>(opaque)->owner.mib_candidates.fetch_add(1, std::memory_order_relaxed);
  }
  static void searched(void* opaque, unsigned count) {
    auto& owner = static_cast<State*>(opaque)->owner;
    owner.searches.fetch_add(1, std::memory_order_relaxed);
    owner.candidates.fetch_add(count, std::memory_order_relaxed);
  }
  static int read(void* opaque, void* destination, std::uint32_t count, std::uint64_t* first) {
    auto& s = *static_cast<State*>(opaque);
    try {
      return read_samples(s, destination, count, first);
    } catch (...) {
      s.fail();
      return 0;
    }
  }
  static int read_samples(State& s, void* destination, std::uint32_t count, std::uint64_t* first) {
    s.scan_hinted(false);
    std::unique_lock<std::mutex> lock(s.mutex);
    if (s.failure) return 0;
    s.ready.wait(lock, [&] {
      std::size_t available = 0;
      for (const auto& b : s.queue) available += b.values.size();
      return s.ended || s.generation != s.read_generation || available >= count + s.offset;
    });
    if (s.generation != s.read_generation) {
      s.read_generation = s.generation;
      return -1;
    }
    std::size_t available = 0;
    for (const auto& b : s.queue) available += b.values.size();
    if (available < count + s.offset) count = static_cast<unsigned>(available - s.offset);
    if (!count) return 0;
    *first = s.queue.front().first + s.offset;
    auto* out = static_cast<unsigned char*>(destination);
    unsigned done = 0;
    while (done < count) {
      auto& b = s.queue.front();
      const auto n = std::min<std::size_t>(count - done, b.values.size() - s.offset);
      // std::complex<float> has an adjacent real/imaginary float representation.
      std::memcpy(out + done * 2 * sizeof(float), b.values.data() + s.offset,
                  n * 2 * sizeof(float));
      done += n;
      s.offset += n;
      if (s.offset == b.values.size()) {
        s.queue.pop_front();
        s.offset = 0;
      }
    }
    s.ready.notify_all();
    return count;
  }
  static void found(void* opaque, const std::uint8_t* bytes, unsigned pci, unsigned prb,
                    unsigned ports, unsigned sfn, unsigned tdd, unsigned extended_cp, float cfo_hz,
                    std::uint64_t first, std::uint64_t end, std::uint64_t anchor_end,
                    float anchor_cfo, const airwolf_lte_quality* quality) {
    auto& s = *static_cast<State*>(opaque);
    try {
      found_mib(s, bytes, pci, prb, ports, sfn, tdd, extended_cp, cfo_hz, first, end, anchor_end,
                anchor_cfo, quality);
    } catch (...) {
      s.fail();
    }
  }
  static void found_mib(State& s, const std::uint8_t* bytes, unsigned pci, unsigned prb,
                        unsigned ports, unsigned sfn, unsigned tdd, unsigned extended_cp,
                        float cfo_hz, std::uint64_t first, std::uint64_t end,
                        std::uint64_t anchor_end, float anchor_cfo,
                        const airwolf_lte_quality* quality) {
    s.check();
    LteMib result{};
    std::memcpy(result.bytes, bytes, 3);
    result.pci = pci;
    result.prb = prb;
    result.ports = ports;
    result.sfn = sfn;
    result.tdd = tdd;
    result.extended_cp = extended_cp;
    result.cfo_hz = cfo_hz;
    if (quality) {
      result.snr_db = quality->snr_db;
      result.rsrp_db = quality->rsrp_db;
      result.rsrq_db = quality->rsrq_db;
    }
    const auto delay = s.front.delay();
    const auto map = [&](std::uint64_t n) {
      const auto sample = n * s.rate / 1920000;
      return sample > delay ? sample - delay : 0;
    };
    // Preserve the actual input support of both causal FIR stages, not only
    // their group-delay-adjusted display times. Align to the rational phase
    // cycle so a selected interval starts with the same decimation phase.
    const std::uint64_t phase = s.front.cycle();
    // A cold synchronizer consumes the acquisition subframe before entering
    // tracking. Retain that preceding 1ms acquisition context as well.
    const auto support = s.front.support() - 1 + s.rate / 1000;
    auto input_first = first * s.rate / 1920000;
    input_first = input_first > support ? input_first - support : 0;
    input_first -= input_first % phase;
    const auto input_end = (end * s.rate + 1919999) / 1920000;
    {
      std::lock_guard<std::mutex> lock(s.mutex);
      if (s.generation != s.read_generation) return;
      result.first_sample = std::max(input_first, (s.raw_first + phase - 1) / phase * phase);
      result.end_sample = std::min(input_end, s.raw_end);
    }
    if (result.end_sample <= result.first_sample) return;
    ++s.owner.frames;
    {
      std::lock_guard<std::mutex> lock(s.emit_mutex);
      s.emit(result);
    }
    const unsigned required = prb <= 25   ? 8000000
                              : prb == 50 ? 10000000
                              : prb == 75 ? 16000000
                                          : 20000000;
    LteReceiveContext context{pci,
                              prb,
                              ports,
                              tdd != 0,
                              extended_cp != 0,
                              ((bytes[0] >> 4) & 1) != 0,
                              unsigned((bytes[0] >> 2) & 3),
                              anchor_cfo};
    unsigned highest = required;
    {
      // Several cells can be followed at once. The rate requirement is the
      // highest of the cells seen in the last second.
      std::lock_guard<std::mutex> lock(s.mutex);
      auto& known = s.cells[pci];
      known.context = context;
      known.seen = result.end_sample;
      known.required = required;
      for (auto it = s.cells.begin(); it != s.cells.end();) {
        if (it->second.seen + s.rate < result.end_sample) {
          it = s.cells.erase(it);
          continue;
        }
        highest = std::max(highest, it->second.required);
        ++it;
      }
    }
    s.owner.required_sample_rate.store(highest, std::memory_order_relaxed);
    s.owner.bandwidth_limited.store(s.rate < highest, std::memory_order_relaxed);
    if (s.broadcast && s.rate >= required && !s.supplied_context) {
      // Once the cell is confirmed, the raw ring still contains the first
      // observation. Preserve that SI schedule origin instead of shifting
      // every snapshot by the confirmation delay.
      s.scan(context, map(anchor_end), false);
    }
  }
  void append_raw(const Sample* iq, std::size_t count, std::uint64_t first) {
    if (first != raw_end) raw_first = raw_end = first;
    if (raw.empty()) {
      raw_end = first + count;
      return;
    }
    const auto capacity = raw.size() / 2;
    std::size_t done = 0;
    while (done < count) {
      const auto at = (first + done) % capacity;
      const auto n = std::min<std::size_t>(count - done, capacity - at);
      if constexpr (std::is_same_v<Sample, float>) {
        // Normalized ADC codes are exact multiples of 1/256 or larger. Store
        // their original precision in 16 bits rather than quadrupling LTE IQ RAM.
        for (std::size_t k = 0; k < n * 2; ++k)
          raw[at * 2 + k] =
              static_cast<std::int16_t>(std::clamp(iq[done * 2 + k] * 256.f, -32768.f, 32767.f));
      } else
        std::copy_n(iq + done * 2, n * 2, raw.data() + at * 2);
      done += n;
    }
    raw_end = first + count;
    if (raw_end - raw_first > capacity) raw_first = raw_end - capacity;
  }
  struct BroadcastContext {
    State& state;
    const LteReceiveContext& cell;
    std::uint64_t first, end, generation;
    unsigned output_rate;
  };
  static void found_broadcast(void* opaque, const airwolf_lte_si_block* block) {
    auto& context = *static_cast<BroadcastContext*>(opaque);
    try {
      found_si(context, block);
    } catch (...) {
      context.state.fail();
    }
  }
  static void found_si(BroadcastContext& context, const airwolf_lte_si_block* block) {
    auto& s = context.state;
    const auto map = [&](std::uint64_t n) {
      return context.first + n * s.rate / context.output_rate;
    };
    const auto transport_end = map(block->end_sample);
    {
      std::lock_guard<std::mutex> lock(s.mutex);
      if (s.failure || s.generation != context.generation) return;
    }
    // Overlapping snapshots can locate the same subframe a few samples apart.
    // Distinct transport subframes are at least1ms apart; a half-ms guard
    // removes those duplicates without suppressing adjacent scheduled SI.
    const unsigned stream = block->rnti == 65534;
    auto& last = s.last_broadcast_end[context.cell.pci][stream];
    if (last && transport_end <= last + s.rate / 2000) return;
    LteBroadcast result;
    result.bytes.assign(block->bytes, block->bytes + block->length);
    result.pci = context.cell.pci;
    result.prb = context.cell.prb;
    result.ports = context.cell.ports;
    result.sfn = block->sfn;
    result.subframe = block->subframe;
    result.mcs = block->mcs;
    result.rv = block->rv;
    result.tdd = context.cell.tdd;
    result.paging = stream != 0;
    result.transport_first_sample = map(block->first_sample);
    result.transport_end_sample = transport_end;
    result.first_sample = context.first;
    result.end_sample = context.end;
    result.extended_cp = context.cell.extended_cp;
    result.cfo_hz = context.cell.cfo_hz;
    result.snr_db = block->snr_db;
    result.rsrp_db = block->rsrp_db;
    result.rsrq_db = block->rsrq_db;
    result.phich_extended = context.cell.phich_extended;
    result.phich_resources = context.cell.phich_resources;
    last = transport_end;
    if (result.paging)
      ++s.owner.paging_frames;
    else
      ++s.owner.broadcast_frames;
    ++s.owner.frames;
    std::lock_guard<std::mutex> lock(s.emit_mutex);
    s.broadcast(std::move(result));
  }
  void scan_hinted(bool final) {
    if (!broadcast || !supplied_context) return;
    const auto& context = *supplied_context;
    const unsigned required = context.prb <= 25   ? 8000000
                              : context.prb == 50 ? 10000000
                              : context.prb == 75 ? 16000000
                                                  : 20000000;
    owner.required_sample_rate.store(required, std::memory_order_relaxed);
    owner.bandwidth_limited.store(rate < required, std::memory_order_relaxed);
    if (rate < required) return;
    do {
      std::uint64_t end = 0;
      {
        std::lock_guard<std::mutex> lock(mutex);
        if (scan_generation != generation) {
          scan_generation = generation;
          last_scan = 0;
        }
        const auto target = last_scan ? last_scan + rate / 5 : raw_first + rate * 240ULL / 1000;
        if (raw_end <= last_scan || (!final && raw_end < target)) return;
        end = std::min<std::uint64_t>(raw_end, target);
      }
      const auto before = last_scan;
      scan(context, end, true);
      if (before == last_scan) return;
    } while (final);
  }
  void scan(const LteReceiveContext& cell, std::uint64_t cutoff, bool exact) {
    std::vector<RawSample> iq;
    std::uint64_t first = 0, end = 0, current_generation = 0;
    {
      std::unique_lock<std::mutex> lock(mutex);
      current_generation = generation;
      if (scan_generation != generation) {
        scan_generation = generation;
        last_scan = 0;
      }
      if (last_scan && (exact ? cutoff <= last_scan : cutoff < last_scan + rate / 5)) return;
      // Forty milliseconds of overlap preserves acquisition context while
      // bounding full-band work to five snapshots per second of RF time.
      end = std::min(raw_end, cutoff + (exact ? 0 : rate / 100));
      first = end > rate * 240ULL / 1000 ? end - rate * 240ULL / 1000 : 0;
      first = std::max(first, raw_first);
      if (end <= first || end - first < rate / 10) return;
      iq.resize(static_cast<std::size_t>(end - first) * 2);
      const auto capacity = raw.size() / 2;
      const auto at = first % capacity;
      const auto n = std::min<std::uint64_t>(end - first, capacity - at);
      std::copy_n(raw.data() + at * 2, n * 2, iq.data());
      std::copy_n(raw.data(), (end - first - n) * 2, iq.data() + n * 2);
      last_scan = cutoff;
      // Live synchronization never waits for PDSCH work. Two pending snapshots
      // (19.2 MB for ci8 or 38.4 MB for ci16 at 20 MS/s) plus one executing snapshot bound memory.
      // File replay applies backpressure so it retains every scheduled scan.
      if (offline) scan_ready.wait(lock, [&] { return failure || broadcasts.size() < 2; });
      if (failure) std::rethrow_exception(failure);
      if (broadcasts.size() == 2) {
        broadcasts.pop_front();
        ++owner.broadcast_queue_drops;
      }
      // The triggering cell first, then other cells confirmed within one
      // second whose bandwidth this sample rate covers.
      std::vector<LteReceiveContext> job_cells{cell};
      if (!exact)
        for (const auto& [pci, known] : cells)
          if (pci != cell.pci && known.required <= rate && known.seen + rate >= end)
            job_cells.push_back(known.context);
      broadcasts.push_back({std::move(job_cells), std::move(iq), first, end, current_generation});
    }
    scan_ready.notify_one();
  }
  void run_broadcasts() {
    try {
      for (;;) {
        BroadcastJob job;
        {
          std::unique_lock<std::mutex> lock(mutex);
          scan_ready.wait(lock, [&] { return failure || scans_done || !broadcasts.empty(); });
          if (failure || (scans_done && broadcasts.empty())) return;
          job = std::move(broadcasts.front());
          broadcasts.pop_front();
          scan_ready.notify_all();
          if (job.generation != generation) continue;
        }
        if (broadcast_generation != job.generation) {
          broadcast_generation = job.generation;
          last_broadcast_end.clear();
        }
        for (const auto& cell : job.cells) decode_broadcast(job, cell);
      }
    } catch (...) {
      fail();
    }
  }
  void decode_broadcast(const BroadcastJob& job, const LteReceiveContext& cell) {
    auto& band_resampler = band_resamplers[cell.prb];
    if (!band_resampler)
      band_resampler =
          std::make_unique<LteBandResampler>(rate, airwolf_lte_si_sample_rate(cell.prb), cell.prb);
    LteBandResampler::BasicReader<RawSample> samples(*band_resampler, job.iq.data(),
                                                     job.iq.size() / 2);
    airwolf_lte_si_cell config{};
    config.pci = cell.pci;
    config.prb = cell.prb;
    config.ports = cell.ports;
    config.tdd = cell.tdd;
    config.extended_cp = cell.extended_cp;
    config.cfo_hz = cell.cfo_hz;
    config.phich_extended = cell.phich_extended;
    config.phich_resources = cell.phich_resources;
    BroadcastContext context{*this,   cell,           job.first,
                             job.end, job.generation, band_resampler->output_rate()};
    airwolf_lte_si_stats stats{};
    ++owner.broadcast_attempts;
    const auto read = [](void* input, void* output, unsigned count) -> int {
      try {
        return static_cast<LteBandResampler::BasicReader<RawSample>*>(input)->read(
                   static_cast<std::complex<float>*>(output), count)
                   ? static_cast<int>(count)
                   : -1;
      } catch (const std::exception&) {
        return -1;
      }
    };
    airwolf_lte_decode_si_stream(read, &samples, samples.length(), &config, found_broadcast,
                                 &context, &stats);
    owner.broadcast_crc_failures.fetch_add(stats.crc_failures, std::memory_order_relaxed);
    owner.broadcast_invalid_blocks.fetch_add(stats.invalid_blocks, std::memory_order_relaxed);
  }
  void consume(const Sample* iq, std::size_t bytes, std::uint64_t first) {
    check();
    if (bytes % 2 || (!iq && bytes))
      throw std::invalid_argument("LTE IQ must contain complete interleaved complex samples");
    if (!bytes) return;
    const bool gap = first != expected;
    {
      std::lock_guard<std::mutex> lock(mutex);
      // A gap or retune ends every followed cell.
      if (gap) {
        queue.clear();
        offset = 0;
        ++generation;
        raw_first = raw_end = first;
        cells.clear();
      }
      append_raw(iq, bytes / 2, first);
    }
    expected = first + bytes / 2;
    Block block;
    block.first = front.consume(iq, bytes, first, block.values);
    {
      std::unique_lock<std::mutex> lock(mutex);
      // File replay can wait for the decoder; live USB must keep its bounded,
      // drop-counting behavior. No rate-dependent sleeps or silent offline loss.
      if (offline) {
        ready.wait(lock, [&] {
          std::uint64_t unread = 0;
          for (const auto& b : queue) unread += b.values.size();
          unread -= offset;
          return worker_done || ended ||
                 (queue.size() < 128 && unread + block.values.size() <= 960000);
        });
        if (failure) std::rethrow_exception(failure);
        if (worker_done || ended)
          throw std::runtime_error("LTE decoder stopped before consuming the IQ selection");
      }
      std::uint64_t unread = 0;
      for (const auto& b : queue) unread += b.values.size();
      unread -= offset;
      // Bound by RF time as well as block count. Tiny USB/file chunks must not
      // accidentally turn this into a few milliseconds of buffering.
      if (queue.size() >= 128 || unread + block.values.size() > 960000) {
        owner.dropped_samples += unread * rate / 1920000;
        queue.clear();
        offset = 0;
        ++generation;
      }
      if (!block.values.empty()) {
        if (!queue.empty() && queue.back().values.size() + block.values.size() <= 19200 &&
            queue.back().first + queue.back().values.size() == block.first)
          queue.back().values.insert(queue.back().values.end(), block.values.begin(),
                                     block.values.end());
        else
          queue.push_back(std::move(block));
      }
    }
    ready.notify_one();
  }
  void finish() {
    {
      std::lock_guard<std::mutex> lock(mutex);
      ended = true;
    }
    ready.notify_all();
    if (worker.joinable()) worker.join();
    {
      std::lock_guard<std::mutex> lock(mutex);
      scans_done = true;
    }
    scan_ready.notify_all();
    if (broadcast_worker.joinable()) broadcast_worker.join();
  }
};
LteReceiver::LteReceiver(std::uint32_t rate, std::function<void(LteMib)> emit, bool offline,
                         std::function<void(LteBroadcast)> broadcast,
                         std::optional<LteReceiveContext> context, bool precise_input) {
  if (precise_input)
    precise_ = std::make_unique<State<float>>(*this, rate, std::move(emit), offline,
                                              std::move(broadcast), context);
  else
    state_ = std::make_unique<State<std::int8_t>>(*this, rate, std::move(emit), offline,
                                                  std::move(broadcast), context);
}
LteReceiver::~LteReceiver() {
  if (state_) state_->finish();
  if (precise_) precise_->finish();
}
void LteReceiver::consume(const std::int8_t* iq, std::size_t bytes, std::uint64_t first) {
  if (!state_) throw std::logic_error("LTE input format changed");
  state_->consume(iq, bytes, first);
}
void LteReceiver::consume_float(const float* iq, std::size_t count, std::uint64_t first) {
  if (!precise_) throw std::logic_error("LTE input format changed");
  precise_->consume(iq, count, first);
}
void LteReceiver::finish() {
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
