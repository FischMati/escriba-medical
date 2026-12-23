import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeLog } from '../src/main/log'

// #241: main.log stayed silent for good. Past its size cap it is renamed to main.old.log first; when that rename fails
// (Windows refuses it while another program has main.old.log open) the line must still be written
it('keeps writing main.log when it cannot be moved aside', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-log-'))
  const file = join(dir, 'main.log')
  writeFileSync(file, 'x'.repeat(100))
  mkdirSync(join(dir, 'main.old.log'))
  writeLog(file, 'still here\n', 50)
  expect(readFileSync(file, 'utf8')).toContain('still here')
})
