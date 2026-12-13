import js from '@eslint/js';
import promise from 'eslint-plugin-promise';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import globals from 'globals';
import { HARD_LIMITS } from './scripts/quality-limits.mjs';

export default [
  {
    ignores: ['node_modules/**', 'data/**', 'coverage/**', 'public/styles.css'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js', 'bin/**/*.js', 'scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    plugins: {
      promise,
      sonarjs,
      unicorn,
    },
    linterOptions: { noInlineConfig: true },
    rules: {
      'no-console': 'off',
      'no-var': 'error',
      'prefer-const': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'promise/catch-or-return': 'error',
      'sonarjs/cognitive-complexity': ['error', HARD_LIMITS.cognitiveComplexity],
      'sonarjs/no-duplicate-string': ['warn', { threshold: 6 }],
      'sonarjs/no-identical-functions': 'error',
      'unicorn/prefer-node-protocol': 'error',
      complexity: ['error', HARD_LIMITS.cyclomaticComplexity],
      'max-lines': ['error', { max: HARD_LIMITS.fileLines, skipBlankLines: false, skipComments: false }],
      'max-lines-per-function': [
        'error',
        { max: HARD_LIMITS.functionLines, skipBlankLines: false, skipComments: false, IIFEs: true },
      ],
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.browser,
    },
    plugins: {
      promise,
      sonarjs,
    },
    linterOptions: { noInlineConfig: true },
    rules: {
      'no-var': 'error',
      'prefer-const': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'promise/catch-or-return': 'error',
      'sonarjs/cognitive-complexity': ['error', HARD_LIMITS.cognitiveComplexity],
      'sonarjs/no-identical-functions': 'error',
      complexity: ['error', HARD_LIMITS.cyclomaticComplexity],
      'max-lines': ['error', { max: HARD_LIMITS.fileLines, skipBlankLines: false, skipComments: false }],
      'max-lines-per-function': [
        'error',
        { max: HARD_LIMITS.functionLines, skipBlankLines: false, skipComments: false, IIFEs: true },
      ],
    },
  },
  {
    files: ['test/**/*.test.js', 'scripts/**/*.test.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    plugins: { unicorn },
    rules: {
      'no-var': 'error',
      'prefer-const': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'unicorn/prefer-node-protocol': 'error',
      'sonarjs/cognitive-complexity': 'off',
      'sonarjs/no-duplicate-string': 'off',
      'max-lines': 'off',
      'max-lines-per-function': 'off',
    },
  },
];
