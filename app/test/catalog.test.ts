import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as catalog from '../src/main/catalog'
import bundled from '../../catalog/catalog.json'
import licenses from '../../catalog/licenses.json'

describe('the catalog', () => {
  it('is the one in this build: nothing is fetched at launch (new models come with app updates)', () => {
    expect(Object.keys(catalog).sort()).toEqual(['loadCatalog'])
    const cat = catalog.loadCatalog({ bundled, licenses })
    expect(cat.models).toHaveLength(bundled.models.length)
    expect(cat.asr.length).toBeGreaterThan(0)
  })
  it('a broken bundled catalog is a clear error', () => {
    expect(() => catalog.loadCatalog({ bundled: { version: 1, models: [] }, licenses })).toThrow(/Bundled catalog is invalid/)
  })
})

/** every file under a folder */
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]))

describe('network access', () => {
  it('only documented services make requests', () => {
    const src = join(__dirname, '../src')
    // files allowed to make requests: model downloads from the catalog's pinned URLs, whisper-server on 127.0.0.1
    // and the person's own calendar link (Windows and Linux), straight from this computer to their calendar provider
    // Granola import reads notes only on request, through the public API or the signed-in MCP connection.
    // proxyFetch carries the downloader's requests through the system proxy when one is set; it adds no destination.
    // medicalReader passes the same loopback URL to Yogurt’s transport, without names or redirects.
    // Qwen accepts only Yogurt's local inference requests. It makes no outbound requests.
    const adapter = readFileSync(join(src, 'escriba/qwenServer.ts'), 'utf8')
    expect(adapter).toContain("http.listen(0, '127.0.0.1'")
    expect(adapter).not.toMatch(/\bfetch\s*\(|\brequest\s*\(|\bconnect\s*\(|https:\/\//)
    const allowed = new Set(['main/downloader.ts', 'main/proxyFetch.ts', 'main/asr/server.ts', 'main/asr/transcribe.ts', 'main/yogurt/server.ts', 'main/yogurt/transcribe.ts', 'escriba/qwenServer.ts', 'escriba/medicalReader.ts', 'main/calendarLink/get.ts', 'main/granola.ts', 'main/granolaMcp.ts', 'main/granolaOAuth.ts'])
    const calls = files(src).filter((f) => /\.(ts|tsx)$/.test(f))
      .filter((f) => /(?<![.\w]|async )fetch\(|(\?\?|=) fetch\b|net\.request|from 'node:https?'|require\('https?'\)|new WebSocket|XMLHttpRequest|raw\.githubusercontent/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(src.length + 1).replaceAll('\\', '/'))
      // the home list pages through its own IPC call named fetch
      .filter((f) => f !== 'renderer/src/paging.ts')
    expect(calls.filter((f) => !allowed.has(f))).toEqual([])
  })
})
