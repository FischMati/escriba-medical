import { medicalSpeechVocabulary, recordingAliases } from './recordingAliases.ts'
import { defineConfig } from 'vitest/config'
// GitHub's Windows runners open and write SQLite many times slower than a Mac: tests that take a second here pass 5 s there
export default defineConfig({ plugins: [medicalSpeechVocabulary], resolve: { alias: recordingAliases }, test: { include: ['test/**/*.test.ts'], setupFiles: ['test/escriba/setup.ts', 'test/setup/locale.ts'], testTimeout: process.platform === 'win32' ? 30_000 : 5_000, hookTimeout: process.platform === 'win32' ? 30_000 : 10_000 } })
