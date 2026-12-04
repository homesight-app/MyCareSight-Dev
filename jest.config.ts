import type { Config } from 'jest'
import nextJest from 'next/jest.js'

const createJestConfig = nextJest({ dir: './' })

const config: Config = {
  testEnvironment: 'jsdom',
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  testPathIgnorePatterns: [
    '/node_modules/', '/.next/', '/azure-functions/', '/e2e/',
    // Node's test runner owns these ESM suites. Jest executes them through the
    // src/_tests_ wrappers, which assert their results instead of skipping coverage.
    '/scripts/database-migrations/.*\\.test\\.mjs$',
  ],
}

export default createJestConfig(config)
