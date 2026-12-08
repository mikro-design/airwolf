# Third-party notices

Airwolf's own source is licensed under the BSD 3-Clause License (`LICENSE`), copyright Vemund Kval Bakken, except the files listed under [License scope](#license-scope) that keep another license. The separate native packet worker (`native/src/dissect_main.cpp`, `native/decoder/CMakeLists.txt`) links Wireshark's libraries, so the compiled worker is distributed under GPL-2.0-or-later; its Airwolf source files and build scripts are BSD-3-Clause. Official preview builds are provided for evaluation. Third-party components keep their own licenses and notices.

## License scope

`LICENSE` covers Airwolf's own source code. Exceptions keep their own license: files whose `SPDX-License-Identifier` header names another license (`native/lte/phy-fixes.cmake` and `native/lte/viterbi-fix.cmake` carry srsRAN code, AGPL-3.0-or-later; the GPS files marked BSD-2-Clause), patches to upstream projects (`native/decoder/patches/`, `native/lora/patches/`), third-party code and data under `third_party/`, and test fixtures that carry their own license.

Some native workers are built from Airwolf's code together with GPL or AGPL libraries (Wireshark, srsRAN, gr-lora_sdr, FFTW). Each such compiled worker is a combined work distributed under the license named in this file; the Airwolf source files in it remain available under the BSD 3-Clause License.

## Native receiver libraries

- **libhackrf**, Great Scott Gadgets and contributors: BSD-3-Clause. Notice: `third_party/libhackrf.txt`. Source and release history: https://github.com/greatscottgadgets/hackrf/tree/master/host/libhackrf . Windows/macOS packages dynamically bundle this library; Debian obtains `libhackrf0` through apt.
- **libcrafter radio algorithms**, Esteban Pellegrino: MIT. The Wi-Fi phase/timing recovery and HT20/LDPC algorithms in `native/src/wifi*.hpp`, and DSSS/CCK algorithms in `native/src/wifi_dsss.hpp` are adapted into C++ from `crafter/src/radio/wifi/ofdm/demod.rs` , `crafter/src/radio/wifi/ht/`, `crafter/src/radio/wifi/ampdu.rs` and `crafter/src/radio/wifi/dsss/` at commit `26347a513bfbf0f5f23a330a83c87ce1ba4667fc` of https://github.com/pellegre/libcrafter . The complete notice is `third_party/libcrafter-radio-LICENSE`, included with binaries and corresponding native source. The test-only generated IQ fixtures in `native/tests/fixtures/libcrafter-dsss` and `native/tests/fixtures/libcrafter-ht` are copied from the same pinned source; their manifest records hashes and provenance. No Rust runtime or libcrafter executable is bundled.
- **libusb**, libusb contributors: LGPL-2.1-or-later. Full license: `third_party/libusb-LGPL-2.1.txt`. Corresponding upstream source releases: https://github.com/libusb/libusb/releases . Homebrew packaging/source revisions: https://github.com/Homebrew/homebrew-core/blob/master/Formula/lib/libusb.rb . MSYS2 packaging/source revisions: https://github.com/msys2/MINGW-packages/tree/master/mingw-w64-libusb . The dynamic library remains separate and replaceable; Airwolf does not prohibit replacement or debugging modifications to it under its license.
- Windows builds may bundle **GCC runtime libraries** (`libgcc`, `libstdc++`) and **winpthreads** from MSYS2 UCRT64. GCC runtime license: GPL-3.0 with GCC Runtime Library Exception 3.1; see `third_party/GPL-3.0.txt` and `third_party/GCC-RUNTIME-EXCEPTION.txt`. Source: https://gcc.gnu.org/git/ and https://github.com/msys2/MINGW-packages/tree/master/mingw-w64-gcc . Winpthreads notices: `third_party/winpthreads.txt`; source: https://github.com/mingw-w64/mingw-w64/tree/master/mingw-w64-libraries/winpthreads . System Windows DLLs are not bundled.

`resources/native/dependencies.json` lists the libraries in an installed build. CI dependency-installation logs identify package revisions. The USB libraries are not modified except for relative dynamic-loader paths and ad-hoc signatures on macOS. The packet decoder and LTE PHY have the documented patches below. The upstream sources and packaging recipes above provide the corresponding source/build information for each installed revision.

## Desktop dependencies

Electron includes its license and Chromium third-party notices with the distribution. React, React DOM, Vite, TypeScript and the development tooling retain their upstream licenses. Lucide icons use the ISC license. npm dependency versions are pinned in `package-lock.json`; packaged production modules retain their license files.

## Native packet decoder

Airwolf includes Wireshark **4.6.9** epan, wiretap and wsutil libraries, built from the checksum-pinned upstream source, and the separate GPL-2.0-or-later `airwolf-decode` worker. Copyright belongs to the Wireshark contributors; the complete GPL and AUTHORS files are included in `resources/native/licenses/`. Discovery's device vendor names are looked up in the worker from the tables Wireshark carries: the IEEE Registration Authority's public MAC address listing (© IEEE) and the Bluetooth SIG company identifiers (© Bluetooth SIG, Inc.). Airwolf does not ship its own copy of either table. No Wireshark/TShark executable is included or invoked. The libraries are linked dynamically and remain separate files. Local GPL-2.0-or-later patches in `native/decoder/patches/` correct Zigbee UTF-8 strings, structured attribute values, bounded collection decoding and optional Level Control fields. The build manifest records each patch checksum and the source bundle includes the exact patches.

The `*-native-source.tar.gz` accompanying each installer contains the exact Wireshark archive, worker source, build recipes, dependency source archives/patches and `BUILD.txt`. Keep this archive available with redistributed binaries. `resources/native/licenses/sources.json` records versions, source URLs and checksums where applicable. `scripts/bundle-native-source.mjs` collects source from the installed Homebrew recipes, exact Debian source packages or matching MSYS2 source archives; packaging fails if exact source cannot be obtained.

Depending on the platform, the decoder also bundles **GLib** (LGPL-2.1-or-later), **GNU gettext/libintl** (LGPL-2.1-or-later for the runtime library), **libgcrypt** (LGPL-2.1-or-later), **libgpg-error** (LGPL-2.1-or-later), **PCRE2** (BSD-3-Clause), **c-ares** (MIT), **libxml2** (MIT), and transitive runtime libraries. Installed package licenses/copyright notices are copied into `resources/native/licenses/`; their source archives contain the complete upstream notices. The LGPL-2.1 text is also provided at `licenses/native/libusb-LGPL-2.1.txt`. The libraries are replaceable and debugging modifications to them is not prohibited. Platform system libraries are resolved through the OS and are not copied into the package.

## Brand asset

The Airwolf emblem is an original generated image. Asset locations are listed in `docs/branding.md`. Airwolf is not affiliated with or endorsed by the television production or its rights holders.

## Recorded IQ test fixtures

The test-only recorded Wi-Fi IQ files in `native/tests/fixtures/openofdm` are from
OpenOFDM, commit `ea638eb2d3abd6c6d9c0c87a430f393fc3ffc859`, under Apache-2.0.
That directory contains the upstream license, source URLs and checksums. These
fixtures are not included in the installed application.

The test-only LTE IQ files in `native/tests/fixtures/lte-cell-scanner` are derived
from public HackRF recordings in LTE-Cell-Scanner-big-file, commit
`0791cb339a8e88fc531494f2e447ff03bb48ff04`, under AGPL-3.0. That directory includes
the upstream license, provenance, checksums and a description of the reproducible
narrowband extraction. No receiver code from that project is used.

## Native LTE receiver

The separate `airwolf-lte-radio` executable includes the srsRAN 4G PHY at commit `cc8f48a78464c4f1ac70201073279296caa827fd` (Software Radio Systems Limited and contributors), under **AGPL-3.0-or-later**, and FFTW3f under **GPL-2.0-or-later**. The combined LTE worker is distributed under AGPL-3.0-or-later. It is not linked into Electron or the packet inspector and does not require an installed srsRAN application.

`native/lte/`, `scripts/prepare-lte.mjs`, the exact upstream archive, and all shared `native/src` dependencies used by this executable are included in the corresponding source bundle. The preparation recipe disables FFTW's home-directory wisdom cache and enables static-library declarations; `native/lte/compat.h` adapts diagnostic output and Windows scalar allocation. The build selects only the PHY modules needed for cell search/PBCH and uses a portable CPU baseline. The full upstream AGPL license is copied to `resources/native/licenses/srsran-AGPL-3.0.txt`; FFTW source and package notices are collected with the other native dependencies.

The separate **airwolf-lora-radio** native worker includes adapted receive blocks from
[gr-lora_sdr](https://github.com/tapparelj/gr-lora_sdr), pinned at
`862746dd1cf635c9c8a4bfbaa2c3a0ec3a5306c9`, under GPL-3.0-or-later. Its runtime
contains the receive DSP and a bounded local scheduler, without GNU Radio, PMT,
VOLK or Boost runtimes. The combined worker is distributed under GPL-3.0-or-later;
its pinned source archive, changes and build recipe ship in the native source
bundle. The included KissFFT code is BSD-3-Clause, with its complete notice in
`third_party/kissfft-BSD-3-Clause.txt`. Test-only public recorded IQ provenance is
recorded in `native/lora/tests/fixtures/README.md`.

## Native GPS receiver and public validation data

The separate `airwolf-gps-radio` worker links PocketSDR at commit
`23c91c732365a3668d303656de95a36e7604b58a` and its bundled RTKLIB, both by
T. Takasu and contributors under BSD-2-Clause. Complete notices are in
`third_party/PocketSDR-LICENSE.txt` and `third_party/RTKLIB-LICENSE.txt`.
Source: https://github.com/tomojitakasu/PocketSDR . Local patches use the
pkg-config libusb include path and remove acquisition sleeps because Airwolf
schedules acquisition itself. Neither a PocketSDR application nor Python runs
in the installed receive path. FFTW3f is GPL-2.0-or-later; the combined GPS
worker is distributed under GPL-2.0-or-later. Its exact corresponding source,
patches, build recipe and dependency sources accompany the installer.

The test-only navigation vectors in `tests/fixtures/gps/recorded.json` derive
from **Daniel Estévez, GPS L1 recording, 27 March 2022**, CC-BY-4.0,
https://zenodo.org/records/6394603 . Original 4 MS/s ci16 data were resampled
to 8 MS/s, frequency shifted and quantized to ci8 to exercise the HackRF input
path. The manifest identifies the original SHA-512 and attribution. The IQ
recording is downloaded separately and is not bundled in the application.

## Pluto / libiio

The native `airwolf-iio` worker uses libiio 1.0.0, revision `9a929664fd3effa500430626803ac59ecf2f4ed3`, from <https://github.com/analogdevicesinc/libiio>. The library is LGPL-2.1-or-later; bundled components also carry the MIT notices included in its source. Airwolf builds the USB and network client backends, with no IIOD daemon or compatibility wrapper.

The combined receiver includes Airwolf's LTE/LoRa/GPS PHY integrations and is distributed under AGPL-3.0-or-later. It remains a separate process from the Electron application. The native source archive includes `native/iio`, the exact libiio source archive, dependency notices and `scripts/prepare-iio.mjs`. Other application files are under the BSD 3-Clause License unless their header says otherwise.
