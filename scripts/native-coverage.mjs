// Native line coverage of our own C++ (not the pinned third-party receivers
// under native/*-deps): builds an instrumented tree in native/build-coverage,
// runs ctest, and reports with llvm-cov. Needs Clang and the native
// dependencies `npm run native:build` uses. Writes coverage/native/.
//
//   npm run native:coverage                  build with 4 jobs, test with 3
//   AIRWOLF_JOBS=2 npm run native:coverage
//   npm run native:coverage -- --report-only reuse the last run's profile
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, 'native', 'build-coverage');
const output = path.join(root, 'coverage', 'native');
const profiles = path.join(build, 'profiles');
const jobs = Number(process.env.AIRWOLF_JOBS ?? 4);
const tool = (name) =>
  process.platform === 'darwin'
    ? execFileSync('xcrun', ['--find', name], { encoding: 'utf8' }).trim()
    : name;
const reportOnly = process.argv.includes('--report-only');
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, ...options });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

const configure = [
  '-S',
  'native',
  '-B',
  build,
  '-DCMAKE_BUILD_TYPE=Release',
  '-DAIRWOLF_COVERAGE=ON',
  ...(process.env.AIRWOLF_WITH_IIO === '0' ? [] : ['-DAIRWOLF_WITH_IIO=ON']),
];
const merged = path.join(build, 'merged.profdata');
let tests = 0;
if (!reportOnly) {
  if (run('cmake', configure)) process.exit(1);
  if (run('cmake', ['--build', build, '--config', 'Release', '--parallel', String(jobs)]))
    process.exit(1);

  rmSync(profiles, { recursive: true, force: true });
  mkdirSync(profiles, { recursive: true });
  // %p: one file per process, so concurrent tests and the workers they start
  // never write the same profile.
  tests = run(
    'ctest',
    ['--test-dir', build, '-C', 'Release', '-j', String(Math.max(1, jobs - 1))],
    {
      env: { ...process.env, LLVM_PROFILE_FILE: path.join(profiles, '%p.profraw') },
    },
  );

  const raw = readdirSync(profiles)
    .filter((name) => name.endsWith('.profraw'))
    .map((name) => path.join(profiles, name));
  if (!raw.length) throw new Error('No coverage profiles were written');
  execFileSync(tool('llvm-profdata'), ['merge', '-sparse', ...raw, '-o', merged]);
  rmSync(profiles, { recursive: true, force: true }); // Several hundred MB once merged.
} else if (!existsSync(merged)) {
  throw new Error(`No ${path.relative(root, merged)}: run without --report-only first`);
}

// Every instrumented executable the tests could have run.
const executables = [];
(function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'CMakeFiles' && entry.name !== 'profiles') walk(file);
    } else if (
      entry.isFile() &&
      statSync(file).mode & 0o111 &&
      !/\.(sh|py|cmake|txt|json)$/.test(entry.name)
    )
      executables.push(file);
  }
})(build);
// Our sources only: third-party receivers (pinned under *-deps/, and the
// patched copies CMake generates in the build tree), system headers and tests
// excluded.
const ignore = '(-deps/|/build-coverage/|/tests/|^/usr/|/opt/homebrew/|/Applications/|/Library/)';
// main.cpp and the decoder headers are compiled into several executables with
// different AIRWOLF_* definitions, so one function can differ between them.
// A single multi-object llvm-cov report keeps only one copy of each and its
// total then depends on argument order (77-89% in testing). Instead each
// executable is read on its own and the lines combined: a line counts as
// covered if any build variant executed it.
const lines = new Map(); // file -> Map(line -> hits)
for (const file of executables) {
  let lcov;
  try {
    lcov = execFileSync(
      tool('llvm-cov'),
      [
        'export',
        file,
        `-instr-profile=${merged}`,
        `-ignore-filename-regex=${ignore}`,
        '-format=lcov',
      ],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch {
    continue; // Not instrumented (a script or a prebuilt tool).
  }
  let source;
  for (const record of lcov.split('\n')) {
    if (record.startsWith('SF:')) {
      source = record.slice(3);
      if (!lines.has(source)) lines.set(source, new Map());
    } else if (record.startsWith('DA:')) {
      const [line, hits] = record.slice(3).split(',').map(Number);
      const seen = lines.get(source);
      seen.set(line, Math.max(seen.get(line) ?? 0, hits));
    }
  }
}
if (!lines.size) throw new Error('No instrumented executables were found');

mkdirSync(output, { recursive: true });
const sources = [...lines.keys()].sort();
const native = path.join(root, 'native') + path.sep;
let info = '';
const rows = [];
let allCovered = 0,
  allTotal = 0;
for (const source of sources) {
  const entries = [...lines.get(source)].sort((a, b) => a[0] - b[0]);
  const covered = entries.filter(([, hits]) => hits > 0).length;
  info += `SF:${source}\n${entries.map(([line, hits]) => `DA:${line},${hits}`).join('\n')}\n`;
  info += `LH:${covered}\nLF:${entries.length}\nend_of_record\n`;
  rows.push([source.replace(native, ''), covered, entries.length]);
  allCovered += covered;
  allTotal += entries.length;
}
const percent = (covered, total) => ((100 * covered) / Math.max(total, 1)).toFixed(1).padStart(5);
const table = [
  'Lines covered by `ctest` in any build variant (our native sources only)',
  '',
  ...rows.map(
    ([name, covered, total]) =>
      `${percent(covered, total)}%  ${String(covered).padStart(5)}/${String(total).padEnd(5)}  ${name}`,
  ),
  '',
  `${percent(allCovered, allTotal)}%  ${allCovered}/${allTotal}  TOTAL`,
].join('\n');
writeFileSync(path.join(output, 'lcov.info'), info);
writeFileSync(path.join(output, 'summary.txt'), table + '\n');
console.log(table);
console.log(
  `\nWritten: ${path.relative(root, output)}/summary.txt and lcov.info (genhtml can render it)`,
);
if (tests) {
  console.error(`ctest failed (exit ${tests}); coverage covers the tests that ran.`);
  process.exit(tests);
}
