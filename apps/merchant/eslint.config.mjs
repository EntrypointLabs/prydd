import { config } from '@prydd/eslint-config/react-internal';

export default [
  ...config,
  {
    rules: {
      // Vite loads client and local-pilot configuration outside Turbo tasks.
      'turbo/no-undeclared-env-vars': 'off',
    },
  },
  {
    // The local pilot receiver runs under Node, not in the browser.
    files: ['pilot-webhook.mjs'],
    languageOptions: { globals: { Buffer: 'readonly', process: 'readonly' } },
  },
];
