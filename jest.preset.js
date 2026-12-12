const nxPreset = require('@nx/jest/preset').default;

module.exports = {
  ...nxPreset,
  collectCoverageFrom: [
    '<rootDir>/src/**/*.ts',
    '!<rootDir>/src/**/*.spec.ts',
    '!<rootDir>/src/**/*.test.ts',
  ],
  coverageReporters: [
    'text',
    ['lcov', { projectRoot: __dirname }],
    'json-summary',
  ],
};
