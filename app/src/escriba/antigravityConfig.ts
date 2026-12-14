import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'

const key = 'escriba-medical'
const object = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o)

export function configureAntigravity(home: string, command: string, endpoint: string, install?: boolean) {
  const root = join(home, '.gemini')
  const path = join(root, 'config', 'mcp_config.json')
  for (const entry of [root, dirname(path), path]) {
    if (lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Ruta indirecta')
  }
  const original = existsSync(path) ? readFileSync(path, 'utf8') : null
  const config: unknown = original === null ? {} : JSON.parse(original)
  if (!object(config)) throw new Error('Configuración inválida')
  if (!Object.hasOwn(config, 'mcpServers')) config.mcpServers = {}
  const servers = config.mcpServers
  if (!object(servers)) throw new Error('Servidores inválidos')
  const current = servers[key]
  if (current !== undefined && (!object(current) || typeof current.command !== 'string'
    || basename(current.command) !== basename(command) || !Array.isArray(current.args)
    || current.args.length !== 1 || current.args[0] !== endpoint)) throw new Error('Nombre ocupado')
  const installed = object(current) && current.command === command && current.disabled !== true
  if (install === undefined || (install && installed) || (!install && !current)) return installed
  if (install) {
    if (!existsSync(command)) throw new Error('Falta el conector')
    servers[key] = { ...(object(current) ? current : {}), command, args: [endpoint] }
    if (object(current) && current.disabled === true) delete (servers[key] as Record<string, unknown>).disabled
  } else delete servers[key]
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = join(dirname(path), '.' + randomUUID() + '.tmp')
  try {
    writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    if ((existsSync(path) ? readFileSync(path, 'utf8') : null) !== original) throw new Error('Configuración modificada')
    renameSync(tmp, path)
  } finally { rmSync(tmp, { force: true }) }
  return install
}
