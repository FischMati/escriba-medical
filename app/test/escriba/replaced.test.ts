import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { replaced } from './replaced'

// A renamed or removed case would leave its line here for nothing, and the new one failing for a reason hard to guess.
it.each(Object.entries(replaced))('every case of %s that Medical replaces is still in Yogurt, and is checked here', (file, { cases, by }) => {
  const yogurt = readFileSync(join(__dirname, '..', file), 'utf8')
  for (const name of cases) expect([name, name.replace(/\([^()]*\)$/, '(%s)')].some(title => yogurt.includes(title)), name).toBe(true)
  expect(existsSync(join(__dirname, by))).toBe(true)
})
