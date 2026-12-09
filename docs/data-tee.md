# Data tee and MCP server

The data tee streams what Airwolf receives to other programs on the same computer while the app runs: scripts, logging tools, and AI agents through the bundled MCP server. By default it is read-only: clients cannot tune, start or stop the radio. Radio control is a separate switch, off by default (see [Radio control](#radio-control)).

Turn it on with **Data tee** in the sidebar. It stays on across restarts until turned off; turning it off disconnects every client and removes the socket.

## What is sent

| Kind       | When                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `packet`   | Every decoded packet: live from any radio (HackRF, Pluto+, R&S FSW) and any protocol, and packets decoded when replaying an IQ selection |
| `status`   | Receiver state changes (`streaming`, `idle`, `error`, with the message the app shows)                                                    |
| `finding`  | The Discovery report as it develops (at most every 2 s, and on each phase change), the same object **Save JSON** writes                  |
| `iq`       | IQ take list changes (a take started, saved, opened or removed)                                                                          |
| `spectrum` | Live spectrum frames, opt-in, at most `spectrumHz` per second (default 1), newest only                                                   |
| `sweep`    | Explore and Discovery sweep frames, opt-in, as for `spectrum`                                                                            |

A packet event carries the same fields the app receives from its native receiver: protocol, bytes, channel, frequency, sample positions and the protocol's PHY metadata (BLE PHY, Wi-Fi rate, LTE cell, UWB code and RMARKER, …). `integrity` is the receiver's own checksum verdict when it gives one; otherwise the tee checks the FCS or CRC as Discovery does (802.15.4, Zigbee, UWB, Wi-Fi, BLE advertising and followed connections) and says `unchecked` where the frame alone cannot be checked. `source` is `live` or `replay` (with the take id).

Not sent: decrypted payloads, Zigbee or LoRaWAN keys, the display's field dissection, demo-mode frames and raw IQ. IQ is available as a file through an `iq_export` request.

## Socket

- macOS: `~/Library/Application Support/Airwolf/tee/airwolf.sock`
- Linux: `~/.config/Airwolf/tee/airwolf.sock`
- Windows: the named pipe `\\.\pipe\airwolf-tee-<user name>`

The folder is readable only by your user account (0700) and the socket by you alone (0600). The exact path is shown in the Data tee panel. Up to eight clients can connect at once. If another Airwolf instance is already serving the tee, turning it on reports that instead of taking the socket over; a socket left behind by a crash is replaced.

### Protocol

One JSON object per line in each direction. Every server line has `v` (1), `seq` (rising across all events), `time` (Unix seconds) and `kind`. On connect the server sends `hello` with the app version, the kinds, the requests it answers and the last receiver status.

```json
{"v":1,"seq":1,"time":1764500000.1,"kind":"hello","data":{"app":"Airwolf","version":"0.1.0-preview.4","kinds":["status","packet","spectrum","sweep","finding","iq"],"subscribed":["status","packet","finding","iq"],"requests":["iq_takes","iq_export"],"status":null}}
{"v":1,"seq":7,"time":1764500001.4,"kind":"packet","source":"live","data":{"protocol":"zigbee","bytes":[65,136,...],"channel":15,"frequencyHz":2425000000,"integrity":"valid",...}}
```

A client may change what it receives at any time:

```json
{ "subscribe": ["packet", "status", "spectrum"], "protocols": ["ble", "zigbee"], "spectrumHz": 2 }
```

`protocols: null` means all. Requests carry an `id` the response echoes:

```json
{"id":1,"request":"iq_takes"}
{"id":2,"request":"iq_export","take":"<take id>","first":0,"end":1000000}
```

`iq_export` writes samples `[first, end)` of the take as a SigMF pair in Airwolf's `tee-exports` folder (in the app data folder) and answers with its path, sample count and SHA-512. Errors come back as `{"kind":"response","id":…,"error":"…"}`; a malformed line gets a response with `id: null`.

A client that does not read fast enough never slows the receiver: once about 1 MiB is queued for it, packets are dropped and a `{"kind":"dropped","packets":N}` event reports how many as soon as it catches up; spectrum and sweep frames are replaced by newer ones. A client 8 MiB behind is disconnected.

Example, from a terminal on macOS:

```sh
nc -U ~/Library/Application\ Support/Airwolf/tee/airwolf.sock
```

## MCP server

`electron/mcp.cjs` is an MCP server (stdio) that connects to the tee and keeps the latest 5,000 packets. It runs on the app's own runtime, so nothing else needs installing. The Data tee panel shows the exact command to register it with Claude Code; for an installed app on macOS it is:

```sh
claude mcp add airwolf -e ELECTRON_RUN_AS_NODE=1 -- /Applications/Airwolf.app/Contents/MacOS/Airwolf /Applications/Airwolf.app/Contents/Resources/app.asar/electron/mcp.cjs
```

From a source checkout, `node electron/mcp.cjs` works too. `--socket PATH` or `AIRWOLF_TEE_SOCKET` points it at another socket. The server starts even when Airwolf is not running and connects (or reconnects) when the tee comes up.

| Tool                                                                                                            | What it returns                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `help`                                                                                                          | Start here: what Airwolf is doing now and what to do next (including what to ask the person to do in the app); `topic` explains each area |
| `status`                                                                                                        | Connection, app version, receiver state, packets buffered, packets the tee dropped                                                        |
| `recent_packets`                                                                                                | Buffered packets, newest last, filtered by `protocol`, `address` (hex bytes in either byte order), `valid_only`, `source`, `since_seq`    |
| `wait_for_packets`                                                                                              | Packets matching a filter that arrive after the call, up to `count`, or when `timeout_s` (≤ 120) passes                                   |
| `spectrum_peaks`                                                                                                | The strongest signals at least 6 dB above the median in the latest live spectrum (dBFS) or sweep frame (peak hold), with the floor        |
| `findings`                                                                                                      | The latest Discovery report                                                                                                               |
| `devices`                                                                                                       | One entry per transmitter in the latest Discovery report, filtered by `protocol`, `query` text, `seen_within_s` and `limit`               |
| `device`                                                                                                        | One device by `key`, with every detail and whether it was decoded, looked up or inferred                                                  |
| `scan_report`                                                                                                   | The latest Discovery scan as nmap-style text: how it ran, what it did not cover, each device                                              |
| `iq_takes`                                                                                                      | IQ takes Airwolf holds                                                                                                                    |
| `export_iq`                                                                                                     | Exports a sample range of a take to SigMF and returns its path                                                                            |
| `receiver_settings`                                                                                             | Protocol, frequency, sample rate, gains, running, recording, mask, and whether radio control is allowed                                   |
| `set_receiver`, `start_receiver`, `stop_receiver`, `record_iq`, `set_mask`, `start_discovery`, `stop_discovery` | Radio control, only when the person allowed it (below)                                                                                    |

Agents get the essentials when they connect: the server's MCP `instructions` explain what Airwolf is, that access is read-only unless the person allowed radio control, which tool to use for what, and how to read `integrity` and dBFS. The `help` tool goes further. Without arguments it diagnoses the current state: not connected, so ask the person to turn on Data tee; receiver idle, so ask them to press Start receiver; streaming, with how many packets of which protocols, and so on. Its topics are `setup`, `packets` (every field and filter), `spectrum`, `discovery`, `iq` (takes, mask triggers, export ranges), `control` and `troubleshooting`. The same guide is the resource `airwolf://help` (in `electron/mcp-help.cjs`). Tool errors say what to do next, too.

Address matching is a byte search over the frame, not a dissection: `0x1234` matches a frame containing `12 34` or `34 12` anywhere.

## Radio control

**Allow agents to control the radio**, in the Data tee panel, is off by default and remembered across restarts. With it on, a tee client (the MCP tools above, or a `{"id":…,"request":"control","action":…,"args":{…}}` line) can:

- `set_receiver`: `radio` (`hackrf` or `pluto`, as the Input source; switching stops reception), protocol (a profile id such as `ble`, `zigbee`, `wifi`, `lora`, `esb`), `frequency_mhz`, `sample_rate_msps` (8, 10, 16, 20), on a HackRF `lna_db`, `vga_db`, `amp`; for ESB `esb_rate` (`250k`, `1m`, `2m`), `esb_address` (3–5 bytes of hex, or `""` for any address) and `esb_crc` (1 or 2; 1 needs an address); for BLE connection data on a data channel `ble_access_address` and `ble_crc_init` together (both `""` return to advertising and connection discovery);
- `start_receiver` / `stop_receiver`;
- `record_iq` up to 60 s;
- `set_mask`: a flat mask trigger at `level_dbfs` over a band (default: the sampled band), or `off`;
- `start_discovery` / `stop_discovery`: a Discovery scan with the bands and options set in the Discovery view, optionally with a `profile` (`quick`, `normal`, `thorough` or `watch`). Live reception stops for the scan, and other control requests are refused until it ends.

`state` (the `receiver_settings` tool) works with the switch off. It also reports the ESB settings or BLE connection in effect, and a receiver whose radio was unplugged (`waitingForDevice`; reception resumes when the same radio is plugged back in). With it off, every other action is refused with a message telling the agent to ask the person.

Requests go to the Airwolf window, which applies them through the same code as the person's clicks and the same checks (no change during an IQ take or a Discovery/Forensics scan, frequency and gain limits, a radio must be selected). The window shows every change, the notice bar says an agent made it, and the person's own changes always take effect. Airwolf only receives; nothing here transmits. Anyone who can use your account on the computer can reach the socket, so allow control only while you want it.

## Testing

`tests/tee.test.ts` drives the socket server and the MCP server over real sockets: subscriptions and protocol filters, rate-limited spectrum, requests, malformed input, a client that stops reading (drops counted, publishing not slowed), stale and live sockets, the MCP tools, and the MCP script over stdio. `tests/desktop/tee.mjs` turns the tee on in the running app, receives Zigbee from the production native receiver on a simulated HackRF, reads the packets from the socket and through the MCP server started with the app's runtime, and checks the setting across restarts. `tests/agent-control.test.ts` checks the control gate and every argument limit; `tests/ui/tee.spec.ts` drives the window through control requests; `tests/desktop/mcp-control.mjs` runs the app with a simulated HackRF and, through the MCP server only, is refused while control is off, then sets Zigbee, starts the receiver, receives valid packets, stops, records an IQ take, and checks that the switch is remembered.
