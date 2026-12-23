// Taking down a reported link without its owner token (the server can't read it, but it can delete it):
//   DATABASE_URL=postgres://... pnpm admin remove <id>        (add --local for the local .data database)
// Who made the most links in the last day, by hashed address (spotting one address that spams links):
//   DATABASE_URL=postgres://... pnpm admin top
// How many links were made each day (UTC), kept after the links themselves are gone:
//   DATABASE_URL=postgres://... pnpm admin stats
import { openDb } from './db.ts'
import { createStore } from './store.ts'

const [cmd, id, flag] = process.argv.slice(2)
const url = process.env.DATABASE_URL
if (!(cmd === 'remove' && id) && cmd !== 'top' && cmd !== 'stats') { console.log('usage: DATABASE_URL=... pnpm admin remove <share id> [--local] | top [--local] | stats [--local]'); process.exit(1) }
// without DATABASE_URL it would look in the local database, say "no share" and leave the real link up
if (!url && flag !== '--local' && id !== '--local') { console.log('set DATABASE_URL to the server\'s database (or pass --local)'); process.exit(1) }
console.log(`database: ${url ? new URL(url).host : 'local .data'}`)
const store = createStore(await openDb(url, process.env.SHARE_DATA_DIR ?? '.data'))
if (cmd === 'top') for (const r of await store.topCreators(Date.now() - 86_400_000, 20)) console.log(`${String(r.n).padStart(6)}  ${r.ipHash}`)
else if (cmd === 'stats') console.log('STATS=' + JSON.stringify(await store.stats()))
else console.log((await store.adminRemove(id)) ? `removed ${id}` : `no share ${id}`)
process.exit(0)
