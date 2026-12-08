# Security policy

Airwolf parses radio traffic and capture files from sources nobody controls, so a malformed frame or file that crashes a worker, reads out of bounds or runs code is a security problem.

## Supported versions

Only the latest release receives fixes. Airwolf is a preview (0.1.0-preview.N): there are no maintained older branches.

## Reporting a vulnerability

Please report privately through GitHub: on the repository's **Security** tab choose **Report a vulnerability**. Do not open a public issue for a suspected vulnerability.

Useful to include:

- Airwolf build (shown at the top of the Help dialog, the **?** button) and operating system.
- What triggers it: a capture file, an IQ recording, a live protocol and frequency, or steps in the app.
- The smallest input that reproduces it, if you can share one. Captures can hold other people's traffic: trim them, or describe them instead of attaching them.

You should get an acknowledgement within a week. Fixes are released as a new preview and credited in `CHANGELOG.md` unless you prefer not to be named.

## Scope

In scope: the desktop app, its native workers (`airwolf-radio`, `airwolf-decode` and the GPS, LTE, LoRa and other receivers), file import and export, the data tee socket and the bundled MCP server.

Out of scope: vulnerabilities in upstream projects that Airwolf bundles (Wireshark, srsRAN, gr-lora_sdr, libhackrf, libiio, Electron) unless Airwolf's use of them makes them reachable in a way upstream does not. Report those upstream as well. Receiving signals is passive; questions about whether receiving a particular service is lawful where you are are not security reports.

## Hardening already in place

- Native parsers run in separate worker processes, not in the Electron main or renderer process.
- The renderer has context isolation, no Node integration and a content security policy.
- The data tee listens on a private local socket only, and MCP radio control is off by default.
- `npm run native:sanitize` runs the native tests under AddressSanitizer and UndefinedBehaviorSanitizer, and fuzz harnesses cover the capture-file and frame parsers. See `docs/development.md`.
- Release builds are unsigned previews. Check the published SHA-256 checksums before installing.
