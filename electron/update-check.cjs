// SPDX-License-Identifier: BSD-3-Clause
// Asks GitHub for the latest published release and compares it with this
// build. Nothing is downloaded or installed: the person is offered the
// release page. The request carries no identifiers beyond the version in the
// User-Agent that GitHub's API requires.
'use strict';

const REPOSITORY = 'mikro-design/airwolf';
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const RELEASES = `https://github.com/${REPOSITORY}/releases`;

/** @param {string} version */
function parseVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(version).trim(),
  );
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Semantic-version precedence: negative when a comes first, positive when b
 * does. A prerelease (0.1.0-preview.3) precedes its release (0.1.0).
 * @param {string} a
 * @param {string} b
 */
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; ++i) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); ++i) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

/** Only this repository's release pages may be opened from a check result. */
function isReleasePage(url) {
  return typeof url === 'string' && (url === RELEASES || url.startsWith(`${RELEASES}/`));
}

/**
 * @param {{ fetch: typeof fetch, version: string, url?: string, timeoutMs?: number }} options
 * @returns {() => Promise<{ current: string, latest: string, newer: boolean, url: string }>}
 */
function createUpdateCheck({ fetch, version, url = LATEST, timeoutMs = 8000 }) {
  return async () => {
    if (!parseVersion(version)) throw new Error(`This build has no release version (${version})`);
    let response;
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Airwolf/${version}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error('GitHub could not be reached', { cause: error });
    }
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const release = await response.json();
    const tag = release && typeof release.tag_name === 'string' ? release.tag_name : '';
    if (!parseVersion(tag)) throw new Error('The latest release has no version tag');
    const latest = tag.replace(/^v/, '');
    return {
      current: version,
      latest,
      newer: compareVersions(latest, version) > 0,
      url: isReleasePage(release.html_url) ? release.html_url : RELEASES,
    };
  };
}

module.exports = { compareVersions, createUpdateCheck, isReleasePage, parseVersion, RELEASES };
