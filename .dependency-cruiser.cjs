module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'server-does-not-import-browser-ui',
      severity: 'error',
      from: { path: '^(src|bin)/' },
      to: { path: '^public/' },
    },
    {
      name: 'browser-ui-does-not-import-server',
      severity: 'error',
      from: { path: '^public/' },
      to: { path: '^(src|bin)/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: '(^|/)node_modules/|(^|/)data/|(^|/)coverage/',
  },
};
