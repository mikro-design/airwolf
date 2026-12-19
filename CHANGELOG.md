# Changelog

Notable changes per release. `docs/release-notes.md` describes the current state of the whole app as published with each release; this file lists what changed between releases. Numbers in brackets are pull requests.

## Unreleased

### Added

- **UHF RFID** (experimental, receive-only): EPC Gen2 reader commands (Select, Query, ACK, Read and the rest) with their CRC-5 or CRC-16, and the tag replies they ask for (RN16, PC/EPC, handle, Read data or error) in FM0 or Miller 2/4/8, field by field with bit positions and SGTIN-96 as GTIN. On HackRF, Pluto and saved IQ. Tested with generated signals only [#142].
- **NB-IoT** (experimental): a native anchor-carrier search gives the cell ID and CRC-verified MIB-NB and SIB1-NB rows, with native RRC inspection, PCAP export and replay from saved IQ, on HackRF, Pluto and saved IQ. Tested with generated signals and one real guard-band cell on a Pluto, where SIB1-NB needed each repetition descrambled from its own first frame before combining, and the frequency measured from the NPSS rather than srsRAN's cyclic-prefix estimate [#141, #143]. Discovery searches each LTE carrier in an NB-IoT band for anchor carriers and lists the cells it finds with their carrier and network [#143].
- A **Legal use** section in the README and user guide: receiving and decoding other people's traffic is restricted in many countries, LTE paging and DSRC show identifiers of other people's phones and vehicles, and saved captures can hold personal data [#140].

### Changed

- Interface colours come from one palette of 95 entries instead of 340 one-off values. Shades that were nearly the same are now the same; the primary button and some error text moved slightly [#138].

### Fixed

- The build revision shown in the app names lightweight release tags. Release builds showed a bare commit hash, and local builds at the preview.4 tag showed `v0.1.0-preview.3-61-gec7ffbe` [#136].

### Development

- `scripts/linux-check.sh` runs the CI Debian job in a local Debian 12 container (Apple `container`), so Linux is checked before a tag [#139].
- Native code has a formatter: `native/.clang-format` (clang-format 23), `npm run native:format` and `npm run native:format:check`, which release tags also run. The native sources were reformatted in one commit; their tokens are unchanged, so the compiled code is the same apart from line numbers [#137].

## 0.1.0-preview.4 (2026-12-10)

### Added

- Discovery device inventory: each device found is listed with its protocol, identifiers, vendor and signal level, like an nmap host list [#109].
- Discovery baseline compares devices as well as energy: new, gone and changed [#110].
- Discovery scan profiles: Quick, Normal, Thorough and Watch [#111]. Quick shares its tunings across protocols and skips BLE data channels [#114].
- Discovery exports: the scan as PCAPNG, an nmap-style text report, and the MCP `scan_report` tool [#112].
- Per-frame signal level from the native receivers [#113].
- Slow AGC for the HackRF in Discovery [#115].
- Settings dialog (gear button, Ctrl/⌘ ,): live frame history, band plan, and whether the intro plays at launch [#117].
- Keyboard: ↑/↓ move the packet selection; Ctrl/⌘ 1–3 switch views; Enter starts or stops; O opens and E exports [#117].
- Application menu with Help links, instead of Electron's default menu [#117].
- "Try the demo" when no HackRF is found [#117].
- New-version check: at launch the desktop app asks GitHub for the latest release and offers its page when it is newer. It can be turned off in Settings; nothing is downloaded [#119].
- Help → Report a problem: a diagnostic summary without packet bytes, keys, serial numbers or addresses, to copy or take to a prefilled GitHub issue. Nothing is sent automatically [#119].

### Changed

- Readable type: text is at least 11 px (10 px for all-caps labels) in every view [#117].
- Each view has one main action: Start/Stop in Live analysis, Find signals in Discovery, Record IQ in IQ Capture. Discovery's file actions are in one "Save and export" menu [#117].
- The packet list scrolls once per screen refresh, not once per batch [#117].
- Each protocol has its own icon; "Peak" is now "Peak search" [#117].

### Fixed

- HRP UWB captures with a 4-octet FCS, which Airwolf wrote, could not be opened again; they now reopen as UWB on their channel with the CRC-32 checked [#124].
- Sweep events whose bins are not base64 are rejected by the main process instead of failing in the window, found by the new parser fuzz test [#124].
- Out-of-bounds read in the GPS cross-correlation check during the first 6 seconds of reception, found with UndefinedBehaviorSanitizer [#118].
- The layout at the minimum window size: the sidebar scrolls and nothing is clipped [#117].
- With Follow on, selecting a packet no longer jumps back to the newest packet [#117].
- The user guide and GPS docs said the RF amplifier and antenna power are always off at start; both are remembered settings [#117].
- On macOS, a SIGTERM (from `kill`, a script or a service manager) left Airwolf running without a window instead of quitting; it now stops any receiver and quits, as ⌘Q always did.
- On ARM Linux the GPS receiver took about 45 s to start, because FFTW measured each FFT plan against a coarse clock; planning is now bounded to 0.5 s per size. Seen on Debian 12 arm64; on macOS the same planning takes under 0.1 s [#129].

### Development

- ESLint, an Electron main-process type check, unit and native coverage reports, and native sanitizer runs with fuzz harnesses for the capture-file and frame parsers [#118].
- `SECURITY.md`, `CONTRIBUTING.md`, this changelog, issue templates and Dependabot [#119].
- A fuzz test for the JavaScript capture-file and native-event parsers, seeded with recorded native events [#124].
- The native fuzz harnesses start from a corpus grown with libFuzzer [#126].
- `npm run native:tidy` (clang-tidy, fails on any warning), a review of the React hook-dependency warnings, and a one-hour memory soak test [#127].
- Release tags run the native tests under AddressSanitizer and UndefinedBehaviorSanitizer [#128].
- `npm run native:build` compiles with 4 jobs; an unbounded `make -j` ran an 8 GiB Linux machine out of memory [#129].
- The macOS Intel build installs only the Homebrew formulae its runner image lacks: Homebrew no longer builds Intel bottles, and upgrading the image's formulae from source took over an hour and failed [#134]. The dependencies still build from source, so that job may run 150 minutes instead of 90 [#135].
- Dependencies: Vite 8 and @vitejs/plugin-react 6 [#125], npm minor updates [#121], GitHub Actions major versions [#120], and tar 8 under electron-builder, which clears the one high npm advisory [#130].

## 0.1.0-preview.3 (2026-12-03)

### Added

- Discovery (formerly Forensics): one Find signals flow on HackRF and Pluto with results by protocol, operator names, band-plan LTE bands and baseline change detection [#72, #73, #74, #75, #78].
- Experimental 5G NR SS/PBCH block search with MIB reception, and an opt-in search of NR bands below the noise [#76, #77].
- LTE: follow every cell in view [#69]; TDD paging with SIB1's Release 11 special subframe pattern [#70].
- LoRa: LoRaWAN Class B beacons [#66], explicit-header frames with an empty payload [#71], LoRaTap v1 export [#58].
- Zigbee: install-code link keys and the ZigBeeAlliance09 key [#63]; NWK frame counters that do not advance are flagged [#64].
- Spectrum markers, peak search and cursor readout [#79]; persistence view [#80]; min-hold and average traces and channel power [#81]; drag to pan and wheel to zoom [#97].
- R&S FSW receiver over LAN [#82] with Explore and Discovery sweeps [#87], and IEEE 802.15.4 HRP UWB through the FSW [#83].
- Data tee to local programs, and a bundled MCP server [#84, #86]; opt-in radio control for agents [#88].
- Frequency-mask trigger that records IQ around mask crossings [#85].
- Pluto: automatic USB discovery and connection [#99, #100]; no sample loss at 8 MS/s, with overflow reporting [#102].
- Reception resumes when a USB receiver is unplugged and plugged back in [#103].
- Receiver failure counts where failed frames are not listed [#61].

### Changed

- Airwolf's own source is licensed under BSD-3-Clause [#104, #105].
- Spectrum: receiver DC removed with a 1.5 kHz DC blocker [#96, #101]; the center frequency is always the plot center [#98].

### Fixed

- Windows NR build and timing-dependent FSW and tee tests [#106, #107, #108].
- A failed agent start left the receiver wanted [#91]; choosing UWB kept the old frequency [#90].

## 0.1.0-preview.2 (2026-11-26)

### Added

- Native reception of Wi-Fi (HT20 and non-HT OFDM), LTE broadcast and paging, GPS L1 C/A, LoRa, ESB and DSRC, with authenticated Zigbee decoding and periodic BLE advertising [#1, #3, #4].
- IQ timeline with native selection replay and linked inspection [#2].
- Forensics workspace, now Discovery [#10].
- Pluto+ receiver over USB and Ethernet, with full-precision signed-16 IQ [#11].
- BLE: finding running connections [#18], following connections through missed PHY updates and silences [#33, #35, #38, #39], advertising on any channel and PHY [#19].
- Wi-Fi CCK recovery under multipath [#49]; LTE cell SNR, RSRP and RSRQ [#45, #48].
- LoRaWAN 1.0.x verification and decryption with user-supplied keys [#40].
- Custom GFSK and O-QPSK formats for proprietary radios, with IQ replay [#51, #52].
- Signal intelligence: band monitor with heat map, band-plan names for unconfirmed emissions, and a live signal report with CSV export [#42, #43, #44].
- PCAPNG open and save with every link type in one file [#31]; Capture to file during live reception [#29].
- Opt-in display of checksum-valid frames that break their format [#50]; device-address filter [#20].
- Wireshark plugin for LoRa and EnOcean exports [#13].

### Changed

- 60 dB Kaiser channel filters for all protocols [#25].
- Decoder CPU reductions for Wi-Fi, 802.15.4, BLE discovery and DSRC [#14, #16, #17, #21, #22, #23, #24].

### Fixed

- LTE MIB decoding no longer depends on heap contents [#56]; Pluto LTE flakes [#55].
- GPS sample queue absorbs the start-up burst [#34]; IQ history blocks are reused [#28].

## 0.1.0-preview.1 (2026-11-12)

First tester preview: native HackRF spectrum, packet, field and byte inspection with CRC status, an optional Wireshark-based decoder, experimental BLE, 802.15.4 and EnOcean receivers, and experimental BLE LE 1M connection following. Boards are selected by serial number.
