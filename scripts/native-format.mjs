// clang-format over Airwolf's own native sources: the C and C++ files Git
// tracks under native/, laid out by native/.clang-format. Fetched upstream
// sources (native/*-deps, the prepared srsRAN and gr-lora_sdr trees) are not
// tracked, so they are left alone.
//
//   npm run native:format          rewrite the files
//   npm run native:format:check    list unformatted files and fail
//   CLANG_FORMAT=/path/to/clang-format npm run native:format
//
// Needs clang-format 23: other major versions lay out some constructs
// differently. macOS: `brew install llvm`; anywhere: `pip install clang-format==23.1.5`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const major = 23;
const check = process.argv.includes('--check');

const format =
  process.env.CLANG_FORMAT ??
  ['/opt/homebrew/opt/llvm/bin/clang-format', '/usr/local/opt/llvm/bin/clang-format'].find(
    existsSync,
  ) ??
  'clang-format';
const version = spawnSync(format, ['--version'], { encoding: 'utf8' });
const found = /version (\d+)\./.exec(version.stdout ?? '');
if (version.status !== 0 || !found) {
  console.error(
    `clang-format not found (${format}). On macOS: brew install llvm; or pip install clang-format==23.1.5.`,
  );
  process.exit(1);
}
if (Number(found[1]) !== major) {
  console.error(`${format} is version ${found[1]}; native/.clang-format needs ${major}.`);
  process.exit(1);
}

const listed = spawnSync('git', ['ls-files', '-z', '--', 'native'], {
  cwd: root,
  encoding: 'utf8',
});
if (listed.status !== 0) {
  console.error('git ls-files failed: the native sources are listed from Git.');
  process.exit(1);
}
const files = listed.stdout.split('\0').filter((file) => /\.(c|cc|cpp|h|hh|hpp)$/.test(file));

const clangFormat = (args) =>
  spawnSync(format, [...args, ...files], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
const unformatted = () => {
  const run = clangFormat(['--dry-run', '--Werror', '--ferror-limit=1']);
  if (run.status !== 0 && !/: error:/.test(run.stderr)) {
    console.error(run.stderr);
    process.exit(1);
  }
  return [
    ...new Set([...run.stderr.matchAll(/^(.+?):\d+:\d+: error:/gm)].map((match) => match[1])),
  ];
};

if (!check) {
  // One pass does not always settle a file: aligning trailing comments or
  // splitting macro sequences can change what the next pass decides.
  for (let pass = 0; pass < 3; pass++) {
    const run = clangFormat(['-i']);
    if (run.status !== 0) {
      console.error(run.stderr);
      process.exit(1);
    }
    if (!unformatted().length) break;
  }
}
const remaining = unformatted();
if (remaining.length) {
  for (const file of remaining) console.error(file);
  console.error(
    check
      ? `\n${remaining.length} of ${files.length} native files need formatting: npm run native:format`
      : `\n${remaining.length} native files did not settle after 3 passes.`,
  );
  process.exit(1);
}
console.log(
  `clang-format ${found[1]}: ${files.length} native files ${check ? 'formatted' : 'written'}.`,
);
