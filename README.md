<p align="center"><img src="public/airwolf-mark.png" width="132" alt="Airwolf helicopter and radio-wave emblem"></p>

# Airwolf

**Spectrum, packets, and the bytes behind them.** Airwolf is a desktop spectrum and packet analyzer for Windows, Debian Linux and macOS, with HackRF One reception and experimental Pluto+ support.

[Download preview builds](https://github.com/mikro-design/airwolf/releases) · [User guide](docs/user-guide.md) · [Build from source](docs/development.md) · [Standards references](docs/standards-references.md) · [Report a problem](https://github.com/mikro-design/airwolf/issues)

![Airwolf workspace with synthetic demo packets](docs/images/workspace.png)

## Try it

1. Download the installer for your computer from **Releases**: Windows x64 `.exe`, Debian/Ubuntu x64 `.deb`, or macOS `.dmg` for Apple Silicon (`arm64`) / Intel (`x64`). macOS builds target macOS 15 or newer; Debian builds target Debian 12+ and Ubuntu 24.04+.
2. Install and open **Airwolf**. Without radio hardware, choose **No HackRF found · try the demo** in the packet list (or **Input source → Demo · synthetic packets**), then **Run demo** to explore packet selection, decoded fields, strings and CRC status.
3. For live reception, connect HackRF One, choose **HackRF One · USB**, select **BLE → CH 37 / 2402 MHz**, use **8 MS/s**, **LNA 24 dB**, **VGA 24 dB**, then **Start receiver**. Adjust gain for your signal.
4. With two boards, select the device serial in the left menu. Run two independent Airwolf instances to use both; see [multi-device setup](docs/user-guide.md#two-hackrf-boards).
5. Select a packet to inspect its fields and bytes. BLE and Zigbee details are decoded by the bundled native worker; no external analyzer is needed.

The preview installers are unsigned; macOS builds are not notarized. Windows may show SmartScreen, and macOS may require **System Settings → Privacy & Security → Open Anyway** after the first launch attempt. See the [installation guide](docs/user-guide.md#installation) for OS-specific setup, Windows USB drivers and Linux permissions. Developer tools are not required for the Windows/macOS packages; Debian resolves native runtime dependencies through apt.

## What works today

| Area                   | Current implementation                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spectrum               | Native FFT, live spectrum/waterfall, tunable receiver frequency/rate/gains and display controls                                                                                                                                |
| Packet analysis        | Continuous frame list, compact field diagram, linked byte selection, text previews, explicit correct/incorrect/unchecked CRC                                                                                                   |
| BLE advertising        | Native legacy and extended advertising; primary LE 1M/Coded, fixed auxiliary 1M/2M/Coded and experimental AuxPtr following. Legacy 1M checked OTA on macOS                                                                     |
| BLE data               | Fixed-channel LE 1M / LE 2M / Coded S2/S8 on all 37 data channels, with connection access address and CRCInit                                                                                                                  |
| BLE following          | Experimental LE 1M following from a fresh CONNECT_IND, CSA #1/#2, observed channel-map and symmetric PHY updates, skipped-event/loss reporting                                                                                 |
| IEEE 802.15.4 / Zigbee | Experimental 2.4 GHz 250 kbps O-QPSK reception on channels 11–26; MAC/FCS inspection and bundled native upper-layer fields                                                                                                     |
| EnOcean                | Experimental ERP1 ASK at 868.300 MHz; ERP2 FSK at 902.875 / 928.350 MHz                                                                                                                                                        |
| Wi-Fi                  | Native DSSS/CCK, 1–11 Mb/s on 2.4 GHz, legacy OFDM and single-stream HT20 MCS 0–7 on supported 2.4/5 GHz channels; CRC32 and native inspection                                                                                 |
| LoRa / LoRaWAN         | Experimental native CSS SF7–12, 125/250/500 kHz, explicit headers; PHY CRC and selected native LoRaWAN inspection                                                                                                              |
| Nordic ESB             | Experimental Enhanced ShockBurst (dynamic payload) at 250k/1M/2M on channels 0–125; promiscuous CRC-16 or configured address; generated-signal tests only                                                                      |
| CEN DSRC               | Experimental receive-only 5.8 GHz tolling, all four channels at once; downlink verified at live gantries, uplink backscatter (2-PSK) generated-signal tests only                                                               |
| LTE                    | Native cell search, CRC-verified MIB, scheduled system information and paging; selected payloads use native RRC inspection                                                                                                     |
| 5G NR                  | Experimental SS/PBCH block search on the FR1 sync raster: PCI and PBCH-CRC-verified MIB at 16/20 MS/s; native NR RRC inspection                                                                                                |
| UHF RFID               | Experimental receive-only EPC Gen2 (840–960 MHz): reader commands with their CRCs, and the tag replies they ask for (RN16, EPC, handle, Read data) in FM0 or Miller; generated-signal tests only                               |
| NB-IoT                 | Experimental anchor-carrier search, 450–2690 MHz: NCellID, CRC-verified MIB-NB and SIB1-NB; native RRC inspection; generated-signal tests only                                                                                 |
| Discovery              | Find signals: sweep (HackRF hardware, Pluto stepped), decoder confirmation, LTE cells with their networks, Wi-Fi networks, BLE advertisers and GPS satellites by protocol, baseline change detection, handoff to Live analysis |
| IQ Capture             | Select frame → View IQ → Save; native retention after Stop, RF activity regions, waveform/spectrogram editing and exact SigMF export/import                                                                                    |
| Files                  | Classic PCAP import/export and raw-hex inspection; Native dissection for supported BLE/802.15.4 packet formats                                                                                                                 |

**This is an early tester preview.** BLE data/following, 802.15.4 and EnOcean have generated-signal tests; that is not an over-the-air interoperability claim. BLE following may miss events and stops on unsupported asymmetric PHY, subrate or encryption changes, or unresolvable timing updates. The catalog also lists planned standards that are not implemented: listing a protocol does not enable its receiver. Zigbee key management and authenticated NWK/APS decryption, LoRaWAN 1.0.x MIC verification and decryption with user-supplied keys, one-train BLE periodic following, HT20 and LTE paging are implemented with bounded coverage. BLE PAwR and complete connection tracking, Wi-Fi HT40/VHT/HE/EHT, complete LTE scheduling and user traffic, NB-IoT paging and LTE-M, decryption outside Zigbee and LoRaWAN 1.0.x, and continuous rolling IQ remain outstanding. Selected IQ can be decoded and compared with captured frames inside the app. See [current coverage and limitations](docs/user-guide.md#protocol-coverage).

## Native receiver, desktop UI

C++17 and `libhackrf` handle USB acquisition, IQ buffering, FFT, demodulation, framing and RF retuning. Electron/React receives reduced spectrum bins, packet bytes and status; JavaScript does not process IQ or compute the FFT. A separate C++ worker links the pinned Wireshark dissection libraries and returns the selected packet’s field tree. It is bundled with the app; there is no TShark process or WebAssembly runtime.

Use **IQ Capture** to record a take, trim a burst and export untouched IQ with settings and a SHA-512 digest for regression fixtures. See the [IQ workflow](docs/user-guide.md#iq-capture-and-golden-samples).

The receiver is RX-only. No transmit control is exposed. The HackRF RF amplifier (+14 dB) and 3.3 V antenna-port power are off unless you turn them on in the sidebar; Discovery's **Sensitive** option (on by default) switches the amplifier on and backs it off when a tuning overloads. Antenna power is never switched on automatically.

## Legal use

Airwolf only receives, but receiving is not automatically allowed. In many countries, decoding, recording or passing on radio traffic that isn't meant for you is restricted, even when it is unencrypted and you only listen. LTE paging, DSRC tolling and UHF RFID are the clearest cases: paging records carry identifiers of nearby phones, DSRC frames come from the tags in other people's vehicles, and RFID EPCs identify tagged items and the people carrying them. Check the rules where you use Airwolf, and keep captures of other people's traffic only as long as you need them. This is not legal advice; see [Legal use](docs/user-guide.md#legal-use) in the user guide.

## Development

Install the [native build prerequisites](docs/development.md#prerequisites), including Node.js 24, CMake, a C++17 compiler, libhackrf and the dissection-library dependencies:

```sh
npm ci
npm run desktop
```

Browser-only demo: `npm run dev`. Checks: `npm test`, `npm run native:test`, `npm run test:ui`, `npm run format:check`, `npm run lint`. See [development and packaging](docs/development.md) for prerequisites on each OS.

GitHub Actions checks and packages **Windows x64, Debian x64, macOS arm64 and macOS x64**, then launches each packaged app, tests its native receiver and decodes BLE/Zigbee packets with the bundled worker. Pushes and PRs produce downloadable Actions artifacts; version tags publish release installers, the user guide and SHA-256 checksums. CI has no HackRF attached, so USB reception still needs hardware testing on each platform.

## Feedback

Open an [issue](https://github.com/mikro-design/airwolf/issues) with the Airwolf version, OS/architecture, selected protocol/channel/PHY, sample rate/gains, expected behavior and exact status/error. For decoder problems, include a small capture of your own devices or generated signals and whether CRC is correct, incorrect or unchecked. Local captures are ignored by Git.

Airwolf was previously named Airframe. Existing PCAP files remain readable; the private EnOcean `AFER` file header is unchanged. [Brand assets](docs/branding.md) · [Third-party notices](THIRD_PARTY_NOTICES.md).

## License

Airwolf is licensed under the [BSD 3-Clause License](LICENSE), copyright Vemund Kval Bakken. Files with their own SPDX license header keep that license, and the native workers that combine Airwolf code with GPL/AGPL components are distributed under those licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

GPS L1 C/A now has an experimental native receiver, satellite tracking,
parity-checked navigation inspection and original-IQ replay at 8 MS/s.
[GPS setup and tested limits](docs/gps.md) distinguish generated/public-recording
validation from local RF reception, which remains unverified. Position solutions
and other GNSS signals are not implemented.

## Pluto+ receivers

Experimental Pluto+ USB/Ethernet reception uses native libiio, preserves the driver’s sample precision in the IQ editor, and uses the existing receive chains. Physical Pluto reception and throughput are not yet verified. See [Pluto+ setup, limits and testing](docs/pluto.md).

## Frequency-mask trigger

Draw a limit line over the live spectrum, flat or learned from Max hold plus a margin, and every FFT window that rises above it records IQ from a chosen time before to a time after into the take library, where it can be replayed, inspected and exported. See [Frequency-mask trigger](docs/user-guide.md#frequency-mask-trigger).

## Data tee and MCP

Turn on **Data tee** to stream decoded packets, receiver status, Discovery findings and (on request) spectrum and sweep frames from every mode to local programs over a private socket, one JSON object per line. A bundled MCP server gives agents such as Claude Code read-only access to them, including IQ export from takes; with a separate opt-in switch, agents can also choose the protocol and frequency, start and stop the receiver, record IQ and arm a mask trigger. See [Data tee and MCP server](docs/data-tee.md).

## R&S FSW signal analyzers

Experimental reception through an R&S FSW over LAN (SCPI): the FSW captures in bursts and Airwolf decodes each capture with the existing receive chains, with 0 dBFS at the analyzer's reference level. With an FSW, Airwolf also receives IEEE 802.15.4 HRP UWB (802.15.4a/z BPRF and 15.6 MHz PRF) from 998.4 MS/s triggered captures; it is tested with generated signals, not yet on air. See [FSW setup, levels and limits](docs/fsw.md).
