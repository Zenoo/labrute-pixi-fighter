import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'dist2/', 'flashlib/', '.packaging-test/', '.tools/'] },
  {
    files: ['**/*.{js,cjs,mjs,ts,cts,mts}'],
    languageOptions: { globals: globals.node },
    rules: {
      ...js.configs.recommended.rules,
      'object-curly-newline': ['error', { ImportDeclaration: 'never' }],
      'init-declarations': ['error', 'always'],
      'prefer-destructuring': ['error', {
        VariableDeclarator: { array: true, object: true },
        AssignmentExpression: { array: true, object: false },
      }, { enforceForRenamedProperties: true }],
      'no-undefined': 'off',
      'no-empty-function': ['error', { allow: ['arrowFunctions'] }],
      'prefer-named-capture-group': 'error',
      'no-use-before-define': 'error',
    },
  },
  {
    files: ['**/*.{ts,cts,mts}'],
    languageOptions: { parser: tsParser, globals: globals.browser },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'error',
    },
  },
];
