import { mergeConfig } from 'vitest/config'
import base from '../../vitest.config'

// The same tests and the same stand-ins, on an encrypted database.
export default mergeConfig(base, { test: { setupFiles: ['./test/escriba/sqlcipher.setup.ts'] } })
