// ESLint: the recommended JavaScript and TypeScript rules, React's rules of
// hooks, and the right globals for each part (browser renderer, Electron main
// process in CommonJS, Node scripts and tests). Formatting is Prettier's job.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'release/',
      'native/',
      'test-results/',
      'playwright-report/',
      'coverage/',
      '.local/',
      '.review/',
      'scripts/wireshark/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['electron/**/*.cjs', 'scripts/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/**/*.{mjs,ts}', '*.config.{js,ts}', 'docs/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    rules: {
      // `_name` marks a deliberately unused argument or binding.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
          // `const { file, ...rest } = item` drops a field on purpose.
          ignoreRestSiblings: true,
        },
      ],
      // Untrusted names and labels are stripped of control characters on purpose.
      'no-control-regex': 'off',
      // `const crypto = require('node:crypto')` may shadow the global of the same name.
      'no-redeclare': ['error', { builtinGlobals: false }],
      // A callback created before the assignment may read the binding later.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    },
  },
  {
    // Tests reach test hooks through `window as any` and loosely typed fixtures.
    files: ['tests/**/*.{ts,mjs}'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
);
