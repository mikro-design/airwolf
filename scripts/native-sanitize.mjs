// The native test suite under AddressSanitizer and UndefinedBehaviorSanitizer:
// builds native/build-asan (about 7 minutes with 4 jobs), runs ctest with 3
// jobs (about 17 minutes on an M-series Mac), and fails if any test fails or
// any sanitizer wrote a report. UBSan reports without stopping the process,
// so reports go to files and are checked after the run, passing tests
// included.
//
//   npm run native:sanitize
//   AIRWOLF_JOBS=2 npm run native:sanitize
//   npm run native:sanitize -- -R gps    extra arguments go to ctest
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, 'native', 'build-asan');
const logs = path.join(build, 'sanitizer-logs');
const jobs = Number(process.env.AIRWOLF_JOBS ?? 4);
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, ...options });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

if (
  run('cmake', [
    '-S',
    'native',
    '-B',
    build,
    '-DCMAKE_BUILD_TYPE=RelWithDebInfo',
    '-DAIRWOLF_SANITIZE=ON',
    ...(process.env.AIRWOLF_WITH_IIO === '0' ? [] : ['-DAIRWOLF_WITH_IIO=ON']),
  ])
)
  process.exit(1);
if (run('cmake', ['--build', build, '--config', 'RelWithDebInfo', '--parallel', String(jobs)]))
  process.exit(1);

rmSync(logs, { recursive: true, force: true });
mkdirSync(logs, { recursive: true });
const tests = run(
  'ctest',
  [
    '--test-dir',
    build,
    '-C',
    'RelWithDebInfo',
    '-j',
    String(Math.max(1, jobs - 1)),
    '--timeout',
    '400',
    '--output-on-failure',
    ...process.argv.slice(2),
  ],
  {
    env: {
      ...process.env,
      ASAN_OPTIONS: `log_path=${path.join(logs, 'asan')}`,
      UBSAN_OPTIONS: `log_path=${path.join(logs, 'ubsan')}:print_stacktrace=1`,
    },
  },
);
const reports = readdirSync(logs);
for (const report of reports) {
  console.error(`\n=== ${report}`);
  console.error(readFileSync(path.join(logs, report), 'utf8'));
}
if (reports.length) console.error(`${reports.length} sanitizer report(s); see above.`);
else if (!tests) console.log('Native tests passed under ASan and UBSan with no reports.');
process.exit(tests || (reports.length ? 1 : 0));
