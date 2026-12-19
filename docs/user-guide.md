# Airwolf user guide

Airwolf combines a live HackRF One spectrum view with a continuous packet list and a field/byte inspector. You can explore the demo or open saved packets without a radio. Live reception requires HackRF One and an appropriate antenna.

The brief startup animation opens into the workspace automatically. Press **Escape** or **Skip intro** to open it immediately. The animation is skipped when your system requests reduced motion.

- [Legal use](#legal-use)
- [Installation](#installation)
- [Two HackRF boards](#two-hackrf-boards)
- [First live capture](#first-live-capture)
- [Receiver and spectrum settings](#receiver-and-spectrum-settings)
- [Inspect packets and CRC](#inspect-packets-and-crc)
- [BLE advertising and data](#ble-advertising-and-data)
- [Zigbee, IEEE 802.15.4 and EnOcean](#zigbee-ieee-802154-and-enocean)
- [Discovery: find signals](#discovery-find-signals)
- [IQ Capture and golden samples](#iq-capture-and-golden-samples)
- [Open and save captures](#open-and-save-captures)
- [Protocol coverage](#protocol-coverage)
- [Troubleshooting](#troubleshooting)

## Legal use

Airwolf is receive-only, but receiving is not automatically allowed. Whether you may receive, decode, record or pass on a particular signal depends on the country, and sometimes on why you do it and with whose permission. Many countries restrict decoding radio traffic that isn't meant for you, even when it is unencrypted and you only listen, and restrict keeping or disclosing what you heard. Checking the rules where you use Airwolf is up to you.

Some decoders show identifiers of other people's devices:

- **LTE paging**: paging records identify phones the network is calling, by a temporary identity (S-TMSI) and sometimes by the subscriber identity (IMSI).
- **CEN DSRC**: downlink and uplink frames are exchanges between toll gantries and the tags in passing vehicles.
- **UHF RFID**: EPCs identify tagged items, and through them sometimes the people carrying them (clothing, badges, passes).
- **BLE, Wi-Fi, Zigbee, LoRaWAN and the other packet decoders** show device addresses, and Discovery's device inventory lists the devices around you with their identifiers.

Your own devices, generated signals, the demo and public recordings are the safest material to work with. Zigbee and LoRaWAN decryption uses only keys you add. One of them, the public Zigbee default link key (**Add ZigBeeAlliance09 key**), can reveal the network key of any network a device joins without an install code, including networks that aren't yours. Decrypt only networks you are entitled to.

Saved captures, exports and SigMF selections can contain personal data, and data-protection law may apply to them (in the EU, the GDPR). Keep them only as long as you need them, store them securely, and don't publish captures of other people's traffic. A bug report needs a capture of your own devices or a generated signal.

This section is general information, not legal advice. If you are unsure, ask a lawyer or your national radio regulator.

## Installation

Download from [Airwolf Releases](https://github.com/mikro-design/airwolf/releases). Select the architecture that matches your computer. Preview releases appear on that page; GitHub's “latest release” shortcut can omit prereleases. `SHA256SUMS.txt` contains the installer checksums.

The packages include the native receiver, packet decoder and its runtime libraries. Windows and macOS also include HackRF/USB libraries; Debian resolves libhackrf through apt. No Node.js, CMake, MSYS2, Homebrew or Wireshark installation is needed to run the packages. These previews are unsigned; macOS packages are not notarized.

### Windows x64

1. Download the Windows `.exe` installer and run it. Choose the install folder when prompted. The installer supports installation for your user account.
2. If SmartScreen blocks this preview, check that the file came from this repository, then use **More info → Run anyway** if offered. Managed computers may require an administrator's approval.
3. Connect HackRF One using a USB data cable. It needs a compatible USB driver. If **Refresh device** cannot find it, use [Zadig](https://zadig.akeo.ie/) to select **HackRF One** under **Options → List All Devices**, choose **WinUSB**, and install/replace the driver for that device. Select the HackRF entry, identified by USB ID `1D50:6089`; do not select an unrelated USB device.
4. Reopen Airwolf and click **Refresh device** beside the HackRF label.

Windows ARM and 32-bit Windows packages are not provided. The x64 build is tested in CI on Windows Server 2025; desktop USB interoperability on Windows still needs tester feedback.

### macOS — Apple Silicon or Intel

1. Use the `arm64` DMG for Apple Silicon, or the `x64` DMG for an Intel Mac. The preview targets **macOS 15 or newer**.
2. Open the DMG and drag **Airwolf.app** into **Applications**. Launch the installed app rather than running it from the DMG.
3. If macOS blocks the unsigned preview, attempt to open it once, then go to **System Settings → Privacy & Security → Open Anyway** and confirm opening this app. Follow [Apple's instructions for an unidentified developer](https://support.apple.com/en-us/102445); managed machines may prevent this exception.
4. Connect HackRF One and select **Refresh device**. A USB permission prompt, if shown by macOS, must be accepted for the attached device.

Homebrew is only needed if you choose to install command-line tools yourself or build from source.

### Debian / Ubuntu x64

The `.deb` is built on Debian 12 and targets Debian 12+ and Ubuntu 24.04+ on amd64. Install with apt so dependencies are resolved:

```sh
cd ~/Downloads
sudo apt update
sudo apt install ./Airwolf-*.deb hackrf
```

Use one matching Airwolf `.deb` in that directory. Launch **Airwolf** from the applications menu, or run `airwolf`.

The distribution's HackRF package supplies command-line tools and its USB permission setup. Unplug and reconnect the board after installation. Verify that the current user can run:

```sh
hackrf_info
```

If this works only with elevated privileges, fix the device's udev/group permissions. On distributions whose HackRF rule uses the `plugdev` group, add your user to that group and log out/in:

```sh
sudo usermod -aG plugdev "$USER"
sudo udevadm control --reload-rules
```

Reconnect the device afterwards. Do not run the Airwolf desktop as root. The native runtime comes from the distribution's `libhackrf0` dependency; a build-time SDK is not required. Other Linux package formats and Linux ARM builds are not included in this preview.

### Packet inspection

Select a packet to decode its detailed fields. Airwolf includes its native packet decoder: there is no engine selector or separate installation. It uses captured connection context for BLE and 802.15.4/Zigbee upper layers. EnOcean fields appear in the same inspector. While a selected packet is being decoded, the inspector shows **Decoding packet…**, followed by the completed result. A failure is reported with a **Retry** button and the captured frame fields remain available.

## Two HackRF boards

Airwolf identifies boards by their USB **serial number**, not by enumeration order. After choosing **HackRF One · USB**, use the **Device** selector to choose the board. With one board it is selected automatically on first discovery; with two boards you must make a choice before starting. Hover the selector to see the full serial. **Refresh device** updates the list.

A capture stays bound to that serial. Reordering USB ports or unplugging the selected device does not silently switch reception to another board. If the board is unplugged during live reception, Airwolf waits for it: the status bar says **HackRF not found on USB · plug it in: reception resumes by itself**, and when a board with the same serial is back, reception restarts with the same settings, usually within about 2 seconds. Another board is never used instead. **Stop** ends the wait, and three failed restarts within 15 seconds end in the error. Discovery and Forensics scans, IQ recordings and sweeps stop with an error instead. While not receiving, the device list checks USB every 3 seconds, so plugging a board in or out shows without **Refresh device**. Starting with a missing selection fails explicitly. Devices reporting duplicate serials cannot be selected reliably; disconnect one of the duplicates. Selecting another board during reception stops the current receiver and opens the newly selected one.

**One Airwolf instance uses one board.** To use both at once, launch a second independent instance, choose a different serial in each, and start both. On macOS, use Terminal to launch the second instance:

```sh
open -n /Applications/Airwolf.app
```

On Linux, run `airwolf` again. On Windows, launch Airwolf again from its shortcut, or use:

```powershell
Start-Process "$env:LOCALAPPDATA\Programs\airwolf\Airwolf.exe"
```

Each instance has its own frequency, protocol, spectrum and packet list. For example, one can receive BLE advertising while the other receives Zigbee. Both consume USB bandwidth and CPU; start at 8 MS/s and use separate host USB controllers where practical if drops occur. Trying to open the same board in two instances results in a busy/open error.

These are independent receivers, **not synchronized multi-radio capture**. Airwolf does not combine their bandwidth, merge their sample clocks, or provide phase-coherent capture. Live packet metadata identifies the source board; classic PCAP does not preserve its serial. Export each instance separately when board identity matters.

## First live capture

1. Attach a suitable antenna and connect HackRF One through a reliable USB data cable. Close other SDR programs using the same board.
2. Open Airwolf. The desktop app starts with **HackRF One · USB** selected, the receiver stopped and an empty packet list. No example packets are added to live sessions.
3. In the left menu, set **Input source → HackRF One · USB**. If more than one board is connected, select its serial under **Device**. Click **Refresh device** if the board was connected after the app started.
4. Choose **BLE**, then **Decode channel → CH 37 · 2402 MHz**. Set **Sample rate → 8 MS/s**, **LNA → 24 dB**, **VGA → 24 dB** as starting values.
5. Click **Start receiver**. Check the bottom status bar for errors. Nearby devices must actually be transmitting BLE advertisements on the selected channel for packets to appear.
6. Select a packet. Its fields, bytes, text previews and CRC status appear below the list. **Stop receiver** stops acquisition and retains the displayed packets.

These gain values are starting points, not an automatic calibration. Strong signals may need less gain; weak signals may need more. An empty packet list does not by itself mean the radio failed: verify the spectrum, protocol, channel and PHY.

To explore example data, explicitly choose **Input source → Demo · synthetic packets**, or **No HackRF found · try the demo**, which the empty packet list offers when no board is connected. The packet list is marked **Synthetic**, and **Run demo** appends generated examples. Switching back to HackRF clears those examples. A browser preview without the native USB bridge opens in demo mode.

## Receiver and spectrum settings

Receiver settings are in the left menu. They affect acquisition; changing them during reception briefly restarts the native receiver.

Settings that belong to one protocol (for example BLE PHY and connection values, ESB data rate and address, LoRa modulation, LTE band, Zigbee keys) are in the **<protocol> settings** panel below the decode channel. Its contents change with the selected protocol.

| Setting          | Meaning                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| Center frequency | RF center in MHz. Press Enter or leave the field to apply. Decoder presets require an exact supported channel center. |
| Sample rate      | 8, 10, 16 or 20 MS/s. Higher rates increase observed bandwidth and USB/CPU load.                                      |
| Decode channel   | Tunes to a protocol channel. All 40 BLE RF channels and 802.15.4 channels 11–26 are listed.                           |
| LNA gain         | 0–40 dB in 8 dB steps.                                                                                                |
| VGA gain         | 0–62 dB in 2 dB steps.                                                                                                |
| BLE PHY          | LE 1M, LE 2M or LE Coded for fixed data-channel reception.                                                            |
| PHY / band       | EnOcean ERP1/ERP2 band selector.                                                                                      |

The receiver exposes RX only. Under the gain sliders, **RF amp (+14 dB)** switches on the HackRF front-end amplifier: it lowers the noise figure but can overload the receiver next to strong transmitters. **Antenna power (3.3 V)** feeds an active antenna such as a GPS patch through the antenna port; never use it with a DC-shorted antenna or a direct cable to test equipment. Both start off each time Airwolf opens. Discovery's **Sensitive** option turns the amplifier on for its scans and backs it off where a tuning overloads (see [Discovery](#discovery-find-signals)); it never turns on antenna power. Choosing an arbitrary frequency outside the selected decoder's supported channel centers gives spectrum-only reception.

By default, the spectrum and waterfall stay centered on the selected channel, shown as **RX center** with an amber center marker. Packet reception uses offset tuning and channel filtering to keep that signal away from the HackRF's DC spike. Hover over **RX center** to see the hardware LO frequency and captured band. Channel-centered spans use the part of that band available on both sides of the channel; spectrum-only reception can use the full sample-rate span. No extra configuration is required.

To inspect the entire sampled band, choose **Display settings → Span → Full capture**. This includes frequencies beyond the centered channel view. The header explicitly shows **Full capture** and its **Plot center**, while **RX center** and the amber marker still identify your selected channel. At 8 MS/s on BLE channel 37, the default view is 2400–2404 MHz centered on **2402 MHz**; Full capture shows 2400–2408 MHz with the hardware LO at **2404 MHz**. Switching views preserves reception and waterfall history. Choose a numeric span to return to the channel-centered view.

For BLE, blue guides mark the edges of the 2 MHz channel interval and green guides mark nominal GFSK deviation: **±250 kHz for LE 1M and LE Coded**, or **±500 kHz for LE 2M**. Zigbee/802.15.4 blue guides mark the midpoints of the **5 MHz channel spacing**. These guides follow the tuned channel and PHY, including BLE connection hops, independently of packet selection. Hover over the channel legend for exact guide frequencies. Guides outside the current span are clipped; increase sample rate or reduce zoom to see them. Channel-spacing guides are not emission masks, and deviation is not occupied bandwidth. Definitions and sources are in the [standards references](standards-references.md).

BLE reception compensates constant carrier-frequency error; LE Coded uses soft decisions for synchronization and error correction. The 2.4 GHz 802.15.4 receiver estimates carrier error from the preamble, detects each symbol coherently and follows transmitter clock drift. LE 2M and 802.15.4 keep at least four samples per symbol/chip. All decoders use libhackrf's default analog filter, which measured better alias rejection than a wider setting on a HackRF One r9. These improvements have independent generated-signal regression coverage; they are not a measured hardware sensitivity specification. Extended advertising is supported on primary LE 1M/Coded channels and fixed secondary channels on LE 1M/2M/Coded. Automatic auxiliary-chain following remains unsupported.

**Show spectrum / Hide spectrum** controls how much room the plot uses. **Display settings** adjusts detector, reference level, dB range, displayed span/zoom, trace smoothing and waterfall colors. **Max hold** retains peaks. These display controls do not change radio sample rate or gain. Clicking the spectrum retunes the receiver to the clicked frequency; use **Decode channel** to return to an exact packet channel.

**Markers.** Right-click the spectrum to place a marker; it snaps to the peak within a few pixels of the click, and a left click still retunes. **Peak search** puts the selected marker (or a new one) on the strongest peak in view, **Next peak** steps it down to the next lower peak, and **Add marker** puts a new marker on the strongest peak that has none (or at the plot center). Up to four markers, M1–M4, are listed in a table over the top-right of the plot: frequency, level, the max-hold level when **Max hold** is on, and the difference in frequency and level from M1. Click a row to select that marker; **×** removes one, or all from the table heading. A peak must stand at least 6 dB above the lowest point between it and any stronger peak, so ripple on a carrier is not a second peak. Markers keep their absolute frequency when you retune; one outside the sampled band reads _off band_. Levels are the displayed trace (detector and smoothing as set), in uncalibrated dBFS per FFT bin.

**Cursor readout.** Hovering the plot shows, in its top-left corner, the frequency under the pointer and the strongest level within that pixel (one pixel can span several FFT bins). Over the waterfall it also shows how long ago that row was received.

**More traces.** **Display settings → Min hold** draws the lowest level seen in each bin (blue), and **Average trace** the displayed trace averaged in linear power (green; each update moves it 1/16 of the way, about one second at 15 updates per second), alongside the live trace and **Max hold**. Markers show each enabled trace's level in its own column. **Clear traces** restarts them from the current spectrum.

**Channel power.** **Display settings → Channel power** integrates the power in the channel guide's band (the whole displayed span when the profile has no guide), shades that band, marks the 99% occupied bandwidth with green lines, and shows both at the top left of the plot. Bins are tone-normalized, so their sum is divided by the Hann window's 1.5-bin noise bandwidth: a tone and a wideband signal both read their own power. It integrates the displayed trace, so use **Detector → Mean power** for average power; with Peak the readout says _peak detector_, and noise reads high. Values are uncalibrated dBFS.

**Persistence.** **Persistence** (beside **Max hold**) draws, under the live trace, how often each level occurred at each frequency: noise becomes a speckled band at the floor, a steady carrier a bright line, and an intermittent burst a dimmer area at its level, brighter the more often it is on air. Brightness follows the logarithm of the share of time, so a level seen 1% of the time stays visible next to a carrier present all the time. With persistence on, the cursor readout adds the share of time the level under the pointer was seen at that frequency, for the pointer's row of the plot, which is a fraction of a dB tall. **Display settings → Persistence** sets how quickly older spectra fade: a half-life of 0.5 s, 3 s (default) or 20 s, or Infinite. **Clear traces** forgets the history; so does resizing the plot or changing the span, reference or range, after which persistence starts again from the current spectrum. Like the trace, it counts the selected detector's values, not calibrated power.

At **8 MS/s**, packet reception defaults to a centered **4 MHz span**. The 2,048-point FFT still has **3.906 kHz bin spacing**; zoom changes the view, not its resolution. For BLE channel 39, **RX center is 2480 MHz** and the view runs from **2478 to 2482 MHz**. The hardware LO is 2482 MHz and its full captured band is 2478–2486 MHz; the display uses its symmetric portion around the channel without shifting or wrapping any FFT bins. At 10, 16 and 20 MS/s, the maximum centered spans are 5, 8 and 10 MHz respectively.

The native receiver removes the complex mean of each FFT window before applying the Hann window. This suppresses the receiver’s static DC/LO spike in both the trace and waterfall, including Full capture; original IQ recordings and packet-decoder input are unchanged. A signal exactly at the hardware LO cannot be distinguished from constant receiver DC in this measurement.

The native receiver processes Hann-windowed FFTs with 50% overlap and updates the display approximately 15 times per second. Choose **Detector → Peak · bursts** to show the strongest power in each bin during that interval, or **Mean power · floor** to show the linear mean power of all its windows. Overlap reduces the loss of short bursts at window boundaries; their measured height still depends on duration and alignment. Peak makes brief transmissions visible but biases noise readings high; use Mean for average noise. Smoothing a Peak trace does not remove that bias. Switching detectors clears trace/waterfall history without restarting capture. **Max hold** retains maxima across display updates until cleared, so disable it for noise readings.

Both detectors use tone-normalized **dBFS/bin**, not dBm or dBFS/Hz. Hann noise bandwidth is about 1.5 times the bin spacing (5.86 kHz at 8 MS/s); hover over the power label for the current value. Compare noise readings only with matching detector, bandwidth and gain settings. The waterfall takes the peak bin in each pixel in Peak mode and averages bin powers in Mean mode; its visible history becomes shorter when the pane is very small.

The live packet list refreshes up to 20 times per second. Delivery remains ordered, and queue overruns are counted. Frame decoding and acquisition continue independently of display updates.

The spectrum is visible by default and opens when live reception starts. Drag the horizontal divider below it to adjust its height; Airwolf remembers the size. Focus the divider and use Up/Down for keyboard resizing, or double-click to reset. **Expand spectrum** temporarily enlarges the plot; restoring it returns to your chosen height. Reloading the window stops capture and releases the receiver. If the display stops acknowledging data for five seconds, capture stops with an error; start the receiver again after the display recovers.

Levels are relative dBFS, not calibrated dBm. RSSI is not calibrated. The receiver's DC offset (the spike at the hardware LO) is removed by a narrow tracking notch, a few hertz wide, that follows the bias over about 30 ms. Signals more than a fraction of an FFT bin from the LO keep their level, but a carrier exactly at the LO frequency is removed along with the offset: in spectrum-only mode, tune a few kHz away to measure it. Display smoothing or zoom does not improve the receiver's physical sensitivity or create missing bandwidth. During BLE following, the plot is labeled with the actual frequency of its displayed FFT; it is not a simultaneous full-band BLE spectrum.

If the display process crashes, Airwolf stops the receiver and reloads the workspace. Select the live input and start reception again. Blocked links and accidental file drops leave capture running; use **Open capture** to import a saved file.

## Settings and keyboard

The gear beside the help button (or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>,</kbd>, or **Settings…** in the menu) opens **Settings**: how many live frames are kept (the same choice as **Latest … frames** under the packet list), the band plan Discovery uses (the same as its **Band plan**), whether the intro plays at launch, and whether Airwolf checks for new versions. All four are remembered between launches.

With **Check for new versions** on (the default), the desktop app asks GitHub for the latest release once at launch. When a newer one exists, a notice at the bottom right offers its release page; nothing is downloaded or installed, and the request carries only the app version. Dismissing the notice hides it until the next release. **Check now** asks again at any time, and turning the setting off stops the launch request.

**Help → Report a problem…** opens a diagnostic summary to attach to a bug report: the build and versions, the operating system, which bundled native programs were found, the receiver settings and state, and the last 30 notices and errors. Packet bytes, keys, serial numbers, network addresses and home-folder paths are left out. Read and edit it, then **Copy** it or **Open the issue form**, which fills it into a new GitHub issue for you to complete. Airwolf sends nothing by itself.

With <kbd>Ctrl</kbd> (<kbd>⌘</kbd> on a Mac): <kbd>1</kbd>, <kbd>2</kbd> and <kbd>3</kbd> switch to Live analysis, Discovery and IQ Capture; <kbd>Enter</kbd> starts or stops the receiver in Live analysis and the scan in Discovery; <kbd>O</kbd> opens a capture; <kbd>E</kbd> exports the visible packets; <kbd>K</kbd> moves to the packet filter. With a packet selected, <kbd>↑</kbd> and <kbd>↓</kbd> select the previous and next packet. The window zooms with <kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>+</kbd> and <kbd>−</kbd>.

## Inspect packets and CRC

**Table** shows a compact list. **Frames** shows inline colored frame fields. Click a packet, then a field, to highlight the exact bytes. Expand a field's children for more detail. **Expand / Compact / Hide** in the inspector adjusts the list/detail split.

Desktop windows show the packet list on the left and the inspector on the right, below the spectrum. Drag the divider to resize them; the width is remembered. You can also focus the divider and use the arrow keys, or double-click it to reset. **Expand** widens the inspector; **Hide** returns its space to the list. Narrow windows stack the panes.

**Device address** at the top of every **<protocol> settings** panel shows only packets from or to one device. Enter the address in any common form: `C1:A0:FE:ED:BE:EF`, `c1a0feedbeef` and `0xC1A0FEEDBEEF` are the same. Part of an address also matches, and a comma-separated list keeps packets from any of the devices. It matches the packet's source and destination and its decoded address fields: BLE advertiser, scanner, initiator and target addresses and the connection access address; 802.15.4/Zigbee short and extended addresses and PAN ID; Wi-Fi MAC addresses; the ESB address; the GPS PRN. **Selected** fills it from the selected packet's source. Each protocol keeps its own filter. It only filters the list (and what **Export PCAP** writes); the receiver still decodes everything, so BLE advertising on any channel needs no address, and a BLE data channel needs a connection's access address only in **Connection data** mode.

The text filter searches the packet list's decoded values, addresses, packet types, summaries and packet numbers. It is a text search, not Wireshark's display-filter language. The integrity selector filters correct, incorrect or unchecked checksums. Frames whose checksum fails are listed as **incorrect** for BLE, 802.15.4/Zigbee, Wi-Fi, LoRa, EnOcean, ESB from an address already known (configured, or confirmed by earlier frames), and Custom formats, so damaged traffic stays visible. DSRC, LTE and GPS list only frames that pass: an HDLC frame is told apart from noise by its FCS, and an LTE MIB or system-information block is recognised only by its CRC. Their failures are counted instead: during live reception the spectrum footer's **checksum failures** total includes them (for LTE, system-information blocks that fail their CRC; for GPS, subframes that fail parity). GPS subframes that fail parity are not listed either; the inspector shows per-word parity for the ones that are. Live capture follows new rows automatically. An upward wheel gesture, navigation key in the packet list, or pressing its scrollbar pauses following immediately; returning to the bottom or clicking **Follow** resumes it. Following only scrolls the list: it never selects a frame. The inspector stays empty until you choose a packet, then keeps that selection as new packets arrive. Detailed native decoding runs only for the chosen frame and appears in the inspector. While it runs, the inspector shows **Decoding packet…**, then displays the completed result. Previously viewed results open immediately while cached. If detailed decoding fails, the inspector labels the failure, offers **Retry**, and shows the captured frame fields. Selecting a packet does not rewrite the packet list's Type/info, frame structure or CRC results, or change which rows match its filters. Integrity disagreements remain visible in the inspector. **Follow** is separate from **Follow new connection**, which controls BLE RF hopping.

| Status            | Meaning                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| CRC/FCS correct   | The received checksum matches a computed value using the available frame and connection context. |
| CRC/FCS incorrect | The values disagree. This may be corruption, noise or a false synchronization candidate.         |
| Unchecked         | Required context/checksum is absent or the format is unsupported. This is not a passing CRC.     |

**Show non-conformant frames** (BLE, 802.15.4 and Zigbee; off by default, not while following) also publishes frames whose checksum is correct but whose header breaks the standard: a reserved BLE advertising PDU type or data LLID 0, a BLE length outside its PDU type's bounds, an 802.15.4 PHY header with the reserved bit set, or a frame too short for a MAC header. Such a frame is read using its own length field and appears with **CRC/FCS correct** and the warning _Non-conformant frame (checksum valid)_ plus the rule it breaks. A non-conformant reading whose checksum fails is never shown, because without the format rules a noise candidate is indistinguishable from it. Conformant frames are decoded exactly as with the option off. Expect these from test equipment, proprietary devices and custom firmware; rarely from production devices.

CRC success does not prove payload decryption, semantic correctness or lossless capture. For BLE data, the CRC calculation requires the connection's CRCInit. The packet decoder’s CRC result and Airwolf's connection-context calculation are distinguished when they differ in available context.

Recognized string fields are decoded as text. Printable payload previews may be inferred; inspect the raw bytes and field details when their meaning matters. Unknown and encrypted payloads remain raw unless the captured protocol context supports further interpretation. Printable ATT values are labelled as inferred text. No keys are loaded from an external analyzer’s preferences.

Live metadata includes the actual RF channel/frequency, PHY and sample indices. Following also exposes receive epoch, established connection event counter and host-derived timestamp uncertainty. Sample indices restart for each receive epoch; they do not imply uninterrupted recording across hops.

The live list retains the latest **2,000 frames** by default. Choose 1,000–20,000 with **Live frame history** in the packet list footer; the choice is remembered, and a shorter history drops the oldest rows at once. Long histories use more memory (a large Wi-Fi frame is about 12 kB). The frame IQ cache below stays bounded separately, so older rows in a long history may no longer have IQ. Native/renderer queue drops are reported separately. **Clear packets** empties the list and selection while reception can continue; it does not delete saved PCAP files. Export useful frames before clearing or before old rows leave the retention window.

The Time column is relative to the session's first packet and stays stable when older rows leave the retained list. Large lists render only the visible rows and nearby rows; filtering and export still operate on the full retained capture.

If the display process crashes, Airwolf stops the receiver and reloads the display. After three automatic recovery attempts within a minute, it stops retrying and offers **Close Airwolf** or **Try again**. Capture remains stopped during recovery.

## BLE advertising and data

### Legacy advertisements

| Channel | Frequency |
| ------- | --------- |
| 37      | 2402 MHz  |
| 38      | 2426 MHz  |
| 39      | 2480 MHz  |

Choose **LE 1M** for legacy and extended advertisements, or **LE Coded** for extended advertisements. One fixed tuning receives one advertising channel. These three frequencies do not fit into one HackRF tuning window; this is not simultaneous three-channel capture. On RF channels 0–36, **Receive** defaults to **Advertising + find connections**: every packet with the advertising access address and CRC init is decoded (auxiliary, extended and legacy advertising alike, whatever the channel; test setups often advertise off channels 37–39 to avoid their traffic), and connections are found from their own traffic (below). **Advertising only** skips connection discovery and works with LE Coded. Advertising PDU types are not tied to channels or PHYs: LE 2M advertising is received on channels 37–39 too. The advertising CRC is what guards them. This fixed-channel mode stays on that channel and PHY.

For experimental automatic auxiliary capture, select primary channel 37, 38 or 39 and enable **Follow auxiliary advertising**. The native worker follows CRC-verified AuxPtr timing/channel/PHY information, retains each frame's own IQ and returns to the primary channel. The footer counts verified packets, late pointers and missed windows. USB retuning can miss ordinary short pointer windows: a decoded pointer does not mean its target was captured. Connection following and auxiliary following are mutually exclusive. Periodic advertising, PAwR, active scanning and connection requests are not followed by this mode. Spectrum guides use each trace's captured PHY, even when the next retune has already started.

### Fixed data channel — 0 through 36

1. Select a BLE data channel in **Decode channel**.
2. Supply the connection's **Access address** (8 hexadecimal digits) and **CRC init** (6 hexadecimal digits). These must come from the actual connection; placeholder values are only examples.
3. Select its **BLE PHY**: LE 1M, LE 2M, or **LE Coded · S2/S8 auto**. Coded's Coding Indicator selects S2 or S8 per packet.
4. Start reception. A connection that hops away from this channel will be missed until it returns.

### Find connections already running

To find a connection whose CONNECT_IND you did not capture, select its data channel and keep **Receive** at **Advertising + find connections** with LE 1M or LE 2M (with LE Coded it receives advertising only). Airwolf looks for any valid access address after a preamble, recovers the CRC init from each packet's received CRC, and reports a connection once two packets that do not overlap in time, differ in content and both have a valid data packet header, agree on both. Every connection event carries at least two packets. A repeated identical frame (a retransmission, or another protocol's repeated frame read as BLE) is not evidence. The first packets of each connection are used as evidence and not listed. A packet whose access address differs from a found connection's in one or two bits is listed under that connection only when its CRC checks with that connection's init; it never starts a second connection. Readings of one packet a bit early or late are recognised and not listed, as is a packet carried inside another's payload. The inspector marks the CRC init as inferred: it was recovered from the traffic, not read from a CONNECT_IND, and the PCAP format has no field to carry it. Select one of its packets and click **Use selected connection** to switch to normal connection reception with those values. Discovery stays on one channel: a hopping connection is seen only when it visits it. In generated signals it reports the same packets as connection reception down to about 5 dB SNR per sample and is about 1 dB less sensitive at the limit; LE Coded is not supported. On real air (a macOS central and an nRF52840 peripheral at LE 2M, 25 s on one of its data channels), discovery found the connection with its exact access address and CRC init in 6 of 8 connections, along with the Mac's other connections. That measurement predates the content and header rules: repeating bit patterns such as `0xbabebaba`, with several different contents, were then also reported as connections. None of their packets had a valid data header, against 97–100% for real connections.

You can select a CRC-valid **CONNECT_IND** frame and click **Use selected CONNECT_IND** to load its connection values and a permitted data channel. Loading an imported connection request configures fixed reception; it does not establish a live event clock. Without valid connection values, data-channel selection provides spectrum only.

### Follow a new LE 1M connection

1. Select advertising channel 37, 38 or 39.
2. Enable **Follow new connection**. This selects 20 MS/s to reduce USB buffer latency; ensure the USB connection can sustain it.
3. Start reception **before the devices establish their connection**. Trigger their connection while Airwolf is listening on the channel they use.
4. Watch the footer: awaiting CONNECT_IND → acquiring connection → following. Two CRC-valid events in separate receive epochs are needed before the following state is reported.

The native receiver uses CSA #1/#2 and observed channel-map updates. While hopping it decodes LE 1M and LE 2M from the same samples, so a PHY change whose announcement was missed is picked up from the connection's own packets (until a PHY update has been heard; Coded PHY must be announced). For CSA #2 negotiation, it must observe the relevant advertisement as well as CONNECT_IND. It stops, drains, retunes and restarts for each planned receive epoch; late events are skipped and counted. A single HackRF does not capture the entire BLE band at once.

Following is experimental and best effort. It may miss packets and control exchanges. Verified connection interval/window updates and symmetric 1M/2M/Coded PHY changes are applied at their captured event instant. It stops explicitly on conflicting or unresolvable timing updates, asymmetric PHY, subrate or encryption transitions, a malformed USB transfer or excessive timing uncertainty. When the host falls behind and the native queue drops IQ or packets, following continues: sample counts include the dropped samples, so packet timing stays exact and only those packets are lost. The footer then adds **host fell behind, packets lost**. One HackRF hears only some events, so silence for one supervision timeout is not treated as a lost link: following continues on the predicted schedule for four supervision timeouts (at least 2 s). A packet that fits two consecutive events on the same channel cannot say which event it is, so it is not used for timing; it still shows the connection is alive and counts as a heard hop. After 12 hops in a row without a verified or such packet, which is usually a missed connection update, the footer shows **Re-acquiring timing after missed events**. The receiver then switches to 16 MS/s and parks on up to six of the connection's data channels at once (within ±6 MHz of one tuning) for up to 10 s, twice; the second park prefers channels the first did not cover. It works out the new interval and event counter from the connection's own packets there, and accepts the result only when exactly one interval and counter fit the hop sequence and at least five events (at least half of the park's, up to twelve). Following then resumes. When the packets fit the connection's interval and timing but not its channel map, a channel map update was missed: following continues on the events whose channel is certain from the channels seen in use since, and the footer says so. Only a CHANNEL_MAP_IND heard later restores every event. If nothing fits, the connection is reported lost. With 37-event channel sequences (CSA #1) at long intervals this can take several seconds. An interval update first captured at or after its instant remains unsupported unless it repeats an already established update. It does not recover keys or decrypt BLE traffic. Start again to wait for a fresh connection after a stop. On real air (one HackRF on channel 37 at 20 MS/s; a Mac central connected to an nRF52840 DK peripheral, 45 s connections that switch to LE 2M and change interval), 8 of 12 connections were caught. Two were followed for their whole 45 s and the others for 8–33 s, with about 40% of connection events received. The remaining losses followed a missed connection or channel-map update. With re-acquisition (six-channel park, same setup, 8 connections), 6 were followed to their real end, with 4 re-acquisitions, all at the true 48.75 ms interval. A run with map re-learning re-learned 3 missed maps; one connection was then followed for 95 more events over 39 s. Other centrals, peripherals and hosts have not been measured.

## Zigbee, IEEE 802.15.4 and EnOcean

For **Zigbee** or **802.15.4**, choose a 2.4 GHz channel from 11–26 that matches the transmitter. The PHY is 250 kbps O-QPSK. Channel 11 is 2405 MHz; successive channels are 5 MHz apart, through channel 26 at 2480 MHz. Start at 8 MS/s and adjust receiver gain.

The Zigbee profile tells Airwolf to interpret suitable 802.15.4 payloads as Zigbee. For other 802.15.4 stacks, choose **802.15.4** before import/reception; a MAC data frame alone does not prove it is Zigbee. The native inspector adds deeper fields where supported. For secured Zigbee NWK/APS frames, open **Zigbee keys** in the **Zigbee settings** panel. Add a label and a 32-digit hexadecimal network or link key. For a link key you can instead choose **Install code** and enter the code printed on the device, CRC included (16, 20, 28 or 36 hex digits): Airwolf checks its CRC and stores the trust-center link key derived from it (the Zigbee AES-MMO hash), not the code. **Add ZigBeeAlliance09 key** adds the public Zigbee 3.0 default trust-center link key, which devices use when they join without an install code. With it, APS frames secured with that key (such as the Transport-Key command at joining) are authenticated and their other fields decoded; a transported key itself is never shown. Optional PAN (hex), sender EUI-64 (hex, most-significant octet first) and network-key sequence restrictions limit where that key is tried. Leave an unknown restriction blank. The default security level is encryption with a 32-bit MIC; change it only when the network uses another level. Without any key, the packet list shows the clear NWK security header of a secured frame (frame counter, sender EUI-64, key sequence) and follows each sender's frame counter: a correct-FCS frame whose counter does not exceed one already seen from that sender under the same key sequence gets a warning, because a receiver holding the network key would reject it. That is evidence, not proof, of a replay: a sender whose counter was reset looks the same, the counter itself is only authenticated by the MIC, identical bytes repeated within 2 s count as MAC retries, and frames whose header omits the sender address are not tracked.

Selecting a frame authenticates and decrypts it in the bundled native decoder. The inspector reports **MIC verified** separately from captured **FCS correct**. A wrong key and damaged ciphertext/MIC cannot be distinguished cryptographically; both show **Authentication failed** and withhold application decoding. Missing or nonmatching keys remain explicit. Nested NWK/APS security needs the appropriate key for each layer. Link keys also support the specified transport/load key derivations. Authenticated fragments can be reassembled, and an omitted nonce address can use earlier authenticated capture context; missing context remains unavailable.

Decrypted and reassembled fields are marked as derived data and do not highlight unrelated captured bytes. Adding/removing keys or changing the security level refreshes the selected packet; it does not change packet-list summaries or auto-select frames. PCAP and IQ exports keep the original captured bytes and contain no configured keys or substituted plaintext.

Keys are stored with OS protection when available. On Linux, an available supported keyring is required; the `basic_text` fallback is never used. Otherwise the panel explicitly says **session only**, and closing the app forgets those keys. An unreadable saved vault is preserved and reported. Removing a stored key updates the protected vault. Authentication verifies the message MIC; it does not establish freshness, prevent replay or guarantee complete Zigbee stack interoperability.

For **EnOcean**, choose the transmitter's exact PHY/band:

| Mode | Frequency   | Current path                              |
| ---- | ----------- | ----------------------------------------- |
| ERP1 | 868.300 MHz | Experimental ASK, including HASH checking |
| ERP2 | 902.875 MHz | Experimental FSK/GFSK                     |
| ERP2 | 928.350 MHz | Experimental FSK/GFSK                     |

Some ERP2 controls have no CRC and are displayed unchecked. The selected-frame native inspector uses an earlier checksum-valid teach-in to identify supported EnOcean Equipment Profiles (EEPs) and display sensor values. Profile evidence is scoped to the transmitter, PHY/frequency and capture session; it is retained when the teach-in row rolls out of the list. Unknown profiles stay as raw fields. This does not decrypt secure telegrams or establish compatibility with every EEP.

## Discovery: find signals

Choose **Discovery** (formerly Forensics) in the left navigation, directly below **Live analysis**, choose the bands (**All supported protocol bands** by default) and a sweep time, then press **Find signals** (or Ctrl/⌘ Enter). While Discovery is shown the sidebar keeps only the receiver choice, and the gains when **Sensitive** is off: a scan chooses its own tunings. Discovery answers "what is around me": it maps where the energy is, has the decoders check each signal it finds, and lists what they confirmed by protocol. There is no channel list to pick from.

1. **Sweep.** A HackRF uses its hardware sweep (about 7 GHz/s, 39 kHz bins, 1–6000 MHz). A Pluto has no hardware sweep: its worker retunes through the same plan itself, from 63 MHz up, at one manual gain (55 dB with **Sensitive**), so a pass over many bands takes seconds, not a fraction of one; a timed sweep runs at least one full pass. Emissions that stand above the local noise floor are named from their band, bandwidth and channel raster (Wi-Fi, BLE, Zigbee, LTE, 5G NR, LoRa). An emission at least 4.5 MHz wide in a 5G NR band of the region gets NR tunings spread across its width, centre first, because the SS/PBCH block can sit anywhere in the carrier. Below 3 GHz NR shares its bands with LTE, so these are tried alongside the LTE candidates; a 20 MHz carrier takes up to three tunings of 8 s, and a 100 MHz n78 carrier up to 16. The first tuning that decodes a cell ends the search for that emission. Every LTE carrier in an NB-IoT band (TS 36.101 Table 5.5F-1) also gets one NB-IoT carrier search of 12 s at its middle, at 16 MS/s (20 MS/s for carriers wider than about 12 MHz), which finds anchor carriers inside it, in its guard bands and beside it; NB-IoT carriers are too narrow and too weak beside LTE for the sweep to see on their own. LTE candidates come only from the LTE bands in service in the selected **Band plan** region (Europe: 1, 3, 7, 8, 20, 28, 32, 38, 40, 42, 43 and the 450 MHz, 700 MHz SDL, L-band SDL and 2600 MHz SDL bands; United States: 2, 4, 5, 12, 13, 14, 17, 25, 26, 29, 30, 41, 48, 66, 70, 71, 85), so a band used only elsewhere does not claim the energy of another system. LoRa candidates likewise follow the band plan: EU433 and EU868 in Europe, US915 in the United States. On a HackRF, each 5 MHz slice of the sweep is compared with the noise floor of slices measured on the same RF path. The HackRF switches its RF path at LO frequencies 2170 MHz and 2740 MHz, and on real air the middle (bypass) path's noise stood about 4.5 dB higher; against a mixed floor this read as false emissions at those edges.
2. **Confirm.** With **Confirm with decoders** (on by default), the decoders listen on each candidate: first the three BLE advertising channels (always, since advertisements are often too brief for a sweep), then the emissions, strongest first, then GPS L1 for 30 s (always when L1 is in the bands: GPS lies below the noise, where no sweep can see it). Once a decoder confirms an emission, its other candidate channels are skipped. 2.4 GHz Wi-Fi is the exception: overlapping channels carry different access points, and busy spectrum shows as a few merged emissions. So once the sweep names any 2.4 GHz Wi-Fi candidate, every channel 1–13 is tuned for 2 s, the emissions' own channels first. On real air this raised the networks found from 4 to 10, where tuning all 13 channels blind found 11.

   **Search all 5 GHz Wi-Fi channels** is off by default. It tunes each of the 28 5 GHz channels for 2 s after everything else, for access points too weak or too quiet for the sweep; this adds about a minute. At one indoor test location it heard frames, but no beacons, on channels 100 and 112, where the sweep showed nothing.

   **Search 5G bands below the noise** is off by default. It adds NR tunings across the band plan's sub-3 GHz FDD NR bands, whatever the sweep saw. In Europe these are n1, n3, n7, n8, n20 and n28: 34 tunings. In the United States they are n2/n25, n5, n12, n14, n66 and n71: 28 tunings. Each tuning lasts 8 s and they run after everything else, so the option adds up to the minutes shown beside it.
   - A quiet NR cell sends little more than its SS/PBCH blocks, and those add no measurable energy to a sweep.
   - Tunings already covered by an emission's NR candidates are left out.
   - Each tuning reports on its own, since one band can hold several operators' cells.
   - n78 and other wide TDD bands stay energy-led: they carry visible traffic where deployed.

   With **Sensitive**, a HackRF gets the gain each emission's measured level calls for and a Pluto uses its AGC; otherwise the receiver's own gain settings.

3. **Signals found.** Only what a decoder confirmed is listed, grouped by protocol, as soon as it is heard: **LTE** carriers by band and frequency with their cell PCIs, best reference-signal SNR and the network each cell broadcasts in its SIB1 (MCC-MNC, named for major operators, otherwise by country and code; a shared cell lists every network); **5G NR** cells by band and SS/PBCH block frequency with their PCIs and best PSS/SSS SNR; **Wi-Fi** channels with the networks named in valid beacons and probe responses (hidden networks by BSSID); **Bluetooth LE** advertising channels with the advertisers heard (advertised name, else address); **GPS** with the satellites in bit sync; and Zigbee/802.15.4 and LoRa channels with valid frames. **Open** opens that tuning in Live analysis. When every tuning for a protocol has finished without a confirmation, **Not heard** says so, and how much was checked. Not heard means not heard in this listening time, not absent.

**Devices.** Above the signals found, Discovery lists every transmitter a decoder heard in a valid (checksum-verified) frame, one row each, like a network scanner's host list. A device seen on several tunings is one row, with its frames counted together.

- **Wi-Fi:** access points by BSSID, with SSID, channel, security (Open, WEP, WPA, WPA2/WPA3 Personal or Enterprise, OWE) and Wi-Fi standard from the beacon. Clients appear only from frames they send themselves, linked to their access point. A locally administered (randomized) MAC is marked as such.
- **BLE:** advertisers by address, with address type (public, random static, resolvable or non-resolvable), name, 16- and 128-bit services, TX power and company. Scanners and connecting centrals are listed from their own requests, linked to the advertiser they asked.
- **Zigbee and 802.15.4:** PAN and short address, the IEEE address when a Zigbee frame carries it, and the role. A beacon from the PAN coordinator, or short address 0x0000 in Zigbee, marks the coordinator.
- **LoRaWAN:** end devices by DevAddr (with its NetID type) or, in a join request, by DevEUI. The LoRaWAN layout is marked as inferred, since a private LoRa payload can look the same.
- **Cells, satellites and ESB:** LTE and 5G NR cells by frequency and PCI (LTE with operator, TAC and cell ID from SIB1), GPS satellites by PRN, and ESB devices by address.

A destination address alone never adds a device, because nothing shows it is there. Vendor names come from the IEEE MAC registry and the Bluetooth SIG company identifiers, as carried by the bundled Wireshark decoder. Random BLE and randomized Wi-Fi addresses have no vendor.

A row opens the device's details. Each detail says whether it was decoded, looked up or inferred, and **Open in Live analysis** tunes to the channel that heard it. The level is the device's own RSRP or C/N0 for cells and satellites. For burst-received frames (Wi-Fi, BLE, Zigbee, LoRa, ESB, DSRC) it is the mean power over the device's own frames, as the receiver measured it from the samples each frame spans (**dBFS**). That measurement covers the whole sampled band, so a stronger transmitter on an adjacent channel at the same moment adds to it. Where no frame level is available it is the tuned channel's peak while the device was heard (**dBFS ch.**), which can include other transmitters on the channel. All levels are uncalibrated and depend on the gain.

**Devices CSV** exports the list, one row per device. **Frames PCAP** saves every valid frame the decoders heard in the scan as one PCAPNG for Wireshark, with one interface per link type. GPS, DSRC and ESB frames have no PCAP link type and are left out. At most 50,000 frames (4 MB of frame bytes) are kept per scan. **Text report** saves the scan as plain text in the manner of nmap: how it ran, what it did not cover, a table of devices per protocol, and the changes since the baseline. **Save results**, the data tee and the MCP `devices` tool carry the same list with the coverage: the bands swept and the tunings listened to. A device that is missing was not heard on those tunings, which does not prove it is absent.

**All detected energy** (folded away) holds the raw view. Each band shows a peak-hold line over the average power, with detected emissions shaded, and below it a **heat map** of peak level over time: newest at the top, one row per 500 ms sweep frame. Choose **2 min** or **10 min** of history; each pixel shows the strongest value under it, so short bursts stay visible. Hover the heat map for frequency, time and level. The table lists each emission: center, width, peak, height above the floor, share of sweep frames it was on air, when it was **first** and **last seen** above the floor (**now** when it was in the latest frame), its candidate protocols and the decoder verdict. Anything no raster names is named from the **Band plan** (Europe or United States, remembered): the allocation containing its center, narrowest first, shown as **Likely …** (FM broadcast, ADS-B, airband, DECT, cellular bands, 5G NR, ISM and SRD bands, radar and others from 0.5 MHz to 6.4 GHz). An allocation says which services may use a band, not which one is transmitting; energy alone identifies nothing. Sort the table by frequency, last seen, peak or on-air share, and tick **Active in the last 10 s only** to see what is transmitting now. Narrow constant tones at whole megahertz in a HackRF sweep are flagged as likely HackRF clock harmonics and hidden by default.

**Baseline.** **Use as baseline** keeps a completed (or stopped) run on this computer as the reference. Every later run then shows **Since the baseline**: **New signals** and **Gone** (LTE and 5G NR cells, Wi-Fi networks, BLE advertisers, Zigbee and LoRa channels, by identity), **New energy**, **Stronger** (both its max-hold and its usual level, the median of its peak in each sweep, at least 6 dB above the baseline's; either alone changes with bursts of interference that land in single sweep captures or fill them for a few seconds) and **Energy gone** (by frequency overlap); confirmed signals that are new carry a **new** badge, and emissions in the table their change. A signal is reported gone only when this run listened again, to the end, on the tuning that heard it (the sweep can pick different channels from run to run); energy is compared only where both runs swept, by frequency rather than by how the detector divided it into emissions: it is new when, across most of its frequency span, it was present in at least half of this run's sweeps and in under a tenth of the baseline's, and gone the other way round. Bursty transmitters and bursts of interference (on a HackRF, seen at 1400–1600 MHz at about the same level with and without the RF amp, so most likely entering after it) therefore do not count; neither does a transmitter on the air in fewer than half of the sweeps. The baseline keeps, for every frequency bin, how often it was active (about 80 KB for all bands). Levels are compared only when both runs used the same receiver and gain. BLE advertisers with a random address and no name are left out, since phones change those addresses every few minutes; GPS satellites move and are not compared. Intermittent transmitters can appear and disappear between runs without anything having changed. **Clear** forgets the baseline.

Devices are compared too, by identity: **New devices**, **Devices gone** and **Changed devices**, which names what changed, such as an access point's SSID or security, a Zigbee coordinator that opened joining, or a cell's network or TAC. New and changed devices are marked in the device list. A device counts as gone only when this run listened to the end, with the same decoder, on a frequency where it was heard before. A trait counts as changed only when both runs heard it. Rotating BLE addresses, randomized Wi-Fi client MACs and GPS satellites are not compared. A baseline kept before Airwolf listed devices compares no devices; keep a new one.

**Profile** sets how hard the decoders listen, like a network scanner's timing templates:

- **Quick** listens half as long, on Wi-Fi 2.4 GHz channels 1, 6 and 11 plus those the sweep saw energy on, and on at most 12 tunings besides the BLE advertising channels, shared across protocols so that each protocol the sweep found gets a turn. It skips BLE data channels (they name no device) and GPS. It is fast and misses more.
- **Normal** is every tuning the sweep calls for, once.
- **Thorough** listens twice as long on Wi-Fi, BLE, Zigbee, LoRa and ESB tunings and adds both channel searches. Wherever devices were heard it listens a second time, which finds more clients and names. It takes several minutes longer.
- **Watch** runs one normal scan, then keeps listening on the same tunings, pass after pass, until **Finish watching** or **Stop**. Devices are added and their last-seen times updated as they come and go. The sweep is not repeated, so energy and emissions are from the first pass.

Cells keep their full listen time in every profile, since they need the whole broadcast cycle.

**Slow AGC (HackRF, with Sensitive on).** The HackRF has no automatic gain of its own, and the always-listened channels (the BLE advertising channels, GPS) start at the full sensitive gain. When a tuning overloads the receiver, Discovery listens to it again one step lower, up to three steps: the RF amp first, then the LNA in 8 dB steps. A tuning counts as overloaded when more than 1 in 10,000 samples hit the 8-bit rails, or a frame's level is near full scale (−3 dBFS; −12 dBFS for Wi-Fi, whose OFDM peaks about 10 dB above its mean). The frames of both listens count. Gain changes only between listens, never during one. Later passes (Watch, Thorough's second listen) start from the gain that last worked, and in Watch a lowered tuning that stays well below full scale steps back up. The saved report and the text report give the gain each tuning ended at. The Pluto keeps its own AD936x AGC, and the FSW its reference level.

**Until stopped (monitor)** keeps sweeping, with the number of emissions active now in the status line; **Stop sweep and confirm** ends the sweep and starts the decoders. **Save and export** holds the file actions. **Save results** writes the emissions (with first and last seen), candidates and decoder results as JSON, and **Export CSV** writes one row per emission in the current order (identification and its basis: decoder, band/width/raster or band plan), both also while monitoring. Press **Stop** or leave the section to release the receiver; the results stay when you come back. A found signal opens on the receiver selected now.

Limits: a decoder listens for a few seconds per candidate (30 s for GPS), so intermittent transmitters can be missed; LTE and 5G NR cells are confirmed by their broadcast channel only, and GSM, UMTS and other systems without a decoder here stay energy in **All detected energy**. Without the 5G band search, NR is searched only where the sweep sees an emission. At one test location, indoors, neither of two real NR cells added measurable energy to the sweep: band 1 was flat within ±0.2 dB of the noise. Energy-led Discovery found neither cell. With the band search, one run found both (242 s including the sweep):

- an n28 cell, SSB 763.45 MHz, PCI 98: 97 MIBs in its 8 s tuning, SNR 4 dB;
- an n1 cell, SSB 2158.95 MHz, PCI 486: 3 MIBs, SNR −5 dB.

A cell that weak can be missed in any one run. A Pluto sweep is checked against the test sample source; it has not yet been run on a physical Pluto.

## IQ Capture and golden samples

For a captured frame, select its row and press **View IQ** in the frame inspector. The editor opens on that frame's original I/Q waveform and spectrogram. Adjust the start/end, zoom as needed, then **Save selection**. Stopping the receiver releases the HackRF and keeps the native frame cache available; a frame you have viewed is added to the persistent take library.

The cache retains up to 2,000 frames subject to a 64 MiB shared-block limit, with another 64 MiB of recent sample history. Overlapping frame windows share sample blocks. Older frames can expire; retuning/restarting, reloading or closing the app discards unpinned cache entries. A missing/gapped range is reported, never reconstructed. Packet-only PCAP imports and demo frames have no IQ. BLE following retains each frame's own tuning epoch.

To inspect traffic that has **not decoded**, choose **IQ Capture** in the left menu and record a take. This works for BLE, Wi-Fi, LTE, Zigbee/802.15.4 and other tunings even when the packet list is empty.

1. Select the board, protocol/channel, sample rate and gains on the left. Turn off BLE connection and auxiliary following: an IQ take uses fixed tuning.
2. Choose a duration and press **Record IQ**. It starts a fresh receiver session with those settings. Press **Stop take** to finish early, or let the duration expire. Settings stay locked during recording. Takes are stored locally and remain available after restarting Airwolf.
3. The editor aligns separate I and Q tracks, frame lanes and a spectrogram on one time ruler. Group lanes **By source** or **Per frame**; failed-CRC candidates and undecoded RF activity have separate lanes. Each frame clip shows the original sample envelope. Drag across the plot to create a selection; drag **IN / OUT** to trim it or hold Shift while dragging the selected area to move it. A packet marker selects that packet with the configured padding on both sides. In busy captures, use the **Frame** picker to choose an exact packet even when markers overlap. No decoder output is required to select a burst manually.
4. Use **Zoom selection**, the zoom buttons, **Fit take**, and the timeline position slider. The start/end fields select exact sample indices; the end is exclusive. Arrow keys move a focused marker by one sample, or 100 with Shift. Leave enough preamble and settling time around a packet; the default marker padding is 100 µs. LTE starts with the exact retained acquisition/combining interval, which already includes its required context; padding remains editable. These intervals are not exact isolated packet boundaries. If the selected captured frame is not recovered, the inspector stays empty until you choose another recovered frame.
5. **Selected IQ** automatically replays the exact selected samples through the native PHY after you release a drag or finish editing. It shows recovered frames, their bytes and CRC status, and whether bytes match a captured frame in that interval. Choose a recovered frame to inspect its fields without changing your IQ selection. If trimming cuts off the burst, the old result disappears; **Include complete frame + context** restores the captured interval and explicit context. No samples outside your selection are read by the replay receiver. **Clear IQ selection** stops replay and empties the inspector.
6. Drag the inspector divider or the divider above Selected IQ to resize. Add a description and **Save selection** to a new filename. Keep the resulting `.sigmf-data` and `.sigmf-meta` files together. **Open SigMF** reopens them for further editing. Removing an imported take leaves its source files intact; removing an original take deletes the local recording, so export useful snippets first.

A take uses at most **256 MiB** (16.7 seconds at 8 MS/s or 6.7 seconds at 20 MS/s); the local take library is limited to 2 GiB. The editor conservatively rounds the offered maximum duration down. Recording copies IQ into a bounded native buffer, then writes it after stopping RX. If a missing sample block is detected, recording ends before the gap; it never splices samples from different times together. The take states whether it reached its limit, stopped manually, or stopped at a gap. Closing/reloading the window stops and saves the take normally; an OS/process crash before saving can lose an unfinished take.

Exports preserve the original interleaved signed 8-bit I/Q bytes (`ci8`), with [SigMF](https://sigmf.org/) sample rate, actual RF/LO center, capture time, source indices and SHA-512 digest. Receiver settings, packet observations and completed replay results for the exact saved selection are optional Airwolf metadata, never injected into frame bytes. Replay results are explicitly marked as not independently verified. The LO can differ from the selected channel when the receiver uses offset tuning; both are preserved. Capture time is the host RX-start estimate, not a calibrated hardware timestamp.

**RF activity** selects transient energy regions independently of packet decoding; dashed clips show undecoded intervals. The picker also includes regions overlapping captured frames. Adjust them before saving. Detection uses an 8 dB rise over a temporal baseline in the current view, so persistent signals, weak bursts and very short views may produce no regions. These are observations, not protocol classifications or calibrated SNR readings.

**Amplitude: Auto** scales each waveform to its local peak; switch to **Full scale** for the ADC range. This changes only the plot, not the samples or spectrum power.

The spectrogram uses 2,048-sample Hann FFTs with 50% overlap and peak aggregation in time/frequency. Color represents **peak dBFS per FFT bin**, not dBm or averaged noise power. At a time zoom narrower than one FFT window, the spectrogram is blank and the envelope still shows the samples. Clipping counts samples where either component reaches an ADC rail. Import currently supports single-channel, fixed-tuning `ci8` SigMF with one capture segment and no headers/offsets; it does not verify an imported digest automatically.

A saved selection is a candidate golden fixture. Review its expected packet bytes independently before declaring it an oracle: attached packet annotations are observations from the current decoder. Developers can verify the digest and replay a selected sample through the native PHY without transmitting:

```sh
python3 native/tests/replay_sigmf.py path/to/sample.sigmf-meta
# Add independently checked expectations to turn replay into a regression gate:
python3 native/tests/replay_sigmf.py path/to/sample.sigmf-meta --expect-hex YOUR_PACKET_HEX
```

Build the native test tools first (`npm run native:build`). Replay uses the receiver context saved by Airwolf; recordings made without a packet decoder remain useful for spectrum analysis. The native frame cache is automatic; continuous full-band recording to disk is not implemented yet. In-app selection replay supports the stored native receiver settings at 8, 10, 16 and 20 MS/s (Wi-Fi requires 20 MS/s). Imports without decoder settings can use the current receiver settings explicitly; sample rate and LO must match the recording. Results are limited to 256 frames per selection and report omitted frames. Rendering is bounded to 64 lanes and 256 clips in the visible interval; zoom or use the frame picker for dense captures.

## Frequency-mask trigger

A mask trigger records IQ only when something appears: draw a limit line over the spectrum, and every time the signal rises above it Airwolf keeps the IQ around that moment as a take in the IQ library.

1. Start live reception (HackRF, Pluto+ or FSW) at fixed tuning. Following a BLE connection or auxiliary/periodic advertising cannot be combined with a mask.
2. Press **Mask trigger** above the spectrum. Choose a shape:
   - **Flat · displayed span**: one level in dBFS across the span currently shown. Zoom the span to watch a narrower band.
   - **Learn from Max hold**: turn on **Max hold** first and let it collect the normal background. The mask follows that trace across the whole sampled band, plus the margin you choose. Signals that are always there do not trigger; anything new above them does.
3. Set **Before** and **After** (0–250 ms each), then **Arm mask**. The receiver restarts with the mask; the mask is drawn as a dashed red line, and the header shows **Mask armed · N takes**.
4. Each take appears in **IQ Capture** as _Mask trigger · frequency · time_, with the decoded frames inside it. Its notes give the crossing's level, the mask level and frequency, and where in the take the crossing is. Select, replay, export or remove it like any other take.

The receiver checks every 2,048-sample FFT window (50% overlap) against the mask as it computes them, the same peak levels the Peak detector shows, so a burst shorter than one display update is not missed. A take covers the first crossing window plus the before and after margins exactly. The trigger re-arms only after a take's end, so takes never overlap; a burst still running at the end of the after margin can trigger again. Mask takes count toward the 2 GiB take library limit. When it is full, or a crossing's samples are no longer held (a reception gap, or when IQ history is full), that trigger is skipped and the reason shown. Mask levels are display dBFS, not calibrated dBm. Recording a regular IQ take while armed records without the mask.

## Open and save captures

**Open capture** imports classic PCAP and PCAPNG. A PCAPNG file may mix link types; each packet uses its interface's link type, and timestamp resolution and the Wi-Fi FCS length (`if_fcslen`) are read from the interface. Supported link types include IEEE 802.15.4 with FCS (195), without FCS (230), with a TAP header (283), BLE link-layer packets (251), BLE with standard radio metadata (256), Wi-Fi MAC frames (105) and Wi-Fi with radiotap (127), LTE and 5G NR RRC exported PDUs (252), LoRaTap v1 (270), and Airwolf's private EnOcean/LoRa USER0 framing (147). Import is limited to **32 MB / 10,000 frames**. Unsupported link types are rejected explicitly; a PCAPNG interface of another type is fine as long as none of its packets are imported. Airwolf saves Wi-Fi with a radiotap header (127): its flags say per frame whether an FCS is present or failed, and it keeps the rate, PHY, short preamble, HT MCS/guard interval/coding/format/STBC, channel frequency and RSSI, which Wireshark shows and import restores. The received HT-SIG length and OFDM symbol count are not kept. Zigbee and 802.15.4 are saved with an IEEE 802.15.4 TAP header (283), which says per frame whether an FCS is present and keeps the channel (page 0, channels 11–26) and RSSI. LoRa is saved as LoRaTap v1 (270): frequency, bandwidth, spreading factor, coding rate, sync word, inverted chirps and the PHY CRC result, which Wireshark shows without a plugin. RSSI is written as not available, since Airwolf's levels are uncalibrated; LoRaTap has no way to mark SNR as missing, so it reads 0 dB and import ignores it. An Airwolf extension after the standard header, which Wireshark skips, keeps the received PHY CRC, header validity and LoRaWAN version for import. LoRaTap v1 files from other tools open too (v0 lacks the coding rate and CRC state and is refused); without the extension a payload whose CRC the file reports as bad opens **unchecked**, because the received CRC value isn't recorded. Demo frames export without channel, RSSI or rate, since that context is invented. Older Airwolf files (105, 195, 230, and LoRa in USER0) still open; for Wi-Fi among them, Wireshark's `editcap` drops their classic-header FCS flag when it converts them to PCAPNG, so such frames open with their FCS **unchecked**. Select the Zigbee or 802.15.4 profile appropriately before opening that family's capture.

**Export PCAP** saves the currently filtered/visible set, not every historical packet. Clear the text/integrity filters before exporting the whole retained list. When the set shares one link type it is saved as classic PCAP. When it mixes link types (for example Zigbee and BLE), it is saved as one PCAPNG file with an interface per link type, in list order; each BLE frame then keeps its radio metadata (DLT 256) where it has it. EnOcean ERP1 and ERP2 can share the private EnOcean format.

**Capture to file** (live input) writes every decoded live frame to a PCAP file as it arrives. It doesn't depend on the packet list: frames are written even after they drop out of the **Latest** history, and the text, integrity and device-address filters don't apply. Choose the file when you start: a `.pcapng` file (the default) holds every link type in arrival order, one interface per type; a `.pcap` file holds one link type. The button shows **Recording · N** with the number of frames written, and clicking it again closes the file. With a `.pcap` file, a second link type arriving in the same capture (for example BLE with and without radio metadata) goes to a sibling file named after the type, such as `capture-ble.pcap`; an existing file is never replaced. GPS, DSRC and ESB have no PCAP link type and are counted but not written: use **IQ Capture** for those. A disk error stops the capture and says why. Capture continues across receiver restarts until you stop it.

### Opening exports in Wireshark

Wireshark dissects the standard link types above on its own, including LoRa exports (LoRaTap), whose public-sync payloads go to its LoRaWAN dissector. EnOcean, and LoRa files saved by earlier Airwolf versions, use Airwolf's private USER0 framing, which Wireshark shows as raw data unless you install the bundled plugin, `airwolf.lua`. You can find it in the app's resources folder under `wireshark/`; in the source tree it is `scripts/wireshark/airwolf.lua`. Copy it to Wireshark's personal Lua plugins folder (Wireshark: **Help → About Wireshark → Folders → Personal Lua Plugins**) and restart Wireshark. For a single run, use `tshark -X lua_script:airwolf.lua -r capture.pcap`.

- **LoRa (USER0 files from earlier versions):** the plugin shows the PHY context (spreading factor, bandwidth, coding rate, frequency, sync word, inverted chirps, header validity) and rechecks the PHY CRC against the payload. Payloads with the public sync word (0x34) go to Wireshark's own LoRaWAN dissector. Private (0x12) and Meshtastic (0x2B) payloads stay raw.
- **EnOcean:** the plugin shows the ERP1 or ERP2 telegram type, sender and destination IDs, data and status, and rechecks the CRC-8 or SUM-8 checksum. ERP1 RPS switch telegrams (nibble-packed) and the secure low-power switch layout stay raw. Equipment profiles, teach-in and security are decoded only in Airwolf's inspector.

The plugin claims USER0 (link type 147) for every capture Wireshark opens. A record without an Airwolf header is shown as raw data. If another tool's captures also use USER0, remove the plugin when you open those.

BLE export uses standard DLT 256 radio metadata when channel and PHY are known for every exported frame, preserving the representable channel, PHY and direction information. Otherwise it falls back to raw DLT 251 and reports the missing metadata. Neither format preserves receive epoch, event number, timestamp uncertainty or connection CRCInit. Keep the preceding CRC-valid CONNECT_IND together with data frames so Airwolf can recover CRCInit on import. A capture's reported CRC/MIC flags are shown as reported evidence, separately from checks Airwolf actually performs; filtering out connection setup may leave a data CRC **unchecked**.

An imported packet file contains no IQ, so it cannot reproduce the spectrum/waterfall. Use SigMF from the IQ editor to retain the original waveform. The raw-hex button accepts frame bytes for manual inspection; it does not generate RF traffic.

EnOcean files use the existing `AFER` v1 private header, retained from the Airframe name: 4-byte ASCII magic, version byte `01`, PHY byte `01`/`02`, two zero bytes, little-endian 32-bit frequency in Hz, then unchanged radio bytes. These exports are not ESP3 serial captures and need a matching dissector in third-party tools.

## Protocol coverage

The protocol catalog separates planned coverage from implemented reception. Amazon Sidewalk, KNX-RF, Z-Wave, Wi-SUN, Wireless M-Bus/OMS, mioty and proprietary sub-GHz BLE profiles are planned. Their names/presets do not mean packets can currently be demodulated. Native receivers cover the specified BLE, 2.4 GHz 802.15.4, EnOcean, DSSS/CCK and non-HT OFDM Wi-Fi, LoRa CSS, Nordic Enhanced ShockBurst (dynamic payload), CEN DSRC and UHF RFID (receive-only), LTE broadcast and 5G NR SS/PBCH (MIB) subsets; no complete standard-conformance claim is made.

BLE legacy advertising has been received on real HackRF hardware on macOS. Wi-Fi also has externally recorded-IQ regression tests. Other implemented PHYs and following have generated-IQ tests; those do not establish OTA interoperability, receiver sensitivity or complete standards conformance. The CI matrix checks native/software builds and packaged launches without a board. See [architecture and roadmap](https://github.com/mikro-design/airwolf/blob/main/docs/architecture.md) for details.

## Troubleshooting

| Symptom                         | Check / action                                                                                                                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HackRF not found                | Refresh device, confirm USB data cable and direct port, close other SDR apps; check Windows WinUSB or Linux permissions. A board in DFU mode is not a normal RX device.                                   |
| Access denied / busy            | Stop other radio programs. Check the Linux user's udev/group access.                                                                                                                                      |
| Spectrum but no packets         | Match exact protocol, channel and PHY. BLE data needs actual AA/CRCInit. Verify that the transmitter is active. Adjust gain; more gain can also overload the receiver.                                    |
| Many bad CRCs                   | Check channel, PHY, AA/CRCInit, antenna and gain. Try less gain near strong transmitters. Invalid candidates can come from noise.                                                                         |
| CRC unchecked                   | Check whether the format contains a CRC and whether required connection context is available. Retain CONNECT_IND when exporting BLE data.                                                                 |
| Following never acquires        | Start before a new connection, tune the advertising channel used for setup, and ensure the relevant advertisement/CONNECT_IND are received. An already-running connection cannot be joined automatically. |
| Following stops                 | Read the footer's reason. Unsupported changes, encryption or missing control context require a new capture; missed events/control packets are possible.                                                   |
| Native queue drops / USB error  | Try a direct USB port/cable, close heavy workloads, reduce sample rate for fixed reception, then stop/restart. Following continues through queue drops; a malformed USB transfer ends it.                 |
| Detailed decoding failed        | Click **Retry**. If the bundled decoder is missing, reinstall Airwolf; there is no external decoder to configure.                                                                                         |
| Spectrum missing after import   | Expected: PCAP contains packets, not IQ. Select a live source for spectrum.                                                                                                                               |
| Saved capture has fewer packets | Export uses current filters and the retained list. Live history keeps the newest frames up to the **Live frame history** setting (default 2,000).                                                         |

For dependency diagnostics, the packaged receiver can enumerate devices independently:

```sh
# macOS
/Applications/Airwolf.app/Contents/Resources/native/airwolf-radio --list
# Debian package
/opt/Airwolf/resources/native/airwolf-radio --list
```

```powershell
# Default Windows per-user install; adjust if a different folder was selected.
& "$env:LOCALAPPDATA\Programs\airwolf\resources\native\airwolf-radio.exe" --list
```

Copy the exact error into an [issue](https://github.com/mikro-design/airwolf/issues), together with app version, OS/CPU architecture, protocol/channel/PHY and gain/rate settings. Small reproducible captures are helpful when you are comfortable sharing their contents.

## Wi-Fi and LTE reception

Choose **Wi-Fi** for 20 MHz channel-center presets in 2.4 and 5 GHz, plus 5935, 5955, 5975 and 5995 MHz near the bottom of 6 GHz. Channel 14 uses its 2484 MHz center and a 22 MHz guide. These presets describe channel centers, not a regional transmit authorization. Wider bonded Wi-Fi channels and the rest of 6 GHz are not provided as presets. A channel near 6 GHz can extend beyond HackRF’s specified RF range even when its center is selectable.

Choose **LTE**, select a **band** and **receive link**, then enter an **EARFCN**. The frequency updates on Enter or leaving the field. FDD bands expose downlink and uplink; TDD shares one frequency range; SDL bands offer downlink only. Invalid EARFCNs revert to the current channel. The **Bandwidth guide** is a user-selected 1.4–20 MHz overlay, not a measurement or an assertion that every width is defined for every band. The preset table covers bands 1–14, 17–53, 65–76, 85, 87 and 88; omitted numbers have no preset.

Wi-Fi selects 20 MS/s initially. LTE selects 8 MS/s for MIB reception to reduce CPU use; higher rates remain available for a wider spectrum view. Both show a nominal channel-width guide. At lower sample rates only part of a wider channel is sampled. The analog filter also reduces usable bandwidth near the sampled edges. **Wi-Fi:** native packet reception requires **20 MS/s** and a supported 2.4 GHz channel 1–13 or 5 GHz channel. On 2.4 GHz it receives DSSS at 1/2 Mb/s and CCK at 5.5/11 Mb/s, including long and short preambles where defined. Both bands support non-HT OFDM at 6, 9, 12, 18, 24, 36, 48 and 54 Mb/s. Received PSDUs include their original FCS; the packet list checks CRC32 and selecting a frame invokes the native 802.11/upper-layer inspector. HT20 additionally supports single-stream MCS 0–7, BCC/LDPC, mixed format with either guard interval, greenfield with 800 ns guard, STBC and independently verified A-MPDU members. HT40, multiple independent spatial streams, VHT/HE/EHT, PBCC and Wi-Fi decryption are not implemented. MPDUs are currently bounded to 4,095 bytes. The 20 MS/s capture does not cover the entire nominal 22 MHz DSSS main lobe; analog filtering and adjacent traffic can affect reception. Channel 14 and 6 GHz presets provide spectrum only. Generated IQ verifies the implemented rates; external generated DSSS/CCK fixtures and recorded OFDM IQ provide additional regression coverage. Real 1 Mb/s DSSS, OFDM and HT20 MCS 3 frames on this macOS setup passed independent CRC, selection, IQ export and exact replay checks. CCK reception over the air remains unverified.

**LTE:** select a downlink/TDD center. A separate bundled native worker performs cell search and PBCH decoding, producing CRC-verified **MIB** rows at 8, 10, 16 or 20 MS/s. When enough of the cell bandwidth is sampled, SI-RNTI control-channel and PDSCH decoding also produces **System information** rows for SIB1 and the implemented schedules advertised by SIB1. If bandwidth is insufficient, use the displayed **Use … MS/s** action.

Every cell in view is followed at once, up to three, each with its own MIB and system information rows labelled by PCI. Cell search reports one cell per PSS identity (PCI mod 3), so cells that share an identity show only the stronger one. In generated tests a cell 6 dB below its neighbour is still found (data load reduces that); the public FDD recording yields both of its cells, PCI 142 and 86, at all four rates. System information is decoded for each cell whose bandwidth the sample rate covers; the **Use … MS/s** action asks for the widest cell seen in the last second. Following three wide cells with system information at 20 MS/s takes about twice the CPU of one. Select a row for native RRC fields; capture metadata shows PCI, PRBs, antenna ports and SFN, and the cell's reference-signal **SNR**, **RSRP** and **RSRQ** measured in the subframe that decoded: over the central 6 PRB for MIB rows and over the whole cell for system information and paging. SNR and RSRQ are in dB. RSRP is one reference resource element's power relative to a full-scale input (**dBFS**); it is not calibrated to dBm and changes with LNA/VGA gain, so it compares cells only at the same gain. On the public FDD/TDD recordings the ranges of the MIB measurements agree within 0.5 dB across all four input rates, and RSRP over the 72 central subcarriers matches the recordings' measured power within about 1 dB (FDD). Supported scheduling cases have generated and recorded-IQ tests; this does not cover every network configuration. Ordinary P-RNTI paging also produces **PCCH · Paging** rows and native RRC fields. Paging records identify phones; see [Legal use](#legal-use). In TDD cells, paging in the special subframes uses the DwPTS length that SIB1 gives, including Release 11 special subframe pattern 9; extended-CP patterns with a 5- or 8-symbol DwPTS are skipped, and system information is decoded only in ordinary downlink subframes. LTE-M/NB-IoT paging, every TDD layout, UE user traffic, uplink SC-FDMA and cellular decryption remain unsupported.

LTE frame IQ covers the acquisition/combining interval, not a single byte-aligned burst. Saved SI and paging selections carry bounded cell/CFO context so replay can reacquire timing and recheck the control-channel and transport-block CRC from the selected samples. Packet annotations never supply replayed payload bytes. PHY CRC bits are checked before publication but are not appended to RRC bytes. Classic PCAP export uses standard Upper PDU encapsulation; reimported payloads have unchecked CRC because that format does not preserve the physical reception check. Generated LTE fixtures share the upstream TX/RX library; separate public HackRF recordings test FDD/TDD MIBs, and saved local HackRF IQ has produced CRC-valid SIB1, SIB2/3/4/7 and paging with exact selected-IQ replay. These checks do not establish calibrated sensitivity or complete network interoperability. Monitor dropped samples and CPU usage, especially at higher rates.

## 5G NR cells

Choose **5G NR** and a center frequency between 400 MHz and 6 GHz at **16 or 20 MS/s** (20 MS/s is selected). A native worker searches the FR1 sync raster within the sampled band (TS 38.101-1 5.4.3) for SS/PBCH blocks: within ±4.9 MHz of the tuning for 15 kHz blocks below 3 GHz, and ±3.1 MHz for 30 kHz blocks from 3 GHz. Primary and secondary synchronization give the physical cell ID (0–1007). Each block's PBCH is decoded, and its 24-bit CRC must pass. A cell's MIB rows are listed only after a second block of the same cell confirms the frame timing; a block that decodes without confirmation is counted, not listed.

Each row is a **BCCH-BCH · MIB** labelled by PCI. Selecting it shows the native NR RRC fields: SFN MSBs, common subcarrier spacing, SSB subcarrier offset, DMRS position, CORESET#0, search space #0, cell barred and intra-frequency reselection. The capture metadata shows:

- the SSB frequency, with its band and GSCN;
- the full SFN, half frame, block index and kSSB;
- the PSS/SSS **SNR**, and **RSRP** in dBFS, which depends on gain like LTE's;
- the receiver frequency offset the search removed.

The search removes the receiver's DC offset per 20 ms window. On a HackRF that offset was larger than the cell's signal, and an SS/PBCH block, unlike an LTE carrier, has no reserved DC subcarrier.

Saved IQ of a row replays from its exact block interval with the cell's context (PCI, spacing, SSB frequency, frequency offset), so the PBCH CRC is rechecked from the selected samples. PCAP export uses the `nr-rrc.bcch.bch` exported PDU (link type 252); reimported MIBs are **unchecked**.

Limits:

- Only the strongest cell at each raster position decodes.
- 30 kHz blocks below 3 GHz (used by some n41 cells) are not searched.
- How often a block decodes depends on its PBCH SNR. A real n1 cell sharing spectrum with LTE (DSS) decoded about one block in ten (107 MIBs from 1,000 blocks in 20 s live).
- SIB1, paging, FR2, user traffic and NR decryption are not implemented.

On real air (macOS, HackRF with the RF amp on, indoors), an n1 cell at SSB 2158.95 MHz (PCI 486) gave:

- 90 MIBs in 20 s at 2156 MHz and 107 at 2160 MHz, with consistent SFNs, no dropped samples and no device shortfalls;
- a first MIB after about 2–4 s.

The Discovery band search later found an n28 cell there (SSB 763.45 MHz, PCI 98). No NR cell was found in n3, n7, n8, n20 or n78. 30 kHz reception is tested with generated signals only.

## NB-IoT cells

Choose **NB-IoT** and the carrier frequency (450–2690 MHz) at 8, 10, 16 or 20 MS/s. The receiver tunes 250 kHz above the carrier, so the HackRF's DC spike stays outside the 180 kHz NB-IoT channel, and filters the carrier down to 1.92 MS/s. It searches for the narrowband synchronization signals (NPSS, then NSSS for the cell ID, 0–503), decodes the MIB-NB from the NPBCH and then the SIB1-NB the MIB-NB schedules. Every row passed its CRC. Tuning errors up to ±24 kHz are found and removed. Once the cell is found, the receiver measures the remaining frequency error from the NPSS itself, averaged over frames: on a weak real cell the cyclic-prefix estimate it used before wandered by hundreds of hertz, enough to fail SIB1-NB while the MIB-NB still decoded.

Each row is labelled by NCellID:

- **BCCH-BCH · MIB-NB**: SFN MSBs, hyper-frame LSBs, SIB1-NB scheduling (repetitions and size), value tag, access barring and the operation mode (standalone, guard band or in-band).
- **BCCH-DL-SCH · SIB1-NB**: the cell's network (PLMN), tracking area, cell identity, band, cell selection and the scheduling of the other SIBs. One row per 256-frame SIB1-NB period; the decoder combines repetitions until the CRC passes.

Selecting a row shows the native RRC fields. Capture metadata gives the full SFN and subframe of the first subframe used, the number of subframes combined, antenna ports, the frequency offset removed, and the NRS **SNR**, **RSRP** (dBFS, which depends on gain like LTE's) and **RSRQ**. PCAP export uses the `lte-rrc.bcch.bch.nb` and `lte-rrc.bcch.dl.sch.nb` exported PDUs (link type 252); reimported rows are **unchecked**. Saved IQ of a row replays with the carrier offset, and the CRC is checked again from the selected samples.

Tested with generated standalone carriers (from 0 dB SNR, 8/10/16 MS/s, offsets to ±24 kHz, with sample gaps and noise-only input, and Rel-14 SIB1-NB buried so deep that only combined repetitions decode) and on one real cell: a band 20 guard-band carrier with two antenna ports and Rel-14 SIB1-NB scrambling, received on a Pluto. There, 40 s of live reception gave 61 MIB-NB and 16 SIB1-NB rows with no sample gaps; each SIB1-NB needed 2 to 15 repetitions combined, and Wireshark read it as a complete message. The cell was weak (NRS SNR about −5 to +3 dB), and reception sometimes lost it for several seconds. In-band and standalone real cells, and HackRF reception over the air, are not tested. NB-IoT broadcasts are cell broadcasts and identify the operator's cell, not phones or devices.

Discovery searches for NB-IoT cells itself (see [Discovery](#discovery-find-signals)): it tunes to the middle of each LTE carrier in an NB-IoT band and searches the whole tuning for anchor carriers, in-band, guard band or standalone. The search collects 0.4 s, scores every 5 kHz step within ±6.3 MHz (16 MS/s) or ±7.9 MHz (20 MS/s) of the tuning for the NPSS, and receives the strongest three carriers it finds, each with its own receiver. Rows keep the tuning as their frequency and carry their carrier's offset from it; capture metadata shows the carrier as _carrier … MHz (found by search)_, and replaying a row's saved IQ decodes that carrier again. Tested with two generated cells 4.6 and 2.1 MHz from the tuning at 16 MS/s, with noise alone giving no carrier, and offline on a 12 s real recording of the guard-band cell above (8 MS/s), where the search found the carrier 265 kHz from the tuning and decoded every SIB1-NB in it. Not yet tested live through Discovery on real air. A 20 MHz LTE carrier is wider than the search: its guard bands lie outside it.

Not implemented: paging, SIBs other than SIB1-NB, non-anchor carriers, LTE-M, uplink and user traffic.

## LoRa reception and IQ replay

Choose **LoRa**, set the transmitter frequency (868.100 MHz initially), and choose
its bandwidth: 125, 250 or 500 kHz. **Auto 7–12** listens for the implemented
spreading factors at that one frequency and bandwidth. Use a fixed SF to reduce
work when it is known. The receiver reads coding rate, payload length and CRC
presence from an explicit PHY header. A header may announce an empty payload,
followed only by its PHY CRC (zero for no bytes): such a frame is listed as
**Empty LoRa payload** when that CRC is correct. An empty payload without a CRC,
or whose CRC fails, has nothing beyond the header's 5-bit checksum to tell it
from noise, so it is not listed; a failed CRC still counts as a checksum failure.
Empty payloads were checked with generated signals only. Implicit headers (other
than Class B beacons, below), SF5/6, FSK and LR-FHSS are not implemented.

**Class B beacons** receives LoRaWAN Class B beacons instead of ordinary packets.
Beacons are sent without a PHY header or PHY CRC, at coding rate 4/5 with a
10-symbol preamble, so their length follows from the spreading factor (LoRaWAN L2
1.0.4 section 13). Typical settings are 869.525 MHz, SF9, 125 kHz in EU868, and
SF12, 500 kHz in US915, where beacons hop across 923.3 + 0.6·k MHz (k = 0–7) every
128 s. Turning the mode on selects normal chirps (beacons are not inverted) and
limits the spreading factor to 8–12. The packet list checks both beacon CRCs: the
frame is correct only when both match. The inspector shows Param (time precision),
Time (seconds since the GPS epoch, shown as a GPS-time date), InfoDesc and the
gateway's coordinates or NetID and gateway ID. The CRCs detect transmission
errors; they do not authenticate the gateway. PCAP export marks these frames with
LoRaTap's implicit-header flag. Beacon reception has been checked with generated
signals, including the specification's EU868 example, not yet with a real
gateway.

Choose the transmitter's public (0x34), private (0x12) or Meshtastic (0x2B) sync
word and normal or inverted chirps. Meshtastic packets are encrypted and are shown
as raw payload bytes. Public sync alone does not prove that a payload is LoRaWAN.
Leave **MAC version** at **Unknown** unless the network version is known;
unknown-version and LoRaWAN 1.1 frame options remain opaque. Without keys,
encrypted payloads and join accepts remain encrypted and the MIC remains
unverified. A correct PHY CRC does not authenticate a sender or message.

To verify and decrypt LoRaWAN 1.0.x frames, open **LoRaWAN keys** in the **LoRa
settings** panel. Add **Session keys** (a label, the 8-digit hexadecimal DevAddr
and the 32-digit NwkSKey and AppSKey) for data frames, or a **Root key** (the
16-digit DevEUI and 32-digit AppKey) for join messages. Enter identifiers most
significant byte first, as network servers print them. One entry per device is
allowed, at most 32 of each kind. Session keys verify the MIC and decrypt
FRMPayload (port 0 MAC commands with NwkSKey, other ports with AppSKey); a root
key verifies join requests and decrypts join accepts. Session keys are not
derived from captured joins: copy them from the network server. LoRaWAN 1.1
keys are not supported.

The inspector reports whether the MIC was verified with the supplied key. A
wrong key, a damaged frame and a frame counter above 65,535 all fail: only the
counter's low 16 bits are sent, and Airwolf does not track the high bits. A
failed MIC withholds the decrypted payload. Decrypted fields are marked as
derived data. Keys are stored like Zigbee keys (OS-protected or explicitly
session only), are never shown again after entry, and are never written to PCAP
or IQ exports. A verified MIC does not establish freshness or prevent replay.

Select a frame to inspect its native PHY and applicable MAC fields. **View IQ**
keeps the original packet interval plus real trailing synchronization samples;
the IQ panel labels that tail **Replay context**. Saving retains those exact
samples and receiver settings. A capture ending too early can still lack enough
context to replay. Long SF12 frames can exceed the automatic 64 MiB history;
record a manual IQ take at 8 MS/s when needed (the 256 MiB limit holds about
16.7 seconds). PCAP export uses LoRaTap v1 with the PHY context, followed by the
unchanged payload bytes (never decrypted ones); Wireshark reads it without a
plugin (see **Open and save captures**).

Validation includes independent generated signals, a public recorded HackRF
fixture and the full desktop selection/export/replay path using recorded IQ.
Live local LoRa reception and calibrated sensitivity have not been established.

## Nordic Enhanced ShockBurst (ESB)

Choose **ESB** and a **Decode channel**: channel _n_ is 2400 + _n_ MHz, 0–125
(channel 2, 2402 MHz, initially). Set **Data rate** to the transmitter's 250
kb/s, 1 Mb/s or 2 Mb/s (2 Mb/s initially). ESB is decoded with a dynamic
payload (9-bit packet control field), as used by nRF24L01+ and nRF5 ESB. Any
of the four sample rates works. The payload length is read from the packet
control field. With static payload length (the nRF24L01+ default) that field
is still sent but its value is not defined by the specification, so such a
transmitter is decoded only if its length field happens to match the payload;
otherwise its frames fail the CRC. Lengths over 32 bytes (an nRF52 link set up
for longer payloads uses a different, 8-bit length field) are not decoded; for
the configured or a confirmed address they are counted as sync candidates
without a decoded frame.

Leave **Address** empty to receive promiscuously: any 3–5 byte address with
CRC-16. Random noise passes a CRC-16 check a few times a second at these bit
rates, so a new address is not shown until a second CRC-valid frame from it
arrives within 4 seconds; both frames are then listed. A single isolated
transmission is therefore never shown in promiscuous mode. Enter the address
(3–5 bytes of hex in on-air byte order, e.g. `E73A5C19B2`) to receive only
that address without confirmation. **CRC-8** is available only with an address;
promiscuous reception always uses CRC-16. A malformed address turns decoding
off until it is corrected.

The receiver searches for the configured address, and for up to four addresses
confirmed in promiscuous mode, as a whole known preamble-and-address pattern,
then decides bits with a Viterbi detector that tracks the carrier offset and
the intersymbol interference of each frame. In independently generated test
signals this needs about 3–4 dB less SNR at 1 and 2 Mb/s than slicing each
bit against the preamble did, and keeps receiving at ±300 kHz carrier offset
at those rates. At 250 kb/s the channel filter passes ±400 kHz and stops at
650 kHz, short of an ESB neighbour 1 MHz away. A transmitter up to ±250 kHz off
frequency is received (97–98 of 100 generated frames), at ±300 kHz about
57 of 100. A ±450 kHz filter received about 87 of 100 at ±300 kHz but lost about
2 dB of sensitivity and half the frames next to a neighbour 40 dB stronger.
Real transmitters and interference have not been measured.

For a configured or confirmed address, frames with a bad CRC are kept and shown
as **CRC incorrect** when the frame's start was found with high confidence;
from a weaker start only CRC-16-valid frames are shown. When a single bit error
makes a CRC-16 frame fail, the receiver may correct it; the frame is then marked
**1 bit corrected**. Correction is only tried on frames whose other decisions
were clear and whose signal ended after the CRC, because a flip can also turn a
frame with three or more errors into a wrong one that passes the CRC. The
inspector recomputes the CRC from the displayed bytes and shows the address,
payload length, PID, NO_ACK, payload and received/calculated CRC. There is no
Wireshark dissector for ESB and no PCAP link type: PCAP export of ESB frames is
refused; select a frame, choose **View IQ** and **Save selection** to keep it as
SigMF. Replaying a selected frame uses the address it was received with.

Classic ShockBurst (static payload length, no packet control field), payload
encryption and device-specific formats on top of ESB (for example vendor
keyboards and mice) are not decoded. Validation uses independently generated
signals through the production receiver and IQ replay, and over the air an
nRF52840 test transmitter (ESB 1 Mb/s and 2 Mb/s, promiscuous, 5-byte address,
CRC-16) at 8 MS/s: 979 to 1000 of 1000 frames per run with exact bytes and CRC
on a HackRF and on a Pluto, and 58,131 in 10 minutes on a HackRF, none damaged. 250 kb/s,
CRC-8 and other transmitters have not been tested over the air.

## Custom GFSK and O-QPSK formats

**Custom** receives frames from radios that follow no published standard, such as TI CC1101/CC2500, Silicon Labs Si4x6x, Semtech SX127x in FSK mode, nRF chips in raw mode, and custom firmware. You define the frame and Airwolf receives only what matches it. Each row is labelled **Custom**, and the inspector warns that its field boundaries come from your settings, not from a standard.

Set the centre frequency to the transmitter's (1–6000 MHz), then fill in **Custom format settings**. **Start from** loads a chip's common defaults. The chip's own registers decide the real format, so check them against the transmitter.

| Setting                   | Meaning                                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bit rate, deviation       | 10 kb/s–2 Mb/s. The deviation (default: half the bit rate) sets the channel filter width.                                                                               |
| Sync word, length, errors | 16, 24 or 32 bits in hex, sent in the chosen bit order. 1–3 allowed bit errors find more frames at low SNR but start on noise more often; frames found that way say so. |
| Bit order, invert tones   | MSB or LSB first within each byte. Invert when the higher tone means 0.                                                                                                 |
| Length                    | **Fixed** data bytes, or a **length byte** at a byte offset after the sync word: data after it = value + adjust. **Max length** caps it.                                |
| Whitening                 | None, PN9 (x⁹+x⁵+1, seed 0x1FF: CC1101, Si446x, SX127x) or BLE's channel-seeded whitening. It covers data and CRC.                                                      |
| CRC, CRC from byte        | None, or a catalogue CRC (CRC-16/CMS as CC1101, CCITT-FALSE, KERMIT, IBM-SDLC, ARC, CRC-8, CRC-24/BLE, CRC-32) over the data from that byte, appended after the data.   |

A frame starts only after at least 8 alternating preamble bits, followed by the sync word with its two tones clearly separated. With a CRC, frames with a correct CRC are shown, as are frames with an incorrect CRC whose sync word matched exactly. A frame whose sync word needed allowed errors and whose CRC fails is not shown. With no CRC, every frame that matches the sync word is shown and marked unchecked. The inspector recomputes the CRC from the displayed bytes.

The bit rate must give a whole number of samples per bit after decimation; every rate in the list does at 8, 10, 16 and 20 MS/s. UART-style rates (9.6, 38.4, 76.8 kb/s), 4-FSK, OOK/ASK, Manchester and FEC are not supported. Bits are decided by a limiter-discriminator. On generated signals at modulation index 1, it receives 88 of 100 22-byte frames at 11.4 dB Eb/N0, close to the theoretical limit for noncoherent FSK. Live over-the-air reception has not been verified.

**Modulation: O-QPSK (802.15.4)** uses the 2.4 GHz IEEE 802.15.4 PHY (250 kb/s, 2 Mchip/s, 32-chip DSSS, the same receiver as **802.15.4**) with your own SFD and framing. This fits proprietary stacks on 802.15.4 radios that change the SFD or drop the PHR and FCS. The SFD is 8 or 16 bits; each byte is sent low nibble first, as in 802.15.4. Its first symbol (the low nibble of its first byte) must not be 0, because zero symbols are the preamble. A frame needs at least two preamble symbols before the SFD. Data bytes follow the SFD directly, LSB first unless the bit order is MSB, and are framed, dewhitened and CRC-checked by the settings above. Sync errors, deviation and tone inversion do not apply. **Start from** "O-QPSK · 802.15.4 framing" sets up the standard PHR length byte and FCS, so only the SFD needs changing. On generated signals with ±40 kHz offset at 8, 16 and 20 MS/s, every frame was received; live over-the-air reception has not been verified.

**IQ replay.** Custom frames can be replayed from saved IQ like other protocols: **View IQ** on a frame, or a recorded take, decodes the selection with the format the take was received with. A take recorded with no decoder can be decoded with the current custom format through **Use receiver settings**. Replay recomputes the CRC from the bytes with the format's CRC. Custom formats have no PCAP link type: save frames' IQ as SigMF.

## CEN DSRC electronic tolling (5.8 GHz)

Choose **DSRC**. The **Decode channel** starts on **All channels**, which
decodes CH 1–4 (5797.5, 5802.5, 5807.5 and 5812.5 MHz) at once from one
20 MS/s capture tuned to 5805 MHz, between channels 2 and 3. Use it when
driving: neighbouring gantries use different channels. All channels needs
20 MS/s; four decoder threads share one FFT channelizer. On recorded gantry
traffic it used about 0.6–0.7 of one Apple M5 core; expect two to three times
that on an ordinary laptop core. Choosing a single channel tunes 5 MHz above it
and works at 10, 16 or 20 MS/s; 8 MS/s is not available for DSRC. Each frame
shows the channel it was received on. The receiver is receive-only and listens
to both directions (the frames come from other people's vehicles; see
[Legal use](#legal-use)):

- **Downlink**: the roadside unit to the on-board unit (tag), ASK with FM0
  coding at 500 kb/s.
- **Uplink**: the on-board unit's passive backscatter of the roadside unit's
  carrier, on a 1.5 or 2.0 MHz subcarrier with 2-PSK/NRZI at 250 kb/s. The
  subcarrier is shown with each uplink frame. Uplink frames are weak and are
  only present while a roadside unit is transmitting nearby.

Only frames that pass the 16-bit HDLC FCS (ISO/IEC 13239) are listed, and the
inspector checks the FCS again. It shows the link, subcarrier, frame length,
received/calculated FCS and the raw MAC frame. The LID / MAC control / LLC
control / LSDU view is a **tentative** layout inferred from HDLC conventions,
not verified against EN 12795. EN 12834 / ISO 14906 application data (BST, VST,
GET, SET; ASN.1 PER) and DSRC security (authenticators) are not decoded. There
is no Wireshark dissector or standard PCAP link type for DSRC: PCAP export is
refused; use **View IQ** and **Save selection** to keep frames as SigMF.

Near the sensitivity limit an uplink frame often misses its FCS by a single
weak bit decision. The decoder then tries flipping the least reliable decision
(alone, and with each neighbour) and lists the frame only if exactly one of
those variants passes the FCS. Such frames are marked **FCS repair: 1 weak bit
flipped** (or 2) in the inspector and carry `fecErrors` in exports. A repaired
frame is FCS-valid but rests on a small extra chance of a false match; treat it
as slightly less certain than a frame received clean. Downlink frames are never
repaired.

Downlink reception is verified live at Norwegian AutoPASS gantries on
channels 1 and 2. Every frame passed the FCS, which confirms the FCS convention
and bit polarities inferred from the HDLC lineage of EN 12795 (see
[native validation](native-validation.md)). Live uplink reception is not yet
verified: an on-board unit's backscatter is far weaker than the gantry's
carrier, so place the antenna close to the tag. On channels 1 and 4 the outer
uplink sideband lies near the edge of the 20 MHz capture, where the HackRF
filter rolls off; for the best uplink sensitivity on those channels, choose
that single channel instead of All channels. A full-power downlink on a
neighbouring channel can mask a weak uplink reply at the same moment, however
the receiver is tuned.

Uplink frames can carry on-board-unit identifiers, which are personal data:
capture and keep them only where you are entitled to, and do not use Airwolf to
track vehicles.

## UHF RFID (EPC Gen2)

Choose **RFID** and set the reader's carrier frequency (840–960 MHz; 866.300 MHz initially, an EU reader channel) at 8, 10, 16 or 20 MS/s. The receiver tunes a quarter of the sample rate above the carrier and filters ±1.4 MHz around it, which holds the reader's commands and the tag replies on either side of the carrier. Place the antenna near the reader or the tags: a tag answers only while the reader powers it, and its reply is far weaker than the reader.

Rows come in two kinds:

- **Reader commands** (source **Reader**): Select, Query, QueryRep, QueryAdjust, ACK, NAK, Req_RN, Read, Write, Kill, Lock, Access, BlockWrite and BlockErase are decoded field by field; other commands appear by their code (for example `0xE00A`) when their CRC-16 passes. Only complete commands are shown: a Query passes its CRC-5, and commands with a CRC-16 pass it. QueryRep, QueryAdjust, ACK and NAK have no CRC and are recognised by their exact length. The context line gives the reader's measured Tari, RTcal and, before a Query, TRcal.
- **Tag replies** (destination **Reader**): the RN16 after a Query or QueryRep; the PC, optional XPC and EPC after an ACK; the handle after Req_RN; and the data or error code after a Read. They are decoded in FM0 or Miller 2, 4 or 8 at the link frequency the Query set (BLF = DR / TRcal), with or without the pilot tone. Replies with a CRC-16 are shown only when it passes. An RN16 has no CRC, so it is shown only when the reader's next ACK repeats it (**echoed by ACK**) or every chip of it looked clean; its integrity is **not checked**.

The inspector names each field with its bit positions, since Gen2 frames are not whole bytes. An SGTIN-96 EPC is also shown as its GTIN-14 (with check digit), serial and filter value. Use the device filter with an EPC or RN16 in hex. There is no PCAP link type for RFID; save the IQ as SigMF instead.

A reader that hops (US 902–928 MHz readers change channel every few hundred milliseconds) is heard only while it is on the tuned channel. EU readers usually stay on one of the four channels 865.7, 866.3, 866.9 and 867.5 MHz.

Tested with generated inventories only: Tari 6.25, 12.5 and 25 µs, link frequencies of 40–640 kHz, FM0 and Miller 2/4/8, with and without the pilot tone, tags down to 38 dB below the carrier, through the HackRF and Pluto workers (with test sources in place of the radios) and IQ replay. It has not been tested with real readers or tags, or on a real HackRF or Pluto. EPCs identify items and, through what they are attached to, sometimes the people carrying them; see [Legal use](#legal-use).

Not implemented: replies to Write, Kill, Lock and BlockWrite, cryptographic commands and replies (Authenticate and other Gen2v2 security), several readers at once, and following a hopping reader.

## GPS navigation

Choose **GPS**, use a suitable L1 antenna with sky view and start at the fixed
8 MS/s setting. Satellite status shows code/bit/word synchronization; **Satellite
details** also count each channel's subframes that passed (**Frames**) and failed
(**Failed**) parity. A failed subframe is not listed as a packet. A complete
navigation subframe takes six seconds after synchronization. Select a row for
native navigation fields and per-word **Parity correct/incorrect**. **View IQ**
shows acquisition context and the selected subframe; **Save selection** preserves
the original samples for replay. See [GPS setup, limits and validation](gps.md).
This is L1 C/A navigation reception; it does not yet calculate a position.

## Pluto+ USB and Ethernet receivers

Select **Pluto+ · USB / Ethernet** as the input source, discover a USB receiver or enter its Ethernet `ip:` URI, and click **Connect**. RX1/RX2 selection, manual gain or AGC, and the RX filter replace the HackRF controls. Spectrum, Discovery and the IQ editor use the same native receiver. Signed sample precision is preserved in `ci16_le` IQ exports.

This integration is experimental. On a physical Pluto over USB on macOS at 8 MS/s, BLE, 802.15.4 and ESB frames from an nRF52840 test transmitter were received with every frame's bytes and CRC checked: 991 to 1000 of 1000 per run in the installed app, none damaged. Live reception reads the board's receive-overflow flag for every block, so the spectrum footer counts samples lost on the board before USB (**receive overflows**) instead of saying continuity is unverified. Over USB 2.0, 16-bit IQ reached about 8.3 MS/s; higher rates overflow and are counted. Ethernet and other platforms have not been measured. If the Pluto is unplugged during live reception, Airwolf waits for it and resumes by itself; a replugged Pluto usually has a new USB address, and Airwolf finds it again by its serial number. The panel also checks USB every 3 seconds while not receiving. One RX input runs at a time; timed BLE following remains HackRF-only. See the [Pluto+ setup and limitations](pluto.md) for driver setup, supported rates, sample-format details and tests.

## Data tee and MCP server

**Data tee** in the sidebar streams what Airwolf receives to other programs on this computer while it runs: every decoded packet (live from any radio and protocol, and from IQ replay), receiver status, IQ take changes and Discovery reports, and on request spectrum and sweep frames. Programs connect to a socket only your account can open; the panel shows its path. They cannot control the radio, and decrypted payloads and keys are never sent. A program that falls behind loses packets (and is told how many) without slowing the receiver.

The panel also shows the command that registers Airwolf's MCP server with Claude Code. The agent can then list recent packets, wait for new ones, read spectrum peaks and Discovery findings, and export IQ from takes. The setting is remembered across restarts. See [Data tee and MCP server](data-tee.md) for the format and the tools.

## R&S FSW signal analyzer

Select **R&S FSW · LAN** as the input source, enter the analyzer's IP address and click **Connect**. **Reference level** (0 dBFS on the plot) and **Capture length** replace the HackRF controls. The FSW captures in bursts: each capture is continuous, and the spectrum footer shows how much of the air time the captures cover. GPS, BLE channel following and Explore sweeps need continuous reception and stay with the HackRF and Pluto. While receiving, the FSW is in remote mode in a channel of its own; stopping returns it to the channel it was on and to local control. With the FSW selected, **UWB** appears under Protocol: it receives IEEE 802.15.4 HRP UWB at 998.4 MS/s, with captures started by the FSW's IF power trigger (**Trigger level**) and **Capture length** of 0.25 to 5 ms. See [FSW setup, levels and limits](fsw.md).
