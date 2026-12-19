import { expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const win = process.platform === 'win32'

// Exercise the actual stdio command configured by Medical in the isolated profile.
export async function readSession(profile: string, name = 'leer_sesion_protegida', parameters: Record<string, unknown> = {}) {
  const config = JSON.parse(readFileSync(join(profile, '.gemini/config/mcp_config.json'), 'utf8'))
  const { command, args } = config.mcpServers['escriba-medical']
  expect(command).toBe(join(import.meta.dirname, '../resources/bin/escriba-medical-mcp' + (win ? '.exe' : '')))
  expect(args).toEqual([join(profile, win ? 'medical-mcp.pipe' : 'medical-mcp.sock')])
  const child = spawn(command, args, { stdio: 'pipe' })
  const lines = createInterface({ input: child.stdout })
  try {
    const reply = once(lines, 'line', { signal: AbortSignal.timeout(6000) })
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: parameters },
    }) + '\n')
    return JSON.parse((await reply)[0]).result
  } finally {
    lines.close()
    child.stdin.end()
    child.kill()
  }
}
