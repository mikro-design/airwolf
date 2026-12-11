#pragma once
// Frequency-mask trigger: when any spectrum window rises above a mask, keep
// the IQ around it. The spectrum stream checks every FFT window (2048 samples,
// 50% overlap) against the mask as it computes it, the same windows the peak
// display draws, so a burst is located to its first window. Once the
// post-trigger samples have arrived, [window - pre, window + post) is retained
// from the IQ history and written to a file, then the trigger re-arms for
// samples after it.
#include <algorithm>
#include <atomic>
#include <functional>
#include <memory>
#include <thread>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>
namespace airwolf {
struct MaskPoint {
  double hz;
  float db;
};

// "hz:db,hz:db,…": at least two points, frequencies strictly increasing.
inline std::vector<MaskPoint> parse_mask(const std::string& spec) {
  std::vector<MaskPoint> points;
  std::stringstream in(spec);
  std::string item;
  while (std::getline(in, item, ',')) {
    const auto colon = item.find(':');
    if (colon == std::string::npos) throw std::runtime_error("Invalid mask point");
    std::size_t used = 0, used_db = 0;
    double hz = 0, db = 0;
    try {
      hz = std::stod(item.substr(0, colon), &used);
      db = std::stod(item.substr(colon + 1), &used_db);
    } catch (const std::exception&) {
      throw std::runtime_error("Invalid mask point");
    }
    if (used != colon || used_db != item.size() - colon - 1 || !std::isfinite(hz) ||
        !std::isfinite(db) || hz < 0 || hz > 7e9 || db < -200 || db > 50)
      throw std::runtime_error("Invalid mask point");
    if (!points.empty() && hz <= points.back().hz)
      throw std::runtime_error("Mask frequencies must increase");
    points.push_back({hz, static_cast<float>(db)});
    if (points.size() > 1024) throw std::runtime_error("A mask has at most 1024 points");
  }
  if (points.size() < 2) throw std::runtime_error("A mask needs at least two points");
  return points;
}

inline std::string mask_json(const std::string& text) {
  std::ostringstream out;
  out << '"';
  for (const unsigned char c : text) {
    if (c == '"' || c == '\\')
      out << '\\' << c;
    else if (c < 0x20)
      out << "\\u" << std::hex << std::setw(4) << std::setfill('0') << int(c) << std::dec;
    else
      out << c;
  }
  out << '"';
  return out.str();
}

class MaskTrigger {
public:
  struct Violation {
    std::uint64_t first = 0, end = 0;
    double hz = 0;
    float level = 0, mask = 0;
  };
  using Emit = std::function<void(std::string)>;
  // Recordings are written to directory/mask-N.iq by a background thread,
  // one at a time; emit receives each event line when its file is complete.
  // epoch: wall-clock milliseconds of sample 0, for the event's timestamp.
  MaskTrigger(std::vector<MaskPoint> points, std::uint64_t pre, std::uint64_t post,
              std::string directory, Emit emit, std::function<double()> epoch)
      : points_(std::move(points)), pre_(pre), post_(post), directory_(std::move(directory)),
        emit_(std::move(emit)), epoch_(std::move(epoch)) {}
  ~MaskTrigger() { finish(); }
  MaskTrigger(const MaskTrigger&) = delete;
  MaskTrigger& operator=(const MaskTrigger&) = delete;
  void finish() {
    if (writer_.joinable()) writer_.join();
  }
  std::uint64_t triggers() const { return triggers_; }
  bool pending() const { return pending_.has_value(); }
  // The mask level at each bin; NaN outside the mask's frequency span.
  const std::vector<float>& levels(std::size_t n, double center, double rate) {
    if (n != levels_.size() || center != center_ || rate != rate_) {
      levels_.assign(n, NAN);
      center_ = center;
      rate_ = rate;
      for (std::size_t i = 0; i < n; ++i) {
        const double hz = center + (double(i) / double(n) - 0.5) * rate;
        if (hz < points_.front().hz || hz > points_.back().hz) continue;
        const auto upper = std::lower_bound(points_.begin(), points_.end(), hz,
                                            [](const MaskPoint& p, double f) { return p.hz < f; });
        if (upper == points_.begin()) {
          levels_[i] = upper->db;
          continue;
        }
        const auto& b = *upper;
        const auto& a = *(upper - 1);
        levels_[i] = static_cast<float>(a.db + (b.db - a.db) * (hz - a.hz) / (b.hz - a.hz));
      }
    }
    return levels_;
  }
  // Per-bin thresholds in linear power for the spectrum stream's window
  // check (+inf outside the mask), from the same levels.
  const float* thresholds(std::size_t n, double center, double rate) {
    const auto& mask = levels(n, center, rate);
    thresholds_.resize(n);
    for (std::size_t i = 0; i < n; ++i)
      thresholds_[i] = std::isnan(mask[i]) ? INFINITY : std::pow(10.f, mask[i] / 10);
    return thresholds_.data();
  }
  // A window [first, end) whose power at bin exceeded the mask. Ignored while
  // a trigger is pending or before the last recording's end.
  void crossing(std::uint64_t first, std::uint64_t end, int bin, float power) {
    if (pending_ || first < rearm_ || bin < 0 || std::size_t(bin) >= levels_.size()) return;
    const auto n = double(levels_.size());
    pending_ = Violation{first, end, center_ + (double(bin) / n - 0.5) * rate_,
                         10 * std::log10(power + 1e-12f), levels_[bin]};
    ++triggers_;
  }
  // After each block has entered the history: once the post-trigger samples
  // are in, take [first - pre, end + post) (clipped to what the history still
  // holds) and write it in the background. The trigger re-arms for samples
  // after that span.
  template <class History> void poll(std::uint64_t processed, History* history) {
    if (!pending_ || processed < pending_->end + post_) return;
    const auto v = *pending_;
    pending_.reset();
    rearm_ = v.end + post_;
    const auto number = triggers_;
    const double epoch = epoch_();
    std::uint64_t first = 0, end = 0;
    std::shared_ptr<const typename History::Excerpt> excerpt;
    std::string error;
    if (history) {
      if (const auto token =
              history->retain_span(v.first - std::min(v.first, pre_), v.end + post_, first, end))
        excerpt = history->get(token);
    }
    if (!excerpt)
      error =
          "The trigger's samples are no longer held (a gap in reception, or the IQ history is full)";
    else if (writing_.load()) {
      error = "The previous trigger is still being written";
      excerpt.reset();
    }
    auto event = [=](const std::string& path, const std::string& failure) {
      std::ostringstream line;
      line << std::fixed << std::setprecision(1)
           << "{\"version\":1,\"type\":\"mask-trigger\",\"trigger\":" << number
           << ",\"path\":" << mask_json(path) << ",\"firstSample\":" << first
           << ",\"endSample\":" << end << ",\"triggerFirstSample\":" << v.first
           << ",\"triggerEndSample\":" << v.end << ",\"frequencyHz\":" << std::llround(v.hz)
           << ",\"levelDb\":" << v.level << ",\"maskDb\":" << v.mask << ",\"epochMs\":" << epoch
           << ",\"error\":" << mask_json(failure) << "}\n";
      return line.str();
    };
    if (!excerpt) {
      emit_(event("", error));
      return;
    }
    finish();
    writing_.store(true);
    const auto path = directory_ + "/mask-" + std::to_string(number) + ".iq";
    writer_ = std::thread([this, excerpt, path, event] {
      std::string failure;
      try {
        excerpt->save(path);
      } catch (const std::exception& e) {
        failure = e.what();
      }
      writing_.store(false);
      emit_(event(failure.empty() ? path : "", failure));
    });
  }

private:
  std::vector<MaskPoint> points_;
  std::uint64_t pre_, post_, rearm_ = 0, triggers_ = 0;
  std::string directory_;
  Emit emit_;
  std::function<double()> epoch_;
  std::optional<Violation> pending_;
  std::vector<float> levels_, thresholds_;
  double center_ = 0, rate_ = 0;
  std::atomic<bool> writing_{false};
  std::thread writer_;
};
} // namespace airwolf
