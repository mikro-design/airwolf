// clang-tidy over the native product sources, with the checks in
// native/.clang-tidy. Uses native/build's compile database (it reconfigures
// native/build to write one), runs AIRWOLF_JOBS files at a time (default 3;
// the LTE sources take a few minutes each), and fails on any warning.
//
//   npm run native:tidy
//   CLANG_TIDY=/path/to/clang-tidy npm run native:tidy
//   npm run native:tidy -- native/src/iq_main.cpp     only these files
//
// macOS: `brew install llvm` provides clang-tidy; Apple's toolchain has none.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, 'native', 'build');
const jobs = Math.max(1, Number(process.env.AIRWOLF_JOBS ?? 3));

const tidy =
  process.env.CLANG_TIDY ??
  ['/opt/homebrew/opt/llvm/bin/clang-tidy', '/usr/local/opt/llvm/bin/clang-tidy'].find(
    existsSync,
  ) ??
  'clang-tidy';
if (spawnSync(tidy, ['--version'], { stdio: 'ignore' }).status !== 0) {
  console.error(`clang-tidy not found (${tidy}). On macOS: brew install llvm.`);
  process.exit(1);
}

const configure = spawnSync(
  'cmake',
  ['-S', 'native', '-B', build, '-DCMAKE_EXPORT_COMPILE_COMMANDS=ON'],
  { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] },
);
if (configure.status !== 0) process.exit(1);

const own = /[\\/]native[\\/](src|gps|lte|lora|iio|fsw)[\\/][^\\/]+\.(c|cc|cpp)$/;
const database = JSON.parse(readFileSync(path.join(build, 'compile_commands.json'), 'utf8'));
const requested = process.argv.slice(2).map((file) => path.resolve(root, file));
const files = [...new Set(database.map((entry) => path.resolve(entry.directory, entry.file)))]
  .filter((file) => own.test(file))
  .filter((file) => !requested.length || requested.includes(file));
if (!files.length) {
  console.error('No matching native sources in the compile database.');
  process.exit(1);
}

const extra = [];
if (process.platform === 'darwin') {
  const sdk = spawnSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).stdout.trim();
  if (sdk) extra.push(`--extra-arg=-isysroot${sdk}`);
}
extra.push('--extra-arg=-Wno-unknown-warning-option');

const check = (file) =>
  new Promise((resolve) => {
    const child = spawn(tidy, ['-p', build, '--quiet', ...extra, file], { cwd: root });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (status) => resolve({ file, status, output }));
  });

const started = Date.now();
const results = [];
const queue = [...files];
await Promise.all(
  Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const result = await check(file);
      results.push(result);
      console.log(
        `${String(results.length).padStart(3)}/${files.length} ${path.relative(root, file)}`,
      );
    }
  }),
);

// A header's warning is reported once per source that includes it.
const warnings = new Map();
const failures = [];
for (const { file, status, output } of results) {
  const lines = output.split('\n');
  for (let at = 0; at < lines.length; at++) {
    const match = /^(.+?):(\d+):(\d+): (warning|error): .+\[([\w.,-]+)\]$/.exec(lines[at]);
    if (!match || match[1].includes('-deps')) continue;
    const key = `${path.relative(root, match[1])}:${match[2]}:${match[3]} ${match[5]}`;
    if (warnings.has(key)) continue;
    const context = [lines[at]];
    while (at + 1 < lines.length && !/^\S.*: (warning|error|note): /.test(lines[at + 1]))
      context.push(lines[++at]);
    warnings.set(key, context.join('\n'));
  }
  if (status !== 0 && !/warning|error/.test(output)) failures.push(`${file}\n${output}`);
}
for (const text of warnings.values()) console.log(`\n${text}`);
for (const text of failures) console.error(`\nclang-tidy failed on ${text}`);
const seconds = Math.round((Date.now() - started) / 1000);
if (warnings.size || failures.length) {
  console.error(
    `\n${warnings.size} warning(s), ${failures.length} failure(s) in ${files.length} files (${seconds} s).`,
  );
  process.exit(1);
}
console.log(`\nclang-tidy: ${files.length} files, no warnings (${seconds} s).`);
