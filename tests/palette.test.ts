import { expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// The stylesheets take every colour from the palette in src/styles/1-base.css.
const root = path.resolve(import.meta.dirname, '..');
const sheets = ['src/styles', 'src/components'].flatMap((dir) =>
  readdirSync(path.join(root, dir))
    .filter((name) => name.endsWith('.css'))
    .map((name) => path.join(dir, name)),
);
const css = new Map(sheets.map((file) => [file, readFileSync(path.join(root, file), 'utf8')]));
const definition = /^\s*--([\w-]+):\s*(.+?);/gm;
const defined = new Map<string, string>();
for (const text of css.values())
  for (const [, name, value] of text.matchAll(definition)) defined.set(name, value);

test('colours come from the palette, apart from black shadows', () => {
  const stray: string[] = [];
  for (const [file, text] of css)
    text.split('\n').forEach((line, index) => {
      if (/^\s*--[\w-]+:\s*#[0-9a-f]{6};/.test(line)) return;
      for (const [literal] of line.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi))
        if (!/^(#0{3,6}[0-9a-f]{0,2}|rgba?\(0[, ]+0[, ]+0\b.*)$/i.test(literal))
          stray.push(`${file}:${index + 1} ${literal}`);
    });
  expect(stray, 'use a palette variable from src/styles/1-base.css').toEqual([]);
});

test('every variable used is defined and every palette colour is used', () => {
  const all = [...css.values()].join('\n');
  const used = new Set([...all.matchAll(/var\(--([\w-]+)/g)].map((match) => match[1]));
  expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  const palette = [...defined].filter(([, value]) => value.startsWith('#')).map(([name]) => name);
  expect(palette.filter((name) => !used.has(name))).toEqual([]);
});
