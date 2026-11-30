# R&S FSW signal analyzer over LAN

Airwolf can receive through a Rohde & Schwarz FSW signal analyzer on the network. The analyzer captures IQ to its own memory; Airwolf fetches each capture over SCPI (the raw socket, TCP port 5025) and runs the same decoders, spectrum and IQ editor as for the Pluto+. No VISA library or vendor software is needed.

This receiver is experimental. It has been run against an FSW-43 (firmware 6.20 SP1) on a wired office LAN: the connection, settings, level scale, capture timing and clean-up were checked there. **No frame has yet been decoded from a real FSW**, because no signal was connected at the time; decoding through the capture bursts is tested with generated and recorded waveforms served by a test analyzer.

## Connect

1. Connect the FSW to your network and find its IP address (on the FSW: **Setup → Network + Remote**, or Windows network settings). Airwolf does not search the network for it: many FSWs do not announce themselves on wired networks.
2. Choose **R&S FSW · LAN** under **Input source**, enter the address (`host` or `host:port`) and click **Connect**. Airwolf asks the analyzer for its identity and options and refuses anything that is not an FSW.
3. Set the **Reference level** and **Capture length**, pick a protocol and channel, and start the receiver.

While the receiver runs, the FSW is in remote mode and its front panel is locked. Airwolf works in an I/Q Analyzer channel of its own, named **Airwolf**, so your measurement channels and their settings are left alone. When the receiver stops, or fails, Airwolf selects the channel that was active before, deletes its own channel, and returns the front panel to local control. A probe (**Connect**) creates no channel and also returns the panel to local control.

The input attenuation is set automatically from the reference level. Airwolf changes nothing outside its own channel.

## Levels

0 dBFS on the plot is the **reference level** in dBm. A tone at −30 dBm with a −20 dBm reference level reads −10 dBFS. The FSW reports IQ in volts at 50 Ω, and Airwolf converts them to signed 16-bit samples with the reference level at full scale. This scale was checked against the FSW's own −30 dBm calibration signal, which read −30.0 dBm. Signals above the reference level overload the analyzer; raise the reference level for strong signals and lower it for weak ones.

## Bursts

The FSW cannot stream IQ continuously over the network at 20 MS/s: it captures, then sends the capture. Each capture is continuous and covers **Capture length** (20 ms to 1 s) of air time. The air time while a capture is being sent is not received. At 20 MS/s on a gigabit LAN, captures covered about 30% of the air time. The spectrum footer shows the share as **captures cover N% of air time**.

Sample numbers follow real time: the time between captures appears as a gap, and the decoders, spectrum and IQ retention restart at each capture, as they do after a dropped block on the HackRF or Pluto. Samples are never spliced across a gap. A frame that straddles the end of a capture is lost.

Because reception is not continuous:

- GPS is not available (it needs six seconds of continuous signal).
- BLE channel following is not available; fixed-channel BLE works.
- Discovery does not listen for GPS on an FSW.

## Explore and Discovery sweeps

Explore and Discovery sweeps run as real FSW sweeps, not as captures. Airwolf opens a **Spectrum** channel of its own (named Airwolf), sweeps each selected band in pieces of at most 1,000 MHz, and removes the channel when the sweep stops. Each sweep uses:

- a resolution bandwidth of 10 kHz, close to the 9.77 kHz FFT bin the HackRF and Pluto levels refer to;
- two trace points per 39 kHz output bin;
- a positive-peak detector (trace 1) for bursts and an RMS detector (trace 2) for average power and the noise floor;
- automatic attenuation and sweep time.

Levels are dB relative to the reference level, as for captures, so 0 dBFS is the reference level. They are not calibrated dBm in Airwolf's display. The output uses the same bins and frames as a HackRF sweep, so the occupancy map, emission detection and baselines work unchanged. The HackRF's own spur and RF-path corrections are not applied. Discovery then confirms each emission with FSW captures and the decoders. GPS is skipped, because it needs continuous reception.

A sweep frame goes out after each piece, so how often the map refreshes depends on the FSW's sweep time over 1,000 MHz at 10 kHz RBW. A stop aborts the sweep in progress.

This was tested against a simulated FSW, which checks command sequence, bin placement across piece boundaries, levels, stop and cleanup. It has not yet run on a real FSW.

An **IQ recording** is a single capture of the requested length, so it never contains a gap. The FSW is asked for the whole recording at once and Airwolf fetches it in pieces.

## Sample format

IQ is transferred as 32-bit floats. The FSW's 16-bit float format is not used: it rounds values below about 6×10⁻⁵ V to zero, which removes the noise floor and every signal weaker than roughly −76 dBm. Recordings and exports are `ci16_le` with 16 valid bits.

Decoding uses the sample rates the decoders support (8, 10, 16 and 20 MS/s), and 998.4 MS/s for UWB.

## 802.15.4 HRP UWB

Choose **UWB** (listed under Protocol once the FSW is the input source) and a channel; channels 5 (6489.6 MHz) and 9 (7987.2 MHz) are the usual ones. The FSW captures 998.4 MS/s, two samples per 499.2 MHz chip, which needs an analysis-bandwidth option of at least 800 MHz.

UWB frames are short and sparse, so UWB captures start on the FSW's IF power trigger instead of running continuously: set **Trigger level** a few dB above the noise the FSW shows at the chosen reference level. Airwolf accepts −55 to +30 dBm; the FSW-43 tested here, in this 998.4 MS/s mode at reference level −30 dBm (0 dB attenuation), accepted −55 to −20 dBm and also refused reference levels −10 and 0 dBm. A level the FSW refuses stops the receiver with its error, and the FSW is returned to its previous channel. Up to 50 µs (a tenth of the capture) before the trigger is kept, so the start of the preamble is not lost. **Capture length** is 0.25, 1 or 5 ms: every millisecond is 8 MB to fetch over the network. A 127-octet frame at 6.81 Mb/s with a 64-symbol preamble takes about 0.25 ms; a 0.11 Mb/s frame can take over 10 ms, longer than the longest capture, and is lost. While Airwolf waits for a trigger the FSW is not blocked: Airwolf polls for completion rather than holding a query open, and a stop aborts the waiting capture.

The receiver handles:

- mean PRF 62.4 MHz (802.15.4a and 802.15.4z BPRF, preamble codes 9–24) and 15.6 MHz (codes 1–6, the ones each channel allows);
- the 802.15.4a short and long SFDs and the 802.15.4z SFDs 1–4;
- the PHR at 0.11, 0.85 or 6.81 Mb/s and data at 0.11, 0.85, 6.81 or 27.24 Mb/s;
- an 802.15.4z STS between the SFD and the PHR (SP1), which is skipped, not verified;
- Reed–Solomon correction of up to four symbols per block, and a 2- or 4-octet FCS.

A frame is shown only when its FCS checks out. Its PSDU is shown as an 802.15.4 MAC frame, with the preamble code, PRF, rates, SFD, the carrier offset and the RMARKER sample (the first chip after the SFD, on the strongest path) in the inspector. PCAP export writes them as 802.15.4 TAP records with channel page 4.

Not received: HPRF (802.15.4z 124.8 and 249.6 MHz PRF), 3.9 MHz PRF, the uncoded modes, STS verification, SP2/SP3 packets and ranging computation. The chip clock is assumed to come from the same reference as the carrier, as in UWB transceivers; timing is also tracked during the data.

The transmitter used for testing (`native/tests/independent/uwb.py`) reproduces the IEEE 802.15.4z BPRF test vectors (DCN 15-20-0002-01-004z) chip for chip. `ctest -R native-uwb-independent` decodes its frames across codes, SFDs, rates, an STS, ±20 ppm, multipath, noise down to −15 dB per sample, Reed–Solomon errors, a bad FCS, a tone and plain noise, block boundaries and capture gaps. `ctest -R native-fsw-scpi` decodes triggered UWB captures served by the test analyzer. **No UWB frame has yet been decoded from the air.**

## Diagnostics

From a built checkout:

```sh
native/build/bin/airwolf-fsw --uri 192.0.2.10 --probe
native/build/bin/airwolf-fsw --uri 192.0.2.10 --live --frequency 2437000000 \
  --sample-rate 20000000 --reference-level -30 --decoder wifi --stop-on-stdin-eof
```

`192.0.2.10` is an example; use your analyzer's address. The worker prints the same JSON events as the Pluto worker. `ctest -R native-fsw-scpi` runs it against a test analyzer on a local socket that checks the commands sent, the level scale, gap reporting, decoding through capture bursts, recordings, and clean-up after a stop, including a stop in the middle of a transfer.
