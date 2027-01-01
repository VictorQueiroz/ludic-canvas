// ESLint checks the documentation site: React's rules, accessible markup and ordinary mistakes.
// Types are the business of `npm run typecheck`, and the repository's type-aware rules of oxlint.
import babelParser from '@babel/eslint-parser';
import js from '@eslint/js';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';

export default defineConfig([
  { ignores: ['docs/public/**', 'docs/**/generated/**'] },
  {
    files: ['docs/**/*.{ts,tsx}', 'tests/docs.test.tsx'],
    extends: [js.configs.recommended, jsxA11y.flatConfigs.strict, reactHooks.configs.flat['recommended-latest']],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: ['typescript', 'jsx'] },
        },
      },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // TypeScript resolves names, including types, which this parser does not.
      'no-undef': 'off',
      'no-unused-vars': 'off',
      'no-redeclare': 'off',
      // Code that overflows its box must be reachable to scroll it with the keyboard.
      'jsx-a11y/no-noninteractive-tabindex': ['error', { tags: ['pre'], roles: ['tabpanel', 'region'] }],
      'jsx-a11y/no-interactive-element-to-noninteractive-role': ['error', { canvas: ['img'] }],
      // The download has no address until there is a report; HTML defines such a link as a placeholder.
      'jsx-a11y/anchor-is-valid': ['error', { aspects: ['invalidHref', 'preferButton'] }],
      eqeqeq: 'error',
      'no-var': 'error',
      // Callbacks made before the assignment read the variable too.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      'object-shorthand': 'error',
    },
  },
]);
