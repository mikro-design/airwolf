// SPDX-License-Identifier: BSD-3-Clause
// The main process's part of "Report a problem" (src/lib/diagnostics.ts):
// versions, the operating system and which bundled native programs exist.
// No host name, user name, paths or device serial numbers.
'use strict';
const os = require('node:os');
const { existsSync } = require('node:fs');
const { nativeBinary } = require('./native-binary.cjs');

const WORKERS = [
  'airwolf-radio',
  'airwolf-decode',
  'airwolf-gps-radio',
  'airwolf-lte-radio',
  'airwolf-lora-radio',
  'airwolf-iq',
  'airwolf-iio',
  'airwolf-fsw',
];

/** @param {{ version: string, packaged: boolean }} app */
function collectDiagnostics({ version, packaged }) {
  return {
    version,
    packaged,
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    cpu: os.cpus()[0]?.model?.trim() ?? 'unknown CPU',
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    workers: Object.fromEntries(WORKERS.map((name) => [name, existsSync(nativeBinary(name))])),
  };
}

const ISSUE_FORM = 'https://github.com/mikro-design/airwolf/issues/new';

/** The bug-report form with the build and the report filled in, for the person to review. */
function issueUrl(build, report) {
  const url = new URL(ISSUE_FORM);
  url.searchParams.set('template', 'bug_report.yml');
  url.searchParams.set('build', String(build).slice(0, 200));
  // GitHub refuses very long URLs; the person can paste the full copy instead.
  url.searchParams.set('logs', String(report).slice(0, 6000));
  return url.toString();
}

module.exports = { collectDiagnostics, issueUrl, ISSUE_FORM, WORKERS };
