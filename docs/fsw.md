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
- **Explore** sweeps need a HackRF or Pluto. Use Capture to tune the FSW to a channel.

An **IQ recording** is a single capture of the requested length, so it never contains a gap. The FSW is asked for the whole recording at once and Airwolf fetches it in pieces.

## Sample format

IQ is transferred as 32-bit floats. The FSW's 16-bit float format is not used: it rounds values below about 6×10⁻⁵ V to zero, which removes the noise floor and every signal weaker than roughly −76 dBm. Recordings and exports are `ci16_le` with 16 valid bits.

Decoding uses the sample rates the decoders support (8, 10, 16 and 20 MS/s). The FSW's analysis-bandwidth options allow far wider captures; wideband reception (for 802.15.4 HRP UWB) is planned and is not part of this receiver yet.

## Diagnostics

From a built checkout:

```sh
native/build/bin/airwolf-fsw --uri 192.0.2.10 --probe
native/build/bin/airwolf-fsw --uri 192.0.2.10 --live --frequency 2437000000 \
  --sample-rate 20000000 --reference-level -30 --decoder wifi --stop-on-stdin-eof
```

`192.0.2.10` is an example; use your analyzer's address. The worker prints the same JSON events as the Pluto worker. `ctest -R native-fsw-scpi` runs it against a test analyzer on a local socket that checks the commands sent, the level scale, gap reporting, decoding through capture bursts, recordings, and clean-up after a stop, including a stop in the middle of a transfer.
