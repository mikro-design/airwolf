#include "channel_receiver.hpp"
#include <cstdio>
#include <iostream>
#include <chrono>
using namespace airwolf;
int main(int argc, char** argv) {
  if (argc < 8) return 2;
  const std::string proto = argv[1];
  int channel = std::atoi(argv[2]);
  int rate = std::atoi(argv[3]);
  const std::string phy = argv[4];
  std::uint32_t aa = std::strtoul(argv[5], 0, 16), crc = std::strtoul(argv[6], 0, 16);
  FILE* f = std::fopen(argv[7], "rb");
  if (!f) {
    std::perror("IQ input");
    return 2;
  }
  std::vector<std::int8_t> iq;
  std::int8_t buf[65536];
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, f)) > 0) iq.insert(iq.end(), buf, buf + n);
  const bool failed = std::ferror(f);
  std::fclose(f);
  if (failed) return 2;
  try {
    // ESB: argv[5] is the address in on-air byte order ("-": promiscuous),
    // argv[6] the CRC length in bytes.
    EsbConfig esb;
    if (proto == "esb") {
      const std::string address = argv[5];
      esb.crc = std::atoi(argv[6]);
      aa = 0x8e89bed6;
      crc = 0x555555;
      if (address != "-") {
        esb.width = static_cast<unsigned>(address.size() / 2);
        for (unsigned i = 0; i < esb.width && i < 5; ++i)
          esb.address[i] =
              static_cast<std::uint8_t>(std::stoul(address.substr(2 * i, 2), nullptr, 16));
      }
    }
    ChannelReceiver rx(
        proto, channel, rate,
        [&](Packet p) {
          std::printf("%llu %llu %s ", (unsigned long long)p.first_sample,
                      (unsigned long long)p.end_sample, p.phy.empty() ? "-" : p.phy.c_str());
          for (auto b : p.bytes) std::printf("%02x", b);
          if (p.protocol == "esb")
            std::printf(" %u %u %u", p.esb_address_width, p.esb_crc_bytes, p.fec_errors);
          if (p.protocol == "dsrc") std::printf(" %u %u", p.dsrc_subcarrier, p.fec_errors);
          if (p.protocol == "rfid")
            std::printf(" %u %s %d %.2f %.2f %.2f %.0f %u %d %d", p.rfid_bits, p.rfid_kind.c_str(),
                        static_cast<int>(p.rfid_check), p.rfid_tari_us, p.rfid_rtcal_us,
                        p.rfid_trcal_us, p.rfid_blf_hz, p.rfid_miller, p.rfid_trext ? 1 : 0,
                        p.rfid_echoed ? 1 : 0);
          if (p.ble_discovered) std::printf(" discovered %06x", p.crc_init);
          std::printf("\n");
        },
        aa, crc, phy, true, false, esb);
    const auto t = std::chrono::steady_clock::now();
    // Optional argv[8..9] = E skip: deliver samples [0,E) as one block, then
    // resume at sample E+skip (a source gap after an odd-length block).
    const std::size_t chunk = 262144,
                      split = argc > 9 ? 2 * std::strtoull(argv[8], nullptr, 10) : 0,
                      skip = argc > 9 ? 2 * std::strtoull(argv[9], nullptr, 10) : 0;
    if (split && split <= iq.size()) rx.consume(iq.data(), split, 0);
    for (std::size_t at = split ? split + skip : 0; at < iq.size(); at += chunk)
      rx.consume(iq.data() + at, std::min(chunk, iq.size() - at), at / 2);
    rx.finish();
    const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t).count();
    std::fprintf(stderr, "cand=%llu crcfail=%llu speed=%.1fMS/s\n",
                 (unsigned long long)rx.decoder().candidates,
                 (unsigned long long)rx.decoder().crc_failures, iq.size() / 2 / s / 1e6);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "ERR %s\n", e.what());
    return 1;
  }
}
