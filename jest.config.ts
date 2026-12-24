import type { Config } from 'jest'
import nextJest from 'next/jest.js'

const createJestConfig = nextJest({ dir: './' })

const config: Config = {
  testEnvironment: 'jsdom',
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  testPathIgnorePatterns: [
    '/node_modules/', '/.next/', '/azure-functions/', '/e2e/',
    // Migration suites run through Node from the Jest wrappers in src/_tests_.
    '/scripts/database-migrations/.*\\.test\\.mjs$',
    // The UAT background-jobs workflow runs this suite directly with node --test.
    '/scripts/background-jobs/validate\\.test\\.mjs$',
  ],
}

export default createJestConfig(config)
