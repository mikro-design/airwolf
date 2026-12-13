# Development and packaging

Airwolf uses Node.js 24 LTS/npm, React/TypeScript/Vite/Electron, and a C++17 native worker linked to libhackrf. There is no JavaScript IQ or FFT processing.

Native tests validate generated-IQ decoding and transport behavior. The 20 MS/s decoder load check reports queue drops on shared CI runners; set `AIRWOLF_REQUIRE_REALTIME=1` when running `npm run native:test` on a dedicated host to require zero drops. This is a synthetic CPU/queue benchmark, not a USB or OTA interoperability test.

The auxiliary and PHY-update controller suites use a controlled fake-USB clock, compiled only into `airwolf-follow-transport-tests`. Each due IQ block goes through the real callback and DSP worker before test time advances. Injected USB delays advance that clock; deliberately slow CPU work does not. This makes event/PHY, late-window, ambiguity, native inspection and exact-IQ assertions independent of CI scheduling. These are controller-correctness tests, not real-time throughput or hardware latency measurements. The separate legacy follow transport suite continues using the real wall clock. Ordinary application binaries cannot enable the test clock.

Use the [standards reference index](standards-references.md) to select exact protocol editions and published examples before adding decoders. Its [evidence guidance](standards-references.md#turning-references-into-decoder-evidence) separates normative requirements, published vectors, generated signals and independent captures. Cite the edition and clause in new reference fixtures; a passing CRC alone does not validate field interpretation.

## Prerequisites

macOS (15+ for these packages): install Xcode Command Line Tools, Node.js 24, then `brew install hackrf cmake pkg-config ninja flex bison glib libgcrypt c-ares pcre2`.

Debian/Ubuntu:

```sh
sudo apt install build-essential cmake pkg-config libhackrf-dev hackrf python3 ninja-build flex bison libglib2.0-dev libgcrypt20-dev libc-ares-dev libpcre2-dev libxml2-dev patchelf
```

Install Node.js 24 separately. CI builds Linux inside Debian 12 so the worker does not accidentally require Ubuntu 24.04's newer glibc. Other build hosts may produce binaries that require newer runtime libraries. The same applies to macOS: locally installed dylibs may require a newer OS than the deployment target. CI rejects macOS native dependencies requiring newer than 15.0.

Windows: install Node.js 24 and MSYS2, then use its **UCRT64** toolchain:

```sh
pacman -S --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-cmake mingw-w64-ucrt-x86_64-ninja mingw-w64-ucrt-x86_64-pkgconf mingw-w64-ucrt-x86_64-hackrf mingw-w64-ucrt-x86_64-glib2 mingw-w64-ucrt-x86_64-libgcrypt mingw-w64-ucrt-x86_64-c-ares mingw-w64-ucrt-x86_64-pcre2 mingw-w64-ucrt-x86_64-libxml2 flex bison
```

In PowerShell before building:

```powershell
$env:Path = "C:\msys64\ucrt64\bin;C:\msys64\usr\bin;$env:Path"
$env:CMAKE_GENERATOR = 'Ninja'
$env:MSYSTEM = 'UCRT64'
```

Use a clean `native/build` directory when changing compiler/generator or architecture. Keep each build host's architecture consistent with its Electron target. `AIRWOLF_WITH_HACKRF=OFF` and `AIRWOLF_WITH_DISSECTOR=OFF` are CMake options for building the DSP/fake-transport tests without a libhackrf SDK.

## Run and test

```sh
npm ci
npm run dev            # browser demo, no USB
npm run desktop        # native worker + packaged frontend in Electron
npm test
npm run native:test
npx playwright install --with-deps chromium
npm run test:ui -- --workers=1
npm run build && npm run test:desktop
npm run format:check
npm run lint
npm run typecheck
```

`npm run typecheck` (also part of `npm run build`) type-checks the renderer and tests with `tsconfig.json`, and the Electron main process with `tsconfig.electron.json`: plain JavaScript checked by TypeScript (`checkJs`) through JSDoc annotations, not yet strict. Turning on `strictNullChecks` there reports 45 errors, mostly `let x = null` bindings that need a JSDoc type.

`npm run lint` runs ESLint (`eslint.config.js`): the recommended JavaScript and TypeScript rules and React's rules of hooks, with browser, Electron (CommonJS) and Node globals where each applies. It allows 21 known `react-hooks/exhaustive-deps` warnings; a new warning or any error fails. Each was reviewed on 2026-12-08 and none reads a stale value: the effects deliberately rerun only on the listed values (an effect always runs with the closure of the render that triggered it), and the callbacks and memos they flag read refs or stable state setters. Formatting stays with Prettier.

### Coverage

`npm run coverage` measures what the unit tests (`npm test`) execute in `src/` and `electron/`, and writes `coverage/index.html`. UI and desktop tests are not counted, so React components, hooks and `electron/main.cjs` show close to 0% even though Playwright and the desktop scripts exercise them.

`npm run native:coverage` builds an instrumented tree in `native/build-coverage` (Clang, about 7 minutes with 4 jobs and 560 MB on disk), runs `ctest` with 3 jobs, and writes `coverage/native/summary.txt` and `lcov.info`. It reports our own sources only: the pinned receivers under `native/*-deps` and the patched copies CMake generates from them are excluded. `main.cpp` and the decoder headers are built into several executables with different `AIRWOLF_*` definitions, so the script reads each executable separately and counts a line as covered if any variant ran it. A single multi-object `llvm-cov report` would keep one copy of each function and give a total that depends on argument order. `-- --report-only` re-reports from the last run. Unit tests that start the native decoder use the uninstrumented `native/build`, so decoder files such as `dissect_lora.hpp` read lower here than they are tested.

Baseline on 2026-12-07 (macOS arm64), lines:

| Area                                     | Covered |
| ---------------------------------------- | ------: |
| `src/lib` (unit tests)                   |   92.3% |
| `electron/` (unit tests)                 |   83.6% |
| `src/components`, `src/hooks`, `App.tsx` |     ~0% |
| Native, our sources (`ctest`)            |   88.9% |

### Sanitizers and fuzzing

`npm run native:sanitize` builds the native tree with AddressSanitizer and UndefinedBehaviorSanitizer in `native/build-asan` (`-DAIRWOLF_SANITIZE=ON`, about 7 minutes with 4 jobs) and runs `ctest` with 3 jobs (about 17 minutes). UBSan reports an error and lets the process continue, so a test can pass with a report; the script writes reports to files and fails if there is any, from passing tests too. Extra arguments go to `ctest`, for example `-- -R gps`. Its first run found an out-of-bounds read in the GPS cross-correlation check (`native/gps/lock.hpp`), fixed with it. Run it after changing native parsing or buffer code. The release workflow runs it too (job "Native ASan and UBSan" on macOS, with `AIRWOLF_WITH_DISSECTOR=0` to leave out the bundled Wireshark decoder), and a version is published only if it passes. Under the sanitizers every test's own timeout is multiplied by 4, and so are the subprocess timeouts inside the Python test scripts (`native/tests/sanitizer/sitecustomize.py`, on `PYTHONPATH` for sanitizer builds only). With `AIRWOLF_REALTIME=report`, as in the release job, the 10 tests labelled `realtime` (paced fake-HackRF runs asserting no queue drops, on-time writes, or followed BLE connection events arriving in their windows) still run and their sanitizer reports count, but their failures do not: an instrumented build on a shared 3-core runner cannot promise real-time pacing, and the four builds gate on it.

`native/fuzz` holds fuzz harnesses for parsers of untrusted input, in the standard `LLVMFuzzerTestOneInput` form:

- `fuzz_context.cpp`: packet-context files a person may open: EnOcean (AFER) and GPS (AWGP) contexts and LoRa (AWLR) metadata.
- `fuzz_frames.cpp`: frames from the air: BLE extended advertising headers and periodic ACAD, BLE CONNECT_IND, Wi-Fi A-MPDU and HT-SIG, EnOcean, DSRC and ESB.

Each harness can wrap its input in valid framing (pcap headers, magic numbers, CRCs) so mutations reach the parsing behind those checks; `native/fuzz/corpus` holds seeds. Apple Clang has no libFuzzer runtime, so by default the harnesses link a stand-alone driver: `ctest` (`native-fuzz-*`) replays the seeds and 20,000 seeded random mutations, without coverage guidance. Under `native:sanitize` this is a quick memory-safety regression check. For real fuzzing, configure with LLVM Clang and `-DAIRWOLF_LIBFUZZER=ON` (for example Homebrew `llvm` or Linux) together with `-DAIRWOLF_SANITIZE=ON`, then run `airwolf-fuzz-context native/fuzz/corpus/context`. The stand-alone driver writes a failing input to `fuzz-failure-<harness>.bin`; pass that file to the harness to reproduce it. On macOS, `brew install llvm` provides it:

```sh
cmake -S native -B native/build-fuzz -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_C_COMPILER=/opt/homebrew/opt/llvm/bin/clang -DCMAKE_CXX_COMPILER=/opt/homebrew/opt/llvm/bin/clang++ \
  -DAIRWOLF_LIBFUZZER=ON -DAIRWOLF_SANITIZE=ON -DAIRWOLF_WITH_LTE=OFF -DAIRWOLF_WITH_GPS=OFF \
  -DAIRWOLF_WITH_LORA=OFF -DAIRWOLF_WITH_IIO=OFF -DAIRWOLF_WITH_DISSECTOR=OFF
cmake --build native/build-fuzz --target airwolf-fuzz-context airwolf-fuzz-frames
cp -R native/fuzz/corpus/context /tmp/context   # libFuzzer adds to the directory it is given
native/build-fuzz/airwolf-fuzz-context /tmp/context -max_total_time=600 -max_len=4096
```

On 2026-12-08, 10 minutes per harness (1.5 million context inputs and 24 million frame inputs) found no fault. The corpus they grew, minimised with `-merge=1`, is the seed set in `native/fuzz/corpus`, so `ctest` replays that coverage without libFuzzer. The same day `clang-tidy` (LLVM 23) ran the static analyser and the bug-prone checks over the 19 native product sources. All 27 warnings were checked and none is a defect: the multiplications behind the widening casts are a few hundred at most, the divisions are intended midpoints, and the rest are analyser false positives.

`npm run native:tidy` repeats that check with the configuration in `native/.clang-tidy`: the analyser and the bug-prone checks that found nothing to excuse (the left-out checks and why are listed there). It reads `native/build`'s compile database, runs three files at a time (`AIRWOLF_JOBS`), takes about 6 minutes, and fails on any warning; pass file paths to check only those. A reviewed false positive gets `// NOLINT(check): reason` on the reported line. On macOS it needs `brew install llvm`, since Apple's toolchain has no clang-tidy. The Wireshark-based decoder (`airwolf-decode`) is not covered by these harnesses.

The JavaScript parsers that read untrusted input have their own fuzz test, `tests/fuzz-parsers.test.ts`, part of `npm test`. It covers capture files a person opens (`readPcap`, PCAP and PCAPNG) and the native workers' event stream (`eventReader` and the validators behind it). Seeds are real: 77 events recorded from the unit tests' native runs (`tests/fixtures/native-events.jsonl`, at least one per event type and packet protocol), and the captures written from them. Each run mutates 3,000 events and 3,000 captures from a fixed seed. A parser must accept an input or reject it with its own `Error`. A `TypeError` or `RangeError` means malformed input reached code that had not checked it. Every packet event the validator accepts must also become a frame in the window. For a longer run, set `AIRWOLF_FUZZ_RUNS=30000 AIRWOLF_FUZZ_SEED=7 npx vitest run tests/fuzz-parsers.test.ts`. Its first runs found:

- HRP UWB captures with a 4-octet FCS that Airwolf wrote but could not open again.
- A sweep validator that let bins that were not base64 through to the window's `atob`.
- Two validators that read a field before checking its type.

The native integration tests require `npm run native:build` first. Optional independent oracle tests using TShark skip when it is absent; TShark is never used by the app. `AIRWOLF_REFERENCE_CAPTURE` optionally points to a local BLE PCAP for comparison; `AIRWOLF_REFERENCE_REPORT` selects an aggregate JSON output path. Real captures and host-specific reports are excluded from Git. Do not add local radio captures to public commits accidentally.

`native-channel` exercises the actual offset/filter/decimator path with generated BLE, O-QPSK and EnOcean IQ, including DC and adjacent-channel blockers. `native/build/airwolf-channel-tests benchmark` measures filter plus decoder throughput on zero-valued input at 20 MS/s; it is a CPU benchmark, not USB or RF validation. It has no fixed CI speed threshold. Hardware validation must separately check decoded frames and queue-drop counters.

Native CLI:

```sh
native/build/bin/airwolf-radio --list
native/build/bin/airwolf-radio --decoder ble --frequency 2402000000 --sample-rate 8000000 --lna 24 --vga 24
native/build/bin/airwolf-radio --decoder ble --frequency 2402000000 --sample-rate 20000000 --lna 24 --vga 24 --ble-follow
```

Use `--serial FULL_HEX_SERIAL` to bind the native worker to a board. Without it, the worker requires exactly one discovered board; ambiguous, duplicate and disconnected selections fail before opening a device. Packets/spectrum carry the selected serial.

Windows adds `.exe`. The worker outputs newline-delimited JSON and stops on a stdin command, Ctrl+C or its `--duration-ms` limit. Headless use with closed stdin continues receiving. Electron passes `--stop-on-stdin-eof` so its control-pipe closure also stops the worker. `--simulate` generates a marked synthetic spectrum for tests; it cannot be combined with following. Fixed data reception accepts `--ble-access-address` and `--ble-crc-init` as **unsigned decimal** integers, plus `--ble-phy 1m|2m|coded`. The GUI accepts their hexadecimal forms.

`test:desktop` uses the real Electron host/preload/renderer and the native fake-USB binary. It checks capture/reload, missing acknowledgements, render exceptions and renderer crashes, including native device release. Test windows remain hidden. It requires a built frontend and native tests, and Xvfb on headless Linux.

It also injects packet batches into the real Electron window at 10 and 60 batches/s, with 16 packets per batch and a full 2,000-frame list. Forty wheel-up trials cover both table layouts, followed by keyboard, scrollbar and resume checks. Crash-loop coverage verifies that repeated renderer failures reach a bounded recovery prompt.

To check the actual installed app against a connected HackRF, run:

```sh
node tests/hardware/spectrum.mjs /Applications/Airwolf.app/Contents/MacOS/Airwolf
# Append a full device serial when more than one board is connected.
```

This receive-only test uses a temporary profile and verifies native tuning metadata, the painted frequency axis and the RX-center label in both channel-centered and Full capture views. It covers every BLE channel and 2.4 GHz 802.15.4 channel at 8 MS/s, all four rates on BLE advertising channels, and the other rates on 802.15.4 channel 26. It saves a report and live channel-37 screenshot under `.local/`. These checks verify tuning and display geometry; they do not measure analog passband, blocker rejection or receiver sensitivity.

## CPU profiling

Build once, then run without concurrent builds/tests:

```sh
npm run build
npm run benchmark:cpu -- --hardware --profile --seconds 15 --output .local/cpu.json
# Optional: benchmark the installed binary with --app /Applications/Airwolf.app/Contents/MacOS/Airwolf
```

Without `--hardware`, the benchmark runs idle, a synthetic 8 MS/s / 4 MHz spectrum view, and packet-load cases without opening a radio. Each benchmark uses a temporary browser profile. Hardware cases use receive-only BLE advertising channel 37 at 8/20 MS/s, spectrum-only reception at 20 MS/s, and a hidden-spectrum comparison. Use `--serial FULL_SERIAL` when multiple boards are connected. Synthetic traffic bypasses RF decoding and native event validation, but passes through the target build’s packet relay and real Electron IPC/preload/React. Input arrives in groups of 16 packets; the display retains 2,000 frames.

CPU percentages are deltas of cumulative CPU time divided by elapsed wall time: **100% means one logical core**, not the whole machine. Electron's Browser/Tab/GPU process CPU and the native receiver are reported separately; GPU process CPU is not GPU utilization. Native CPU/RSS comes from `ps` on macOS/Linux or PowerShell on Windows. Each case warms for 1.5 seconds before measurement. `--profile` collects a separate three-second Chromium CPU profile, plus a native `sample` stack profile on macOS, after the measurement window. Reports/profiles stay in ignored `.local/` and contain no packet bytes or device serials.

On an Apple M5 Mac with 16 GB RAM, ten-second samples on 2026-11-12 compared commit `5690539` with the subsequent display/search optimizations. Total CPU across application processes was:

| Scenario                                | Before | After |
| --------------------------------------- | -----: | ----: |
| Capture stopped, spectrum visible       |  21.0% |  0.1% |
| Spectrum only, 20 MS/s                  |  28.3% | 14.3% |
| BLE, 8 MS/s                             |  52.3% | 43.3% |
| BLE, 20 MS/s                            |  76.5% | 62.6% |
| BLE, 20 MS/s, spectrum hidden           |  62.7% | 61.1% |
| Synthetic 10 batches/s (~160 packets/s) |  17.2% | 14.1% |
| Synthetic 60 batches/s (~940 packets/s) |  42.7% | 36.3% |

These are short diagnostic runs on one host, not portable performance guarantees or controlled RF comparisons: live packet rates varied between runs. Both hardware runs reported zero native sample/packet queue drops; no renderer tasks over 50 ms were observed during the measurement windows. Idle repeats before the change ranged from 17–25% CPU. Profiles identified continuous repainting of static waterfall data, thousands of per-cell canvas draw calls, and search-text construction on every batch despite an empty filter. The display now paints on data/settings/resize changes, uses a bitmap for the waterfall, and skips text processing when no search is active. Native filtering dominated active DSP samples; it used roughly 33–37% of a core at 20 MS/s. Remaining UI work is principally table layout/rendering as packets arrive. No DSP algorithms were changed for this optimization.

### Continuous spectrum and native DSP cost

The subsequent spectrum change replaces one 2,048-sample snapshot per display update with consecutive FFT windows and peak accumulation. The previous time coverage was only about 0.4% at 8 MS/s and 0.15% at 20 MS/s. FFT butterflies and the channel FIR now use NEON on ARM or SSE2 on x64, with a scalar fallback. Twiddles are precomputed, filter ring indexing avoids per-sample division, and dB conversion happens at display cadence. The waterfall updates one bitmap row per incoming spectrum and rebuilds history only when display settings change.

`native-core` compares all 2,048 bins against an independent double-precision direct DFT of quantized mixed/off-bin tones (maximum observed error 0.0024 dB), and checks a short burst between the old snapshot instants, arbitrary chunking and sample gaps. Spectrum events include `spectrumWindows`; their sample range covers those complete windows. Older single-window events remain accepted.

Run `native/build/airwolf-dsp-benchmark` for deterministic noise through the actual spectrum/filter/decoder path. It reports throughput and estimated percentage of one core at each input rate, excluding USB, IPC and UI. On this Apple M5, identical 52.4-million-sample runs compared `b4e2f01` (sparse snapshots) with continuous FFT plus SIMD filtering:

| Native DSP workload    | Before | After |
| ---------------------- | -----: | ----: |
| BLE 1M, 8 MS/s         |  12.3% |  7.1% |
| BLE 1M, 20 MS/s        |  29.8% | 17.2% |
| Spectrum only, 8 MS/s  |  0.04% |  2.1% |
| Spectrum only, 20 MS/s |  0.04% |  5.2% |

These are processing-time estimates from an offline deterministic input, not whole-application or live-radio CPU measurements. Full spectrum coverage costs additional work when no decoder is running; the faster filter more than offsets that cost in these BLE runs. The older benchmark can be built with `AIRWOLF_BENCHMARK_SNAPSHOT` against the prior source headers for comparison.

### Receiver sensitivity regressions

The independent Python transmitter supplied with the reception review now lives in [`native/tests/independent`](../native/tests/independent/README.md). It generates fractional symbol timing, AWGN and carrier/clock errors without production signal-generation helpers. Release builds run its known-answer and reception checks on every target; install its NumPy/SciPy requirements locally to enable the CTest suite.

Uncoded BLE now estimates carrier offset and deviation from the known access-address symbols, then uses that threshold for the packet. It still requires all 32 address bits to match after correction. O-QPSK uses a chip-delayed complex product and soft correlation against the spreading sequences. LE Coded keeps symbol confidence for access detection, CI selection and Viterbi decoding; its displayed FEC count remains hard symbol differences, not an estimated BER. LE 2M/O-QPSK keep at least four samples per symbol/chip: 8, 10, 8 and 10 MS/s DSP rates for 8, 10, 16 and 20 MS/s acquisition respectively.

Seeded independent results on all four input rates:

| Case                                                       | Previous receiver | Revised receiver |
| ---------------------------------------------------------- | ----------------: | ---------------: |
| LE 1M, +150 kHz carrier error, 16 dB Eb/N0, 60 frames/rate |                0% |       91.7–96.7% |
| O-QPSK, 14 dB Eb/N0, 60 frames/rate                        |                0% |             100% |
| Coded S8, 7 dB on-air Es/N0, 40 frames/rate                |                0% |             100% |

Clean LE 2M at +/-250 kHz and maximum-length O-QPSK at +/-80 ppm also recover every frame in the independent regression set. The ACK fixture now uses the independently checked `31 a4` FCS for `02 00 01`. These results do not establish the theoretical sensitivity limit or hardware performance. There is no resampling symbol-clock loop; LE Coded follows clock drift by moving a reception one sample phase at a time (see [native validation](native-validation.md#packet-in-packet-and-le-coded-tracking--2026-11-21)).

The receiver keeps libhackrf's default analog filter for every decoder (6 MHz at 8 MS/s, 7 MHz at 10 MS/s). An earlier build widened it to 7/8 MHz for O-QPSK. That was reversed after measuring a HackRF One r9: with no signal and LNA/VGA at 40 dB, one-second captures at 20 MS/s for each filter setting were compared with a 28 MHz reference, using the median spectrum. The 6 MHz setting was 1.3 dB down at 3.0 MHz and 2.9 dB down at 3.5 MHz, the outer edge of an O-QPSK channel offset by 2 MHz. At 4.5/5/6 MHz, the band that aliases onto that channel at 8 MS/s, it rejected 10/14/17 dB against 5.5/9/14 dB for the 7 MHz setting. The method's floor is about 18 dB, so stronger rejection is not resolved, and this is one board. [HackRF's sampling/filter guidance](https://hackrf.readthedocs.io/en/stable/sampling_rate.html) explains why digital filtering cannot remove signals already aliased by the ADC. Fake-USB tests verify that no decoder overrides the filter.

O-QPSK data symbols are now detected coherently. A differential correlation only screens for the preamble; the receiver then searches carrier offset over about ±267 kHz on the matched chip samples, refines it across the remaining preamble symbols, and correlates each 31-chip symbol against the phase path of all 16 sequences. Only the correlation magnitude is used, so carrier phase is not tracked between symbols. Preamble and SFD symbols must exceed a normalized score; a frame whose score stays low for three symbols is abandoned. A frame follows transmitter clock drift by moving to the adjacent sample phase when that phase has correlated better; it never replaces a phase that is decoding a different frame. Independent sweeps of 100 frames per case recover 96–99% at 9 dB Eb/N0 and 99–100% at 10 dB at all four rates and 0/−200/+250 kHz offset; the previous differential receiver needed about 13 dB. Maximum-length frames with ±80 ppm clock error recover 100% clean and 98–100% at 11 dB. CI gates 10 dB at 90% and drift at 11 dB at 75%. Four seconds of quantized Gaussian noise must still produce zero frames and candidates. There is no equalizer or multipath handling, and no over-the-air 802.15.4 measurement: a live receive-only check found no 802.15.4 traffic in range and produced no false candidates.

### Peak and mean spectrum detectors

Every spectrum event carries both per-bin peaks (`bins`) and mean linear powers converted to dB (`meanBins`) over the same `spectrumWindows` interval. Both accumulators reset on sample gaps. Mean is calculated before conversion to dB, including quiet windows; it is not temporal smoothing of peaks. The renderer switches without retuning and clears prior detector history. Its mean waterfall also averages linear powers when combining bins into pixels, avoiding a second peak detector. Older workers without `meanBins` remain usable in Peak mode and explicitly report Mean as unavailable.

The original mean-detector regression checked a one-window burst among 260 non-overlapping windows, arbitrary USB chunking and gaps, as well as known-variance noise against Hann equivalent noise bandwidth. In that original seeded noise test, mean power stayed near -45.29 dBFS/bin for 10, 260 and 700 windows. The peak bias is 4.66, 7.89 and 8.53 dB respectively. Tone normalization is unchanged. These are synthetic uncalibrated noise measurements; dBFS/bin still depends on FFT bandwidth and receiver gain.

A follow-up ten-second hardware comparison on this Mac (`c6b3d09` → `9e9c4f7`) measured 34.6% → 35.0% of one core for BLE at 8 MS/s / 4 MHz, and 48.4% → 49.1% at 20 MS/s / 10 MHz. Packet rates varied from 24–28/s, so these small differences are within the limits of an uncontrolled RF comparison. Both runs reported no queue drops. With identical synthetic spectrum input and no radio, Peak used 10.8% and Mean 12.1% total application CPU in the new build. The separate live acceptance test received 152 packets with Mean selected, no queue drops and no renderer errors. The HackRF accepted all revised O-QPSK/BLE analog configurations at 8/10 MS/s; that verifies configuration and streaming, not their passband or interference rejection.

With these sensitivity changes included, the same offline BLE 1M DSP benchmark uses approximately 9.1% of one core at 8 MS/s and 19.0% at 20 MS/s, versus 12.3% and 29.8% before the continuous-spectrum/filter changes. Those figures exclude Electron/USB and differ from whole-application CPU usage.

A separate ten-second Electron test of identical synthetic spectrum IPC at 8 MS/s / 4 MHz, about 15 updates/s, measured 10.4% total application CPU before and 7.0% after (100% = one core). This opens no radio and excludes native DSP. The direct-IPC stress test still used about 38% at roughly 945 packets/s; that isolated packet-table redraws as a separate cost.

### Packet delivery pacing

The host coalesces packet delivery into at most 20 display updates per second, with batches up to 512 packets, a bounded 2,000-packet queue and one acknowledged batch in flight. Packets remain ordered, overflow remains counted, and the final queued batch drains even when reception stops. Reload/crash resets cancel pending timers. This does not throttle acquisition or native decoding.

The CPU benchmark now loads the actual packet relay from the target app; `--packets-only` runs just these cases. Matched ten-second tests against the previously installed build on this Mac measured:

| Synthetic input, 2,000 retained rows | Before | After | Display batches/s after |
| ------------------------------------ | -----: | ----: | ----------------------: |
| About 160 packets/s                  |  14.9% |  7.4% |                    10.0 |
| About 947 packets/s                  |  58.4% | 21.9% |                    19.7 |

These are total Electron process CPU, with 100% representing one core; no radio is opened. Both runs reported zero host packet drops and no renderer tasks over 50 ms. The old relay often delivered the first packet separately from the remaining 15, producing about 118 batches/s in the 60-input-batches/s case. The new relay coalesces those arrivals before sending and bounds subsequent update cadence. These figures are distinct from the earlier benchmark that injected batches directly into IPC.

Re-measured on 2026-12-07 (same Mac model, macOS 27.2), the 7.4% figure did not reproduce for the same build `c6b3d09`: three ten-second runs gave medians of 16.9% and 22.9% for the two rows above. Whole-app CPU on this Mac moves by a third between sessions: the installed preview.3 measured 33.9% at about 947 packets/s in the morning and 25.0% in the afternoon. Compare builds only when they are measured alternately in the same session. A bisect over the 505 commits between `c6b3d09` and `b08df76` found no single change that raised renderer CPU.

The benchmark now starts measuring after the intro animation has gone, so its idle case reads 0.2–0.3%. It also reports renderer work per second from Chromium's performance counters (`renderer` in each result: layouts, layout, style, script and task milliseconds). These depend far less on machine load. At about 947 packets/s the renderer does one layout per packet batch (about 20 per second), costing about 1.5 ms each. Rendering the newest rows directly while following, and CSS containment on the packet list, were both tried and changed none of these counters.

### Installed application with a real HackRF

Ten-second measurements on the same Mac compared the previously installed `b4e2f01` with installed `c6b3d09`, including all sensitivity, continuous-spectrum and packet-pacing changes. Both used BLE advertising channel 37, LNA/VGA gains of 24 dB and separate temporary application profiles. The benchmark explicitly sets a 4 MHz display span at 8 MS/s; at 20 MS/s the same zoom setting shows 10 MHz.

| Case                              | Before, one-core CPU | After, one-core CPU |
| --------------------------------- | -------------------: | ------------------: |
| Idle                              |                 0.2% |                0.1% |
| Spectrum only, 20 MS/s            |                11.6% |               13.7% |
| BLE, 8 MS/s, 4 MHz display span   |                48.0% |               32.3% |
| BLE, 20 MS/s, 10 MHz display span |                66.6% |               65.3% |
| BLE, 20 MS/s, spectrum hidden     |                65.7% |               51.5% |

These are short, uncontrolled RF comparisons: observed BLE packet rates ranged from about 44 to 54 packets/s. Every case reported zero host/native packet queue drops and native sample queue drops, with no renderer tasks over 50 ms. Continuous FFT coverage adds DSP work, so CPU does not fall in every configuration; spectrum-only CPU increased and the visible 20 MS/s case was roughly unchanged.

The installed-app hardware acceptance check received 193 packets, including CRC-valid BLE frames. It verified 8/20 MS/s live reception, channel/gain changes, display controls, spectrum resizing, stable explicit packet selection, no dissection before selection and PCAP export. Acquisition advanced by 59.1 million samples while the renderer was blocked for three seconds; queues reported no drops and stopping took 16 ms. This checks reception and application behavior, not calibrated sensitivity or analog filter response. Desktop and hardware tests now use isolated profiles so they do not change the user's saved settings.

`AIRWOLF_RADIO_PATH` overrides the receiver executable for development; `AIRFRAME_RADIO_PATH` remains accepted. `AIRWOLF_DECODER_PATH` overrides the native packet worker for tests/development. `AIRWOLF_TSHARK` applies only to the optional independent test oracle. Native sample/packet queues are bounded. IQ recording is bounded to 256 MiB per take and ends on a sample gap; it is not an unlimited lossless recorder.

### Memory soak

`node tests/performance/soak.mjs --minutes 60` (after `npm run build`) runs the desktop app with a continuous source and samples the resident memory of every Airwolf process (main, renderer, GPU, native workers) once a minute. It reports quarter means and the renderer's JS heap; with a HackRF attached, `--source live --protocol ble` adds the native receiver and USB, and `--output file.json` keeps every sample. On macOS, RSS moves by 10-20 MiB as pages are compressed and reclaimed, so read the quarter means rather than single samples: a leak raises each one.

On 2026-12-08 (M5, 16 GB, default 2,000-frame history, Zigbee demo for 60 minutes, about 2.2 frames/s), the history filled at minute 15 and memory then held. Quarter means were 230, 169, 154 and 162 MiB in total (renderer about 100 MiB), and the JS heap stayed at 10-13 MiB (slope −0.4 MiB/h over the second half). This covers the window, packet list, inspector and spectrum with the demo source only. Not yet measured: a live receiver, the 20,000-frame maximum history, and runs of several hours.

## Packages

```sh
npm run package:dir
npm run package:smoke
# Run on a matching host/architecture:
npm run package -- --win nsis --x64
npm run package -- --linux deb --x64
npm run package -- --mac dmg zip --arm64
npm run package -- --mac dmg zip --x64
```

`stage-native.mjs` creates a fresh `native/staged` folder containing only the current worker and its dependencies. On macOS it copies dependent dylibs, rewrites their load paths relative to the executable, checks for leaked Homebrew paths and applies ad-hoc signatures. On Windows it recursively resolves native DLL imports and copies non-system DLLs. Debian uses declared apt dependencies. Staging and packaged smoke tests run the worker with a restricted PATH so an installed SDK cannot conceal a missing runtime library.

The package includes the user guide and third-party notices. `after-pack.cjs` records output paths for the desktop smoke test, which launches the actual packaged Electron app and verifies its logo, demo, preload API and native worker. Linux CI uses Xvfb. Installers appear in `release/`.

Preview installers are unsigned and macOS packages are not notarized. Signing/notarization credentials are not configured in the repository; setting up trusted production distribution remains separate work.

## GitHub Actions / releases

`.github/workflows/check.yml` builds four targets: Windows x64, Debian x64, macOS Apple Silicon, and macOS Intel. Each runs parser tests, native DSP/transport tests, UI tests, packaging and a packaged-app smoke test. A successful run uploads installable artifacts for 30 days. It runs only for version tags or when started by hand: pushes and pull requests do not start CI. Before merging, run the relevant suites locally, including `npm run format:check`. CI hardware enumeration is a library-loading check, not an RF reception test.

To publish a version:

1. Update `version` in `package.json` and `package-lock.json`, and update `docs/release-notes.md`.
2. Commit, then push a tag matching the exact package version, for example `v0.1.0-preview.2`.
3. The tag workflow requires all four builds, the LTE ThreadSanitizer job and the native ASan/UBSan job to succeed before publishing installers, the user guide and SHA-256 checksums. Run `AIRWOLF_WITH_DISSECTOR=0 npm run native:sanitize` before tagging: a failure there blocks the release. Run `scripts/linux-check.sh` too (see below): the Debian job fails the tag the same way. Every version tag, including previews such as `-preview.N`, is published as the Latest release.

The release job has `contents: write`; ordinary builds have read-only repository permissions. There is no release token stored in the source. Failed builds retain test diagnostics as separate artifacts.

For the first preview, installers may also be published from the already-verified main-branch run with the release tag targeting that exact commit. Never attach binaries from a different commit to a version tag.

### Checking Linux before a tag

`scripts/linux-check.sh` runs the Debian x64 job of `check.yml` on a Mac, in a throwaway Debian 12 container, so a Linux failure shows up before the tag instead of in the tag run. It needs Apple's `container` (`brew install container`, macOS 26 on Apple Silicon), about 20 GiB of free disk and network access.

```sh
scripts/linux-check.sh            # amd64 under Rosetta, like the release package: about 70 minutes
scripts/linux-check.sh --arm64    # native, faster, but not the architecture that ships
```

It checks the committed `HEAD` from a git bundle, so unpushed commits work and uncommitted changes are left out. The steps match the CI job: Debian packages, Node.js 24, `npm ci`, format and lint, the native build, both ctest runs, vitest, the Playwright UI tests, the `.deb` package installed with `apt-get`, the installed-app smoke test, the desktop tests and real-time GPS under Xvfb. Keep them in step when the Debian job changes. The container is deleted afterwards; the summary is printed and the log and `.deb` stay in the output directory it names.

Windows has no local equivalent: the tag run is its first check, so read Windows-specific changes (paths, process handling, MSYS2 packages) closely before tagging.

### Code signing

Without credentials, tag builds publish unsigned installers, as before: Gatekeeper and SmartScreen warn on first launch. Signing switches on per platform when its credentials exist. `scripts/package-release.mjs` passes them only to electron-builder, with `scripts/signing-config.cjs` (the `package.json` build settings plus signing). `scripts/verify-signing.mjs` then fails the build unless every shipped executable and library is signed. A partly configured platform fails the build instead of shipping unsigned.

Credentials live in a GitHub environment named `release` (Settings → Environments). Restrict its deployments to tags matching `v*`, so pull request and branch workflows cannot read them, even if a pull request edits the workflow. The build job uses that environment only on version tags.

**macOS** (Apple Developer Program, Developer ID):

| Environment secret           | Value                                                                |
| ---------------------------- | -------------------------------------------------------------------- |
| `MAC_CERTIFICATE_P12_BASE64` | Developer ID Application certificate and private key, `.p12`, base64 |
| `MAC_CERTIFICATE_PASSWORD`   | The `.p12` export password                                           |
| `APPLE_API_KEY_P8`           | App Store Connect API key (`AuthKey_….p8` contents)                  |
| `APPLE_API_KEY_ID`           | That key's ID                                                        |
| `APPLE_API_ISSUER`           | The issuer ID shown with App Store Connect API keys                  |

electron-builder signs every Mach-O file in the bundle, including the radio workers and dylibs under `Resources/native`, with the hardened runtime and its default Electron entitlements. It then notarizes the app and staples the ticket. The verification step requires a strict deep `codesign` check, Gatekeeper acceptance, a stapled ticket, and a Team ID plus hardened runtime on each native binary. The `.dmg` itself stays unsigned; the app inside is notarized.

**Windows** (Azure Trusted Signing):

| Environment secret    | Value                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `AZURE_TENANT_ID`     | Tenant of the app registration                                                                |
| `AZURE_CLIENT_ID`     | App registration (service principal) with the Trusted Signing Certificate Profile Signer role |
| `AZURE_CLIENT_SECRET` | Its client secret                                                                             |

| Environment variable      | Value                                                                    |
| ------------------------- | ------------------------------------------------------------------------ |
| `AZURE_SIGNING_ENDPOINT`  | Account region endpoint, for example `https://weu.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT`   | Trusted Signing account name                                             |
| `AZURE_SIGNING_PROFILE`   | Certificate profile name                                                 |
| `AZURE_SIGNING_PUBLISHER` | The certificate subject's common name, exactly                           |

The installer, `Airwolf.exe`, and every `.exe` and `.dll` under `resources/native` are signed, and the verification step requires a valid Authenticode signature on each. SmartScreen reputation still builds per publisher over downloads, so early signed releases may still show a prompt.

Once both platforms are configured, set the `release` environment variable `AIRWOLF_REQUIRE_SIGNING` to `1`. A tag build then fails rather than publishing an unsigned Windows or macOS installer.

## Bundled packet decoder

`npm run native:deps` downloads Wireshark 4.6.9 with a pinned SHA-512 checksum and compiles only epan, wiretap and wsutil into `native/decoder-deps/install`. The first build needs network access and takes several minutes; later builds reuse it. All optional applications, capture tools, GUI dependencies, Lua and plugins are disabled. `AIRWOLF_BUILD_JOBS` controls parallel compilation (default 4). Do not substitute a system Wireshark ABI. `npm run native:build` then compiles Airwolf's own targets with 4 jobs: with the Makefile generator a bare `--parallel` is an unbounded `make -j`, which ran an 8 GiB Debian 12 machine out of memory under GCC.

CMake validates the decoder cache receipt against the current source, recipe and patch hashes when configuring and before building the decoder or its crypto test. A stale cache fails with rebuild guidance. If the dependency-cache symlink changes after configuration, reconfigure CMake so both the verified cache and library paths are refreshed. Dependency preparation, native builds and source packaging share the same recipe check.

`native/decoder/CMakeLists.txt` builds the separate GPL-2.0-or-later `airwolf-decode` worker. It accepts bounded binary packet-context requests over stdin and emits one JSON response per request. A warm worker is reused between selections and released after 15 seconds idle. Requests time out after 15 seconds; changing selection cancels pending work. A receive session does not spawn this worker until a packet is chosen. The application uses no temporary PCAP files and no external analysis process.

Package staging rewrites native loader paths and includes dependent libraries. The package smoke test restricts PATH and checks real Zigbee ZCL and BLE ATT decoding and original-byte mappings, in addition to receiver loading. Build artifacts include the pinned decoder source archive, worker source, build instructions and third-party notices.

`npm run benchmark:dissection` measures cold startup and repeated selected-packet requests with 1, 2,000 and 10,000 small BLE ATT packets of context, then verifies idle exit. An Apple Silicon run on 2026-11-13 measured median request times of 0.4 / 5.2 / 22 ms and about 81–87 MiB resident memory. These are synthetic packet-dissection measurements, not RF decoding throughput or whole-app CPU usage; long/reassembled or malformed captures can cost more.

## Native Wi-Fi, BLE extended advertising and LTE broadcast reception

`native/src/wifi.hpp` receives 20 MHz non-HT OFDM and single-stream HT20 (MCS 0–7, mixed and greenfield, BCC and LDPC, A-MPDU; see [HT20 reception](wifi-ht-validation.md)) directly from signed IQ; 2.4 GHz adds DSSS/CCK. It performs STF/LTF acquisition, carrier correction, pilot-based phase/timing correction, soft demapping, depuncturing, Viterbi decoding, descrambling and CRC32. `native/tests/independent/wifi.py` generates waveforms independently in NumPy and uses zlib for FCS. It covers all eight rates, maximum PSDUs, frequency/clock error, fractional timing, invalid FCS, closely spaced short ACKs, noise, DC and CW. The full-rate maximum-length workload must also be benchmarked; passing individual packets does not prove sustained line-rate processing. `airwolf-wifi-benchmark input.iq repetitions` reports actual receive throughput without file I/O in its timed loop.

`native/src/wifi_receiver.hpp` combines OFDM with the native DSSS/CCK path on 2.4 GHz. `wifi_dsss.hpp` uses a fractional half-chip grid, Barker acquisition, PLCP CRC16, DBPSK/DQPSK or CCK demodulation, carrier/timing tracking and CRC32. Long/short preambles and 1/2/5.5/11 Mb/s have 42 independently generated impairment/length cases plus 32 pinned external transmitter fixtures. Production IQ replay verifies the original bytes, actual PHY, rate, preamble and FCS, including refusal of DSSS on 5 GHz. Stream tests cover one-sample chunks, gaps, reset, truncation and EOF. Negative gates cover corrupt PLCP, MAC FCS, unsupported PBCC, noise and recovery-budget exhaustion. A short trained equalizer (three taps per half-chip phase, ±1 chip) can retry difficult CCK frames after CRC failure; only a complete valid CRC replaces the failed result. The retry matches each symbol's samples to the estimated channel once, then scores all codewords with the fast CCK transform against per-frame codeword energies, so it makes the same decisions as an exhaustive search at about one ninth of the cost (about 2.2× real time per retried sample on Apple M-series). A sample-based work budget bounds retries to roughly 7% of one core under continuous damaged traffic. With an echo at 0.6 relative amplitude 100 ns late, 40 back-to-back 1000-byte 11 Mb/s frames all recover (8 of 40 before), and the independent test pins that burst. The same echo at 150 or 200 ns decodes 40 of 40 with or without this change; at 300 ns about half the frames still fail (22 of 40, 21 before). Native DSP remains independent of the renderer.

`native-wifi-recorded` also replays seven checksum-pinned OpenOFDM conducted captures, covering 6–48 Mb/s and recovering a 130-packet CRC-valid baseline. Every FCS is independently recomputed with zlib. These external recordings exposed reversed SIGNAL RATE bits that both the receiver and the generated fixtures originally contained; both mappings are corrected. The capture baseline pins exact bytes and rate ordering without claiming that every original packet was recovered. See `native/tests/fixtures/openofdm/README.md` for provenance and limits. Persistent periodic interference is rejected before the expensive LTF search.

Wi-Fi DATA recovery can retry a failed burst with a confidence-weighted phase fit from tentative constellation decisions, then smoothed pilot phase/timing. A retry replaces bytes only after the complete MAC CRC32 passes; it never changes a previously valid result. Additional trellis work has a deterministic airtime budget, with enough initial credit for thirty-two maximum-length attempts and one new bit of credit per input sample. `recoveryAttempts` and `recoveryBudgetSkips` are reported by the standalone benchmark. An exact convolutional codeword with valid SERVICE/tail and a failed MAC CRC is retained as a failed frame without redundant FEC retries. Thus a bad checksum is not silently repaired or reclassified as valid.

`native-wifi-recovery` independently generates a narrowband interferer appearing after channel estimation on each of the four pilot carriers, across three phases and 6/12/24/36/48/54 Mb/s. It gates exact recovered PSDUs and CRCs, deliberately corrupt MAC checksums, and a continuous difficult-packet workload that must exercise the recovery budget. This is a fixed impairment regression, not a calibrated sensitivity claim or evidence for unsupported Wi-Fi PHYs. The phase-fit derivation and license are recorded in `THIRD_PARTY_NOTICES.md`.

`native/tests/independent/ble_extended.py` exercises primary and secondary extended advertising on all supported PHYs/input rates, including 255-byte payloads. The advertising access address determines framing; secondary advertising is explicitly selected rather than mistaken for connection data. Existing independent sensitivity gates remain required.

`node scripts/prepare-lte.mjs` fetches checksum-pinned srsRAN PHY source and applies the recorded portability patches. Install **FFTW3f development libraries** (`brew install fftw`, Debian `libfftw3-dev`, MSYS2 `mingw-w64-ucrt-x86_64-fftw`). The separate `airwolf-lte-radio` owns libhackrf acquisition and emits spectrum/decoded MIB events. A two-stage front end (`native/lte/front_end.hpp`: a folding Kaiser channel FIR, then a Kaiser polyphase rational stage, each designed for 85 dB) produces 1.92 MS/s for cell search/PBCH, with at least 80 dB of measured stopband at every input rate; SI snapshots use the separate full-band `band_resampler.hpp`. The bounded decode queue resets on discontinuities and counts drops; IQ never crosses Electron IPC. The build uses baseline AArch64 NEON for upstream vector primitives and portable upstream error correction, never `-march=native`; see the measured regression limits in native-validation.md. `native/lte/tests/broadcast.py` checks the path at all four rates with CFO/noise/DC and several PCIs/advertised bandwidths, using the pinned library's transmitter. That shared TX/RX test is not independent conformance evidence. LTE's source/license bundle is separate from the packet inspector's GPL sources; see THIRD_PARTY_NOTICES.md. Downlink SI-RNTI and P-RNTI PDSCH (system information and paging) are decoded as described in the user guide; UE user data, uplink and NR are not implemented.

LTE cell search cycles digital carrier hypotheses in 15 kHz steps through ±75 kHz; the fractional estimator handles the residual. Generated integration tests include ±18 kHz error and arbitrary stream start phase. The synchronizer can discard samples without a timestamp destination; the callback handles that null pointer. Early hardware checks at guessed LTE centers found no MIBs. The later [live carrier and frame replay checks](native-validation.md#live-carrier-search-and-selected-frame-replay) recovered LTE broadcast MIBs at 2660 MHz and Wi-Fi OFDM control frames at 5300 MHz. These remain limited reception observations, not full-protocol acceptance.

`native-lte-recorded` feeds public FDD and TDD HackRF recordings through all four input rates. It verifies recovered MIBs, PCI, duplex mode, advertised bandwidth, antenna ports, spare bits and sample ranges. The recordings exposed repeated timing resets and selection by raw peak power. The wrapper now retains synchronization between PBCH observations, ranks candidates by correlation quality/identity consistency, and compares frequency hypotheses against the same bounded 300 ms native IQ history (4.6 MB). CRC success remains required before publishing. Provenance and a reproducible narrowband extraction recipe are in `native/tests/fixtures/lte-cell-scanner`. These recorded-signal checks provide independent input evidence; they do not establish calibrated sensitivity or complete cell recovery under interference. An additional exploratory FDD recording remains unreliable across input rates and is not a conformance claim.

The recorded LTE correctness suite uses one-third-speed playback on CI; a case that still drops samples on a slow runner is retried at half the pace, down to 1/24 of real time, with the same assertions (the macOS Intel runner once dropped samples on the TDD recording at 20 MS/s). Pass `1` as the final argument to `native/lte/tests/recorded.py` for real-time pacing; that is never relaxed. IQ values and RF sample-rate metadata are identical. Local real-time replay passed at all rates, but the slower Apple Silicon CI runner overran during higher-rate cell acquisition. Generated LTE broadcast tests retain real-time pacing. LTE therefore defaults to 8 MS/s for MIB reception; selecting 16/20 MS/s for a wider spectrum needs more CPU. The native decoder queue is bounded to half a second of unread samples, coalesces small input chunks, and reports drops instead of hiding overload.

A local Apple Silicon benchmark on 2026-11-13 processed 1,000 consecutive maximum-length 54 Mb/s PSDUs at about **25.5 MS/s**, or **24.2 MS/s including the continuous spectrum FFT**, versus 20 MS/s input. The initial soft-only implementation measured about 15 MS/s. The fast path is accepted only after SERVICE/tail checks and a valid full MAC FCS; failures use soft Viterbi decoding. Independent fixtures inject coded-bit errors to test that fallback. Weak/corrupt saturated traffic can still cost more than this clean benchmark; dropped-sample counters remain the indication of overload. These figures exclude USB, Electron and rendering and are not a whole-app CPU measurement.

### Native performance and RF validation, 14 November 2026

See [native validation](native-validation.md) for the optimized FIR, the LTE front end's history (the 24/25 resampler it replaced), Wi-Fi acquisition, overlapping spectrum tests, RFwatch review and hardware evidence. Earlier timing tables above describe their named historical revisions; they do not include the new 50% FFT overlap.

### IQ selection replay

`airwolf-iq decode FILE FIRST COUNT PROTOCOL RATE_HZ CHANNEL_HZ LO_HZ PHY AA CRC_INIT`
feeds only the requested original ci8 sample range through the production receiver.
`FIRST` is a file-relative complex sample index; `COUNT` is a complex sample count.
No implicit pre-roll, annotations, or USB device are used. The response carries
source-relative sample ranges, recovered bytes, native integrity and elapsed DSP
time. LTE uses the same command on the separately linked `airwolf-lte-radio`.
Its offline queue waits for the decoder; the live queue retains drop accounting.
SIGTERM cancels file replay without opening or stopping a radio.

Electron validates replay metadata and matches references using both overlapping
sample intervals and exact bytes. Selection changes cancel obsolete work; leaving
the editor cancels waveform analysis too. Timeline and detail summaries have
separate cancellation slots. The renderer receives bounded plot summaries and at
most 256 recovered frames, never full IQ or JavaScript FFT/PHY work. Detailed
native field dissection is requested only for the explicitly inspected result.

`native-iq-selection-replay` covers exact independent BLE, Wi-Fi, WPAN and Zigbee
fixtures; incomplete/noise selections; failed FCS; absolute sample positions;
invalid tuning; and bounded, lossless offline LTE replay. LTE's generated fixture
shares its PHY library and is not an independent oracle. `tests/desktop/iq.mjs`
covers trimming away a valid frame, clearing stale inspector results, restoring
context, exact exports, and bounded canvas layout at laptop and desktop sizes.
`tests/desktop/reception.mjs` checks in-app replay and byte equality for all five
profiles. `tests/hardware/frame-iq.mjs` performs the equivalent receive-only
workflow on a real receiver and keeps recordings under ignored `.local/` paths.

## GPS native worker

`npm run native:deps` prepares pinned PocketSDR/RTKLIB sources; the native build
adds `airwolf-gps-radio`. `AIRWOLF_WITH_GPS=OFF` disables this dependency for
focused builds. GPS acquisition/filtering/tracking and selected navigation
inspection run in C/C++; no Python, WebAssembly or external receiver executable
is used at runtime. FFTW3f and libusb development packages come from the same
platform dependencies as the existing workers. `scripts/stage-native.mjs`,
package smoke checks and all four CI targets include the GPS binary. See
[GPS validation](gps.md) and `native/gps/tests` for deterministic RF/word gates.

### IQ library state delivery

Library state and capture-status events contain take summaries and packet counts,
not every recording's packet bytes. The IQ editor requests the selected take
through `iq:take`, retaining one loaded packet set and rejecting stale asynchronous
replies after another take is selected. Unrelated library/status updates do not
restart its waveform analysis or decode. The host's original packet observations
remain available for exports and replay matching. Unit tests bound event size with
multiple populated takes; a UI test covers delayed selection replies and confirms
that no frame is decoded merely by opening the library.

### Reception impairment and survey checks (2026-11-18)

The native impairment gates now cover GPS near/far acquisition (including every
confirmed PRN status), weak navigation, narrowband interference and impulsive
noise; LTE echoes inside the cyclic prefix; and LoRa weak packets and a stronger
later packet on the same spreading factor. These are generated IQ regressions,
not hardware sensitivity certification. GPS preserves original IQ while filtering
interference on its acquisition path. LTE retains acquisition/tracking thresholds;
its peak clustering only changes the wide acquisition search. The Viterbi fast
path is checked against the original arithmetic on 1,200 soft/noise/tie streams,
including long and fragmented updates.

`native/lte/tests/benchmark.py native/build --output report.json
--load-processes 6 --repetitions 9 --require-realtime` measures 23.04 seconds of
search without PBCH and 28.8 seconds of 20 MS/s broadcast reception. The finite
transmitter waveform repeats, including its SFN boundary. The generated
transmitter shares srsRAN with the receiver; this is a throughput/queue test.
**The sustained heavily loaded search case still drops samples on this Mac.**
Short passing runs do not close that failure. The broadcast case delivered exact
system-information bytes without sample or broadcast-queue drops. Intel stress
and real HackRF GPS navigation remain unverified by this work.

The spectrum subtracts each FFT window's complex sample mean before Hann
windowing. Independent DFT and NumPy/SciPy tests check power, bin placement,
Parseval scaling, chunk boundaries and preservation of adjacent-bin tones. This
changes reduced spectrum measurements, not retained IQ or receiver input.

Discovery (formerly Forensics) sequences native receivers; IQ never crosses into
JavaScript. A HackRF sweeps in firmware; the Pluto worker steps through the same
plan (`airwolf-iio --sweep`) and emits the same sweep events. Decoder tunings
count captured integrity without requesting field dissection; the findings
(`src/lib/findings.ts`), SIB1 network reader (`src/lib/plmn.ts`, checked
against Wireshark's lte-rrc on a two-PLMN vector) and baseline comparison
(`src/lib/baseline.ts`) work on those counts and the frames' own bytes. Tests
cover stale events, cancellation during startup, receiver errors, handoff to
Live analysis, region-aware LTE candidates and change detection; the desktop
tests run both sweeps through the production workers against test sources.
Counts are observations during sequential listening; they are not unique
transmitters or completeness claims.

Wi-Fi cold OFDM clips bootstrap receiver DC from the first 128 samples, buffered
across arbitrary input chunks. Previously, two real captured frames decoded live
but failed when replayed from their packet boundaries. Both now recover the same
bytes. A separate generated regression covers 96 combinations of eight legacy
OFDM rates, receiver DC offsets and chunk lengths, without using production
modulation code. This does not establish complete Wi-Fi PHY coverage.
