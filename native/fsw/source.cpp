// SPDX-License-Identifier: BSD-3-Clause
// R&S FSW signal analyzer as an IQ source, over SCPI on its LAN raw socket
// (port 5025). The FSW captures to its own memory and the host fetches each
// capture, so reception comes in bursts: every capture is continuous, and
// the time between captures is reported as gap samples, never spliced.
//
// The receiver works in a channel of its own ("Airwolf", an I/Q Analyzer
// channel) so the user's measurement channels and their settings are left
// alone. On exit it selects the channel that was active before, deletes its
// own, and returns the front panel to local control.
#include "../iio/source.hpp"
#include <algorithm>
#include <atomic>
#include <cctype>
#include <cerrno>
#include <cstdlib>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <tuple>
#include <utility>
#include <vector>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#endif
namespace airwolf::iio {
namespace {
using Clock = std::chrono::steady_clock;
#ifdef _WIN32
using Socket = SOCKET;
constexpr Socket invalid_socket = INVALID_SOCKET;
void close_socket(Socket s) { closesocket(s); }
struct Winsock {
  Winsock() {
    WSADATA data;
    if (WSAStartup(MAKEWORD(2, 2), &data)) throw std::runtime_error("Windows sockets unavailable");
  }
  ~Winsock() { WSACleanup(); }
};
#else
using Socket = int;
constexpr Socket invalid_socket = -1;
void close_socket(Socket s) { ::close(s); }
#endif
constexpr const char* channel_name = "Airwolf";
// VXI-11 device clear (ONC RPC over TCP, portmapper on port 111): the one way
// to free an FSW whose command queue is stuck behind a query that never
// completes, for instance on a connection that closed while it waited.
void device_clear(const std::string& host);
// One SCPI connection: newline-terminated commands, line replies and IEEE
// 488.2 definite-length binary blocks (#<digits><length><bytes>).
class Link {
  Socket socket_ = invalid_socket;
  std::vector<char> buffer_;
  std::size_t begin_ = 0, end_ = 0;
  std::atomic<bool> closed_{false};
  void fill() {
    if (begin_ == end_) begin_ = end_ = 0;
    if (end_ == buffer_.size()) {
      if (begin_) {
        std::memmove(buffer_.data(), buffer_.data() + begin_, end_ - begin_);
        end_ -= begin_;
        begin_ = 0;
      } else
        buffer_.resize(buffer_.size() * 2);
    }
    const auto got = ::recv(socket_, buffer_.data() + end_, int(buffer_.size() - end_), 0);
    if (got == 0 || closed_.load()) throw std::runtime_error("FSW closed the connection");
    if (got < 0) throw std::runtime_error("FSW did not answer in time");
    end_ += std::size_t(got);
  }

public:
  Link(const std::string& host, const std::string& port, int timeout_ms) : buffer_(1 << 16) {
    addrinfo hints{};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* found = nullptr;
    if (getaddrinfo(host.c_str(), port.c_str(), &hints, &found) || !found)
      throw std::runtime_error("Cannot resolve FSW host " + host);
    std::string failure = "Cannot reach the FSW at " + host + ":" + port;
    for (auto* a = found; a && socket_ == invalid_socket; a = a->ai_next) {
      Socket s = ::socket(a->ai_family, a->ai_socktype, a->ai_protocol);
      if (s == invalid_socket) continue;
      // Connect without blocking, so an unreachable host fails within the timeout.
#ifdef _WIN32
      u_long on = 1;
      ioctlsocket(s, FIONBIO, &on);
      const bool pending =
          ::connect(s, a->ai_addr, int(a->ai_addrlen)) != 0 && WSAGetLastError() == WSAEWOULDBLOCK;
      fd_set write;
      FD_ZERO(&write);
      FD_SET(s, &write);
      timeval limit{timeout_ms / 1000, (timeout_ms % 1000) * 1000};
      bool connected = !pending || select(0, nullptr, &write, nullptr, &limit) == 1;
      int error = 0;
      int length = sizeof(error);
      if (connected && pending) {
        getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&error), &length);
        connected = !error;
      }
      u_long off = 0;
      ioctlsocket(s, FIONBIO, &off);
#else
      const int flags = fcntl(s, F_GETFL, 0);
      fcntl(s, F_SETFL, flags | O_NONBLOCK);
      const int started = ::connect(s, a->ai_addr, a->ai_addrlen);
      bool connected = started == 0;
      if (started != 0 && errno == EINPROGRESS) {
        pollfd fd{s, POLLOUT, 0};
        if (::poll(&fd, 1, timeout_ms) == 1) {
          int error = 0;
          socklen_t length = sizeof(error);
          getsockopt(s, SOL_SOCKET, SO_ERROR, &error, &length);
          connected = !error;
        }
      }
      fcntl(s, F_SETFL, flags);
#endif
      if (connected)
        socket_ = s;
      else
        close_socket(s);
    }
    freeaddrinfo(found);
    if (socket_ == invalid_socket) throw std::runtime_error(failure);
    int on = 1;
    setsockopt(socket_, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&on), sizeof(on));
    int size = 8 << 20;
    setsockopt(socket_, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&size), sizeof(size));
#ifndef _WIN32
    on = 1;
#ifdef SO_NOSIGPIPE
    setsockopt(socket_, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
#endif
    timeout(timeout_ms);
  }
  ~Link() { close_socket(socket_); }
  Link(const Link&) = delete;
  Link& operator=(const Link&) = delete;
  void timeout(int ms) {
#ifdef _WIN32
    DWORD value = DWORD(ms);
#else
    timeval value{ms / 1000, (ms % 1000) * 1000};
#endif
    setsockopt(socket_, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&value),
               sizeof(value));
  }
  void send(const std::string& command) {
    const auto line = command + "\n";
    std::size_t sent = 0;
    while (sent < line.size()) {
#if defined(MSG_NOSIGNAL)
      const auto n = ::send(socket_, line.data() + sent, int(line.size() - sent), MSG_NOSIGNAL);
#else
      const auto n = ::send(socket_, line.data() + sent, int(line.size() - sent), 0);
#endif
      if (n <= 0) throw std::runtime_error("FSW connection lost");
      sent += std::size_t(n);
    }
  }
  std::string line() {
    for (;;) {
      const auto* start = buffer_.data() + begin_;
      const auto* found = static_cast<const char*>(std::memchr(start, '\n', end_ - begin_));
      if (found) {
        std::string out(start, found);
        begin_ += std::size_t(found - start) + 1;
        if (!out.empty() && out.back() == '\r') out.pop_back();
        return out;
      }
      if (end_ - begin_ > 65536) throw std::runtime_error("FSW reply too long");
      fill();
    }
  }
  std::string query(const std::string& command) {
    send(command);
    return line();
  }
  // Reads a definite-length block of exactly `expected` bytes into out.
  void block(std::vector<unsigned char>& out, std::size_t expected) {
    auto byte = [&] {
      while (begin_ == end_) fill();
      return buffer_[begin_++];
    };
    if (byte() != '#') throw std::runtime_error("FSW sent no IQ data block");
    const int digits = byte() - '0';
    if (digits < 1 || digits > 9) throw std::runtime_error("FSW sent an indefinite IQ block");
    std::size_t length = 0;
    for (int n = 0; n < digits; ++n) {
      const char c = byte();
      if (c < '0' || c > '9') throw std::runtime_error("Invalid FSW block length");
      length = length * 10 + std::size_t(c - '0');
    }
    if (length != expected)
      throw std::runtime_error("FSW sent " + std::to_string(length) + " IQ bytes, expected " +
                               std::to_string(expected));
    out.resize(length);
    std::size_t have = std::min(length, end_ - begin_);
    std::memcpy(out.data(), buffer_.data() + begin_, have);
    begin_ += have;
    while (have < length) {
      const auto got = ::recv(socket_, reinterpret_cast<char*>(out.data()) + have,
                              int(std::min<std::size_t>(length - have, 1 << 24)), 0);
      if (got == 0 || closed_.load()) throw std::runtime_error("FSW closed the connection");
      if (got < 0) throw std::runtime_error("FSW IQ transfer timed out");
      have += std::size_t(got);
    }
    if (line().size()) throw std::runtime_error("Unexpected data after the FSW IQ block");
  }
  // Unblocks a pending read from another thread.
  void close() noexcept {
    closed_.store(true);
#ifdef _WIN32
    shutdown(socket_, SD_BOTH);
#else
    shutdown(socket_, SHUT_RDWR);
#endif
  }
  bool closed() const noexcept { return closed_.load(); }
  Socket handle() const noexcept { return socket_; }
};
std::pair<std::string, std::string> endpoint(const std::string& uri) {
  if (uri.empty() || uri.size() > 255)
    throw std::runtime_error("Enter the FSW host name or IP address");
  if (uri.front() == '[') {
    const auto close = uri.find(']');
    if (close == std::string::npos) throw std::runtime_error("Invalid FSW address");
    return {uri.substr(1, close - 1),
            close + 1 < uri.size() && uri[close + 1] == ':' ? uri.substr(close + 2) : "5025"};
  }
  const auto colon = uri.find(':');
  if (colon != std::string::npos && uri.find(':', colon + 1) == std::string::npos)
    return {uri.substr(0, colon), uri.substr(colon + 1)};
  return {uri, "5025"};
}
std::string quoted(const std::string& name) { return "'" + name + "'"; }
// INST:LIST? answers 'type','name',... pairs.
std::vector<std::pair<std::string, std::string>> channels(const std::string& reply) {
  std::vector<std::string> items;
  std::size_t at = 0;
  while ((at = reply.find('\'', at)) != std::string::npos) {
    const auto end = reply.find('\'', at + 1);
    if (end == std::string::npos) break;
    items.push_back(reply.substr(at + 1, end - at - 1));
    at = end + 1;
  }
  std::vector<std::pair<std::string, std::string>> out;
  for (std::size_t n = 0; n + 1 < items.size(); n += 2) out.emplace_back(items[n], items[n + 1]);
  return out;
}
std::string upper(std::string s) {
  for (auto& c : s) c = char(std::toupper(static_cast<unsigned char>(c)));
  return s;
}
// One fetch: 1 Mi complex samples (8 MiB as REAL,32). A capture is fetched
// in pieces so a long recording never needs its full size in host memory.
constexpr std::uint64_t fetch_samples = 1 << 20;
} // namespace
struct Source::State {
  std::string uri, host, port, idn, options, previous;
  std::unique_ptr<Link> link;
  bool channel = false;
  // The type of the receiver's own channel: IQ (captures) or SAN (sweeps).
  std::string channel_type;
  Config config;
  double scale = 1;
  std::uint64_t capture = 0, fetched = 0, first = 0, next = 0;
  bool started = false;
  Clock::time_point origin;
  std::vector<unsigned char> raw;
  std::atomic<bool> cancelled{false};
#ifdef _WIN32
  Winsock winsock;
#endif
  void check(const std::string& action) {
    const auto errors = link->query("SYST:ERR:ALL?");
    if (errors.rfind("0,", 0) != 0)
      throw std::runtime_error("FSW refused " + action + ": " + errors);
  }
  // Selects the receiver's own channel of the given type (IQ: I/Q Analyzer,
  // SAN: Spectrum), creating it once, and remembers which channel to return
  // to.
  void own_channel(const std::string& type = "IQ") {
    if (channel && channel_type == type) return;
    const auto list = channels(link->query("INST:LIST?"));
    if (!channel) {
      const auto active = upper(link->query("INST?"));
      // INST? names the active channel's type in short form (SAN for
      // SANALYZER); return to the first channel of that type.
      for (const auto& c : list)
        if (c.second != channel_name && upper(c.first).rfind(active, 0) == 0) {
          previous = c.second;
          break;
        }
    }
    const auto ours = std::find_if(list.begin(), list.end(),
                                   [](const auto& c) { return c.second == channel_name; });
    // A channel of ours of the other type (left by an earlier session, or
    // this one's captures before a sweep) is replaced.
    if (ours != list.end() && upper(ours->first).rfind(type, 0) != 0) {
      if (!previous.empty()) link->send("INST:SEL " + quoted(previous));
      link->send(std::string("INST:DEL ") + quoted(channel_name));
    }
    if (ours == list.end() || upper(ours->first).rfind(type, 0) != 0)
      link->send("INST:CRE " + type + "," + quoted(channel_name));
    link->send("INST:SEL " + quoted(channel_name));
    channel = true;
    channel_type = type;
    check(type == "IQ" ? "an I/Q Analyzer channel" : "a Spectrum channel");
  }
  void restore() noexcept {
    for (int attempt = 0; attempt < 2; ++attempt) try {
        // A cancelled read leaves the connection mid-transfer: use a new one.
        if (attempt || !link || link->closed()) {
          link.reset();
          link = std::make_unique<Link>(host, port, 5000);
        }
        link->timeout(5000);
        if (channel) {
          link->send("ABOR"); // a capture may still wait for its trigger
          if (!previous.empty()) link->send("INST:SEL " + quoted(previous));
          link->send(std::string("INST:DEL ") + quoted(channel_name));
          channel = false;
        }
        link->query("*OPC?");
        link->send("@LOC");
        link->query("*OPC?");
        return;
      } catch (...) {
        // No answer: free the analyzer's command queue, then try once more.
        if (attempt == 0) try {
            link.reset();
            device_clear(host);
          } catch (...) {}
      }
  }
};
Source::Source(const std::string& uri) : state_(std::make_unique<State>()) {
  auto& s = *state_;
  s.uri = uri;
  std::tie(s.host, s.port) = endpoint(uri);
  s.link = std::make_unique<Link>(s.host, s.port, 5000);
  try {
    s.idn = s.link->query("*IDN?");
  } catch (const std::exception&) {
    // Connected but no answer: another client may have left the analyzer
    // waiting on a query. Clear it and ask once more.
    s.link.reset();
    device_clear(s.host);
    s.link = std::make_unique<Link>(s.host, s.port, 5000);
    s.idn = s.link->query("*IDN?");
  }
  if (s.idn.rfind("Rohde&Schwarz,FSW", 0) != 0) {
    s.restore();
    throw std::runtime_error("Not an R&S FSW: " + s.idn);
  }
  s.options = s.link->query("*OPT?");
  while (!s.options.empty() && s.options.back() == ',') s.options.pop_back();
}
Source::~Source() { state_->restore(); }
std::vector<std::pair<std::string, std::string>> Source::discover() { return {}; }
const char* Source::name() { return "FSW"; }
// Decoders take at most 20 MS/s; recordings may use the analyzer's wider
// bandwidths, which its options set (it refuses a rate it cannot capture).
std::uint64_t Source::max_sample_rate() { return 4000000000ULL; }
DeviceInfo Source::info() const {
  const auto& s = *state_;
  DeviceInfo info;
  info.uri = s.uri;
  // *IDN?: Rohde&Schwarz,FSW-43,1331.5003K43/102323,6.20SP1
  std::vector<std::string> field;
  std::stringstream in(s.idn);
  std::string item;
  while (std::getline(in, item, ',')) field.push_back(item);
  const auto model = field.size() > 1 ? field[1] : "FSW",
             serial = field.size() > 2 ? field[2].substr(field[2].find('/') + 1) : "";
  info.serial = serial;
  info.description = "R&S " + model + (serial.empty() ? "" : " · serial " + serial) +
                     (field.size() > 3 ? " · firmware " + field[3] : "") + " · options " +
                     s.options;
  // The model number is the top frequency in GHz (FSW-43: 43.5 GHz).
  const auto dash = model.find('-');
  const auto ghz = dash == std::string::npos ? 0 : std::atoi(model.c_str() + dash + 1);
  info.frequency_range =
      ghz ? "2 Hz – " + std::string(ghz == 43 ? "43.5" : std::to_string(ghz)) + " GHz"
          : "See the analyzer's data sheet";
  info.rate_range = "Up to 20 MS/s for decoding";
  info.gain_range = "Reference level -130 to +30 dBm";
  info.bandwidth_range = "Set by the sample rate";
  info.receive_channels = 1;
  info.format = {16, 16, 0, true, false};
  return info;
}
Config Source::configure(const Config& request) {
  auto& s = *state_;
  s.own_channel("IQ");
  auto& link = *s.link;
  const auto rate = request.sample_rate;
  // 50 ms per capture unless asked otherwise: long enough for a Wi-Fi or BLE
  // frame, short enough to refresh the display about ten times a second.
  const std::uint64_t length =
      std::max<std::uint64_t>(65536, request.capture_samples ? request.capture_samples : rate / 20);
  std::ostringstream c;
  c.precision(15);
  link.send("INIT:CONT OFF");
  link.send("INP:ATT:AUTO ON");
  c << "FREQ:CENT " << request.frequency;
  link.send(c.str());
  c.str("");
  c << "DISP:TRAC:Y:SCAL:RLEV " << request.reference_level_dbm;
  link.send(c.str());
  c.str("");
  c << "TRAC:IQ:SRAT " << rate;
  link.send(c.str());
  c.str("");
  c << "TRAC:IQ:RLEN " << length;
  link.send(c.str());
  c.str("");
  if (std::isnan(request.trigger_level_dbm))
    link.send("TRIG:SOUR IMM");
  else {
    // IF power trigger with 10% of the capture (at most 50 us) before it,
    // so a frame's first preamble symbols are kept.
    link.send("TRIG:SOUR IFP");
    c << "TRIG:LEV:IFP " << request.trigger_level_dbm;
    link.send(c.str());
    c.str("");
    c << "TRIG:HOLD " << -std::min(50e-6, 0.1 * double(length) / rate);
    link.send(c.str());
    c.str("");
  }
  link.send("TRAC:IQ:DATA:FORM IQP");
  // REAL,32, not REAL,16: the FSW's 16-bit floats flush values below about
  // 6e-5 V (every binary16 subnormal) to zero, which erases the noise floor
  // and any signal weaker than roughly -76 dBm.
  link.send("FORM REAL,32");
  s.check("the receiver settings");
  auto actual = request;
  actual.frequency = std::uint64_t(std::llround(std::stod(link.query("FREQ:CENT?"))));
  actual.sample_rate = std::uint32_t(std::llround(std::stod(link.query("TRAC:IQ:SRAT?"))));
  actual.reference_level_dbm = std::stod(link.query("DISP:TRAC:Y:SCAL:RLEV?"));
  actual.capture_samples = std::stoull(link.query("TRAC:IQ:RLEN?"));
  if (actual.capture_samples != length)
    throw std::runtime_error("FSW cannot capture " + std::to_string(length) + " samples at once");
  // IQ values are volts at 50 ohms: a tone at the reference level has
  // |I+jQ| = sqrt(50 * P). That amplitude is full scale, so 0 dBFS is the
  // reference level (checked against the FSW's -30 dBm calibration tone).
  s.scale = 32767 / std::sqrt(50 * std::pow(10.0, actual.reference_level_dbm / 10) / 1000);
  s.config = actual;
  s.capture = actual.capture_samples;
  s.fetched = s.capture;
  return actual;
}
void Source::start() {}
void Source::stop() noexcept {}
Config Source::tune(std::uint64_t frequency) {
  auto request = state_->config;
  request.frequency = frequency;
  return configure(request);
}
void Source::read(Block& block) {
  auto& s = *state_;
  if (s.cancelled.load()) throw std::runtime_error("FSW receiver stopped");
  const double rate = s.config.sample_rate;
  if (s.fetched == s.capture) {
    // A new capture starts where the clock says it does: the time spent
    // fetching the previous one is a gap, and sample numbers stay on one
    // timeline with the analyzer's real capture times.
    const auto now = Clock::now();
    if (!s.started) {
      s.started = true;
      s.origin = now;
    }
    const auto at = std::uint64_t(std::chrono::duration<double>(now - s.origin).count() * rate);
    s.first = std::max(at, s.next);
    // Poll for completion instead of waiting on *OPC?: a pending query
    // blocks the analyzer for every client until it completes, and a
    // triggered capture may wait indefinitely. Polling keeps it responsive
    // and lets a stop abort the capture.
    s.link->timeout(10000);
    s.link->query("*ESR?"); // clears a completion left from earlier commands
    s.link->send("INIT;*OPC");
    for (;;) {
      if (std::stoi(s.link->query("*ESR?")) & 1) break;
      if (s.cancelled.load()) {
        s.link->send("ABOR");
        throw std::runtime_error("FSW receiver stopped");
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    if (!std::isnan(s.config.trigger_level_dbm)) {
      // A triggered capture ended just now: place it on the timeline there.
      const auto end =
          std::uint64_t(std::chrono::duration<double>(Clock::now() - s.origin).count() * rate);
      s.first = std::max(end > s.capture ? end - s.capture : 0, s.next);
    }
    s.fetched = 0;
  }
  const auto count = std::min(fetch_samples, s.capture - s.fetched);
  s.link->send("TRAC:IQ:DATA:MEM? " + std::to_string(s.fetched) + "," + std::to_string(count));
  s.link->block(s.raw, std::size_t(count * 8));
  block.iq.resize(std::size_t(count * 2));
  for (std::size_t n = 0; n < count * 2; ++n) {
    // Little-endian IEEE 754 binary32, the FSW's byte order for REAL,32.
    const std::uint32_t bits = std::uint32_t(s.raw[4 * n]) | std::uint32_t(s.raw[4 * n + 1]) << 8 |
                               std::uint32_t(s.raw[4 * n + 2]) << 16 |
                               std::uint32_t(s.raw[4 * n + 3]) << 24;
    float value;
    std::memcpy(&value, &bits, 4);
    const double v = double(value) * s.scale;
    block.iq[n] = std::isnan(v) ? 0 : std::int16_t(std::lround(std::clamp(v, -32768.0, 32767.0)));
  }
  block.first_sample = s.first + s.fetched;
  block.valid_bits = 16;
  block.gap_before = s.fetched ? 0 : s.first - s.next;
  s.fetched += count;
  s.next = s.first + s.fetched;
}
void Source::cancel() noexcept {
  state_->cancelled.store(true);
  if (state_->link) state_->link->close();
}
bool Source::analyzer() { return true; }
AnalyzerTrace Source::analyzer_sweep(double first_hz, double last_hz, std::size_t points,
                                     double rbw_hz, double reference_dbm) {
  auto& s = *state_;
  if (s.cancelled.load()) throw std::runtime_error("FSW receiver stopped");
  if (points < 2 || points > 100001 || !(last_hz > first_hz))
    throw std::runtime_error("Invalid FSW sweep");
  s.own_channel("SAN");
  auto& link = *s.link;
  std::ostringstream c;
  c.precision(15);
  auto set = [&](const std::string& head, double value) {
    c.str("");
    c << head << ' ' << value;
    link.send(c.str());
  };
  // Single sweeps; positive peak (trace 1) shows bursts, RMS (trace 2) the
  // average power and noise floor, both per resolution bandwidth.
  link.send("INIT:CONT OFF");
  link.send("INP:ATT:AUTO ON");
  set("DISP:TRAC:Y:SCAL:RLEV", reference_dbm);
  set("FREQ:STAR", first_hz);
  set("FREQ:STOP", last_hz);
  set("SWE:POIN", double(points));
  set("BAND", rbw_hz);
  link.send("BAND:VID:AUTO ON");
  link.send("SWE:TIME:AUTO ON");
  link.send("DISP:TRAC1:MODE WRIT");
  link.send("DET1 POS");
  link.send("DISP:TRAC2 ON");
  link.send("DISP:TRAC2:MODE WRIT");
  link.send("DET2 RMS");
  link.send("FORM REAL,32");
  s.check("the sweep settings");
  AnalyzerTrace trace;
  trace.first_hz = std::stod(link.query("FREQ:STAR?"));
  trace.last_hz = std::stod(link.query("FREQ:STOP?"));
  trace.rbw_hz = std::stod(link.query("BAND?"));
  const auto reference = std::stod(link.query("DISP:TRAC:Y:SCAL:RLEV?"));
  if (std::stoull(link.query("SWE:POIN?")) != points || std::abs(trace.first_hz - first_hz) > 1 ||
      std::abs(trace.last_hz - last_hz) > 1)
    throw std::runtime_error("The FSW did not accept the sweep span or points");
  // Poll for completion, as for captures: a stop aborts the sweep.
  link.timeout(10000);
  link.query("*ESR?");
  link.send("INIT;*OPC");
  for (;;) {
    if (std::stoi(link.query("*ESR?")) & 1) break;
    if (s.cancelled.load()) {
      link.send("ABOR");
      throw std::runtime_error("FSW receiver stopped");
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
  for (int t = 1; t <= 2; ++t) {
    link.send("TRAC:DATA? TRACE" + std::to_string(t));
    link.block(s.raw, points * 4);
    auto& out = t == 1 ? trace.peak : trace.rms;
    out.resize(points);
    for (std::size_t n = 0; n < points; ++n) {
      const std::uint32_t bits =
          std::uint32_t(s.raw[4 * n]) | std::uint32_t(s.raw[4 * n + 1]) << 8 |
          std::uint32_t(s.raw[4 * n + 2]) << 16 | std::uint32_t(s.raw[4 * n + 3]) << 24;
      float value;
      std::memcpy(&value, &bits, 4);
      out[n] = float(double(value) - reference);
    }
  }
  return trace;
}
namespace {
// ONC RPC call over a connected TCP socket (RFC 5531 record marking).
std::vector<unsigned char> rpc(Socket socket, std::uint32_t program, std::uint32_t version,
                               std::uint32_t procedure, const std::vector<unsigned char>& body) {
  static std::uint32_t next = 0x41570000;
  const auto xid = ++next;
  std::vector<unsigned char> message;
  auto word = [&](std::uint32_t v) {
    for (int k = 3; k >= 0; --k) message.push_back(static_cast<unsigned char>(v >> (8 * k)));
  };
  word(0x80000000U | std::uint32_t(40 + body.size()));
  word(xid);
  word(0);
  word(2);
  word(program);
  word(version);
  word(procedure);
  word(0);
  word(0);
  word(0);
  word(0);
  message.insert(message.end(), body.begin(), body.end());
  if (::send(socket, reinterpret_cast<const char*>(message.data()), int(message.size()), 0) !=
      int(message.size()))
    throw std::runtime_error("VXI-11 send failed");
  std::vector<unsigned char> reply;
  for (bool last = false; !last;) {
    unsigned char header[4];
    int have = 0;
    while (have < 4) {
      const auto n = ::recv(socket, reinterpret_cast<char*>(header) + have, 4 - have, 0);
      if (n <= 0) throw std::runtime_error("VXI-11 reply lost");
      have += int(n);
    }
    const std::uint32_t mark = std::uint32_t(header[0]) << 24 | std::uint32_t(header[1]) << 16 |
                               std::uint32_t(header[2]) << 8 | header[3];
    last = mark & 0x80000000U;
    std::size_t size = mark & 0x7fffffffU;
    if (size > 65536) throw std::runtime_error("VXI-11 reply too long");
    const auto start = reply.size();
    reply.resize(start + size);
    std::size_t got = 0;
    while (got < size) {
      const auto n =
          ::recv(socket, reinterpret_cast<char*>(reply.data() + start + got), int(size - got), 0);
      if (n <= 0) throw std::runtime_error("VXI-11 reply lost");
      got += std::size_t(n);
    }
  }
  auto at = [&](std::size_t offset) {
    if (offset + 4 > reply.size()) throw std::runtime_error("VXI-11 reply too short");
    return std::uint32_t(reply[offset]) << 24 | std::uint32_t(reply[offset + 1]) << 16 |
           std::uint32_t(reply[offset + 2]) << 8 | reply[offset + 3];
  };
  // xid, REPLY, MSG_ACCEPTED, verifier (flavor, length, body), SUCCESS.
  if (at(0) != xid || at(4) != 1 || at(8) != 0) throw std::runtime_error("VXI-11 call rejected");
  const auto verifier = (at(16) + 3) / 4 * 4;
  if (at(20 + verifier) != 0) throw std::runtime_error("VXI-11 call failed");
  return {reply.begin() + std::ptrdiff_t(24 + verifier), reply.end()};
}
std::vector<unsigned char> words(std::initializer_list<std::uint32_t> values) {
  std::vector<unsigned char> out;
  for (const auto v : values)
    for (int k = 3; k >= 0; --k) out.push_back(static_cast<unsigned char>(v >> (8 * k)));
  return out;
}
std::uint32_t first_word(const std::vector<unsigned char>& r) {
  if (r.size() < 4) throw std::runtime_error("VXI-11 reply too short");
  return std::uint32_t(r[0]) << 24 | std::uint32_t(r[1]) << 16 | std::uint32_t(r[2]) << 8 | r[3];
}
void device_clear(const std::string& host) {
  constexpr std::uint32_t core = 0x0607AF;
  std::uint32_t port = 0;
  {
    Link mapper(host, "111", 3000);
    // Portmapper GETPORT for the VXI-11 core channel over TCP.
    port = first_word(rpc(mapper.handle(), 100000, 2, 3, words({core, 1, 6, 0})));
  }
  if (!port || port > 65535) throw std::runtime_error("No VXI-11 service");
  Link channel(host, std::to_string(port), 3000);
  // create_link(client 0, no lock, lock timeout 0, "inst0").
  auto body = words({0, 0, 0, 5});
  for (const char c : std::string("inst0")) body.push_back(static_cast<unsigned char>(c));
  body.resize(body.size() + 3, 0);
  const auto link = rpc(channel.handle(), core, 1, 10, body);
  if (link.size() < 8 || first_word(link) != 0) throw std::runtime_error("VXI-11 link refused");
  const std::uint32_t id = std::uint32_t(link[4]) << 24 | std::uint32_t(link[5]) << 16 |
                           std::uint32_t(link[6]) << 8 | link[7];
  rpc(channel.handle(), core, 1, 15, words({id, 0, 0, 5000})); // device_clear
  rpc(channel.handle(), core, 1, 23, words({id}));             // destroy_link
}
} // namespace
} // namespace airwolf::iio
