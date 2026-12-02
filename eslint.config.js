// Aiyo, why must I write ESLint config one... I only know how to eat kopi and complain leh. Cannot tahan already, but okay lor.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  // Walao, ignore these lah, swee.db is binary one, how to lint sia
  // Aiyo, ESLint don't read .gitignore one leh! Must ignore .claude/ (agent worktrees) and demo/ by hand, otherwise lint everybody's code, siao liao
  { ignores: ['node_modules/', 'swee.db*', '.claude/', 'demo/'] },
  js.configs.recommended,
  // Config file itself also must lint meh? Aiyo, node commonjs can already lor
  { files: ['*.js', 'routes/**/*.js', 'test/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node } },
  // Browser code, cannot use node globals hor, don't play play
  { files: ['public/**/*.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser } },
  // Underscore args ignored, so no need keep complaining. I the one complaining already enough sia
  { rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } },
];
