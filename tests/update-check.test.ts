// The new-version check: version precedence for preview tags, and how a
// GitHub answer becomes a result the window may act on.
import { describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  compareVersions,
  createUpdateCheck,
  isReleasePage,
  RELEASES,
} = require('../electron/update-check.cjs');

const answer = (status: number, body: unknown) => async () =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe('compareVersions', () => {
  test.each([
    ['0.1.0-preview.4', '0.1.0-preview.3', 1],
    ['0.1.0-preview.10', '0.1.0-preview.9', 1],
    ['0.1.0', '0.1.0-preview.9', 1],
    ['0.2.0-preview.1', '0.1.0', 1],
    ['v0.1.0-preview.3', '0.1.0-preview.3', 0],
    ['0.1.0-preview.3', '0.1.0-preview.3.1', -1],
    ['0.1.0-beta.1', '0.1.0-preview.1', -1],
    ['0.1.0-preview.1', '0.1.0-preview', 1],
    ['1.0.0+build.5', '1.0.0', 0],
  ])('%s against %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign);
    expect(Math.sign(compareVersions(b, a))).toBe(sign === 0 ? 0 : -sign);
  });
  test('rejects anything that is not a version', () => {
    expect(() => compareVersions('nightly', '0.1.0')).toThrow(/Not a version: nightly/);
  });
});

describe('createUpdateCheck', () => {
  test('reports a newer release and its page', async () => {
    const page = `${RELEASES}/tag/v0.1.0-preview.4`;
    const check = createUpdateCheck({
      version: '0.1.0-preview.3',
      fetch: answer(200, { tag_name: 'v0.1.0-preview.4', html_url: page }),
    });
    expect(await check()).toEqual({
      current: '0.1.0-preview.3',
      latest: '0.1.0-preview.4',
      newer: true,
      url: page,
    });
  });
  test('reports the same or an older release as current', async () => {
    for (const tag of ['v0.1.0-preview.3', 'v0.1.0-preview.2']) {
      const check = createUpdateCheck({
        version: '0.1.0-preview.3',
        fetch: answer(200, { tag_name: tag, html_url: `${RELEASES}/tag/${tag}` }),
      });
      expect((await check()).newer).toBe(false);
    }
  });
  test('never offers a page outside the repository releases', async () => {
    const check = createUpdateCheck({
      version: '0.1.0-preview.3',
      fetch: answer(200, { tag_name: 'v0.1.0-preview.4', html_url: 'https://example.com/x' }),
    });
    expect((await check()).url).toBe(RELEASES);
    expect(isReleasePage('https://example.com/x')).toBe(false);
    expect(isReleasePage(`${RELEASES}evil.example`)).toBe(false);
    expect(isReleasePage(`${RELEASES}/tag/v1.0.0`)).toBe(true);
  });
  test('sends only the version in the User-Agent', async () => {
    let seen: RequestInit | undefined;
    const check = createUpdateCheck({
      version: '0.1.0-preview.3',
      fetch: async (_url: string, init: RequestInit) => {
        seen = init;
        return answer(200, { tag_name: 'v0.1.0-preview.3' })();
      },
    });
    await check();
    expect(seen?.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Airwolf/0.1.0-preview.3',
    });
  });
  test('explains failures', async () => {
    const version = '0.1.0-preview.3';
    await expect(createUpdateCheck({ version, fetch: answer(403, {}) })()).rejects.toThrow(
      'GitHub answered 403',
    );
    await expect(
      createUpdateCheck({ version, fetch: answer(200, { tag_name: 'latest' }) })(),
    ).rejects.toThrow('no version tag');
    await expect(
      createUpdateCheck({
        version,
        fetch: async () => {
          throw new TypeError('fetch failed');
        },
      })(),
    ).rejects.toThrow('GitHub could not be reached');
    await expect(
      createUpdateCheck({ version: 'development', fetch: answer(200, {}) })(),
    ).rejects.toThrow('no release version');
  });
});
