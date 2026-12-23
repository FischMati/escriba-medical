# Yogurt share server

Lets someone share a meeting as a link: the summary, and the transcript if they choose, for as long as they choose (up to
30 days by default). The app encrypts everything before upload and the key stays in the link, so this server only ever holds data it
can't read.

## How it works

1. The app makes a random key, encrypts the summary (and the transcript, if shared) with AES-256-GCM, and uploads them.
2. The server stores them and returns an id and an owner token. The app keeps the token, to change or stop the share later.
3. The link is `https://yogurt.so/s/<id>#<key>`. Browsers never send the part after `#` to a server, so the viewer page
   reads the key in the browser, fetches the encrypted parts and decrypts them there.

`src/client.ts` has the encryption both sides use (`newShareKey`, `seal`, `open`, `shareLink`, `parseLink`). It runs in
Node and in browsers.

What this does and doesn't protect against:

- The server, its operator and anyone who copies its database can't read a meeting without the link.
- Anyone with the link can read it, until it expires or the owner stops sharing. Expiry and deleting are done by the
  server: someone holding a link and an old copy of the database could still read it.
- The viewer page is trusted with the key. Whoever serves its JavaScript could read what people open with it.
- The server sees sizes and times (roughly how long a meeting was), never its title, people or words. Link previews in
  Slack or iMessage can't show a title.

## Requirements for the app and the viewer page

- Viewer: no analytics, error reporting or third-party scripts (they record the full URL, key included), a strict CSP
  (`default-src 'self'`, `connect-src` this API), `Referrer-Policy: no-referrer`, Markdown sanitized, no remote images.
- Viewer: treat `expiresAt`, `createdAt`, `updatedAt` and `hasTranscript` as the server's word, not as verified.
- App: write (create, change, delete) from the app's own process, not a web page: a write that carries an `Origin`
  header is refused, so a web page can't make its visitors' browsers write.
- App: keep owner tokens in the system keychain; never log links. To take something back for good (a transcript shared
  by mistake), stop the share and make a new one with a new key, since an old copy stays readable with the old key.

## API

| | |
|---|---|
| `POST /v1/shares` | `{ summary, transcript?, expiresAt? }` → `201 { id, ownerToken }` |
| `GET /v1/shares/:id` | `{ id, summary, hasTranscript, expiresAt, createdAt, updatedAt }`, or `404` |
| `GET /v1/shares/:id/transcript` | the encrypted transcript, or `404` |
| `PUT /v1/shares/:id` | owner token: any of `summary`, `transcript` (`null` stops sharing it), `expiresAt` → `204` |
| `DELETE /v1/shares/:id` | owner token → `204` |
| `GET /health` | `{ ok: true }` |

`summary` and `transcript` are what `seal()` returns: `{ iv, data }`, both base64url. `expiresAt` is a time in ms, at most
30 days away by default (`SHARE_MAX_DAYS`); leave it out (or send `null`) for the longest. Expired shares answer `404` at once and are deleted within
5 minutes of the server running (and when it starts). Database backups keep deleted rows for as long as backups are kept.

The server also keeps a count of how many links were made each day (the `share_stats` table: a UTC day and a number,
nothing about any link or who made it), which stays after the links themselves are gone. `pnpm admin stats` prints it.

```sh
# share (the app does this with client.ts; the parts are already encrypted)
curl -X POST https://share-api.yogurt.so/v1/shares -H 'content-type: application/json' \
  -d '{"summary":{"iv":"q3V6pX1k0c9mJb2a","data":"4n0T...encrypted..."},"expiresAt":1797000000000}'
# → 201 {"id":"Xw3Jd0yq9cT8VbL2nRk4pA","ownerToken":"b7Hc...keep this..."}

# open (the viewer page does this, then decrypts with the key from the link)
curl https://share-api.yogurt.so/v1/shares/Xw3Jd0yq9cT8VbL2nRk4pA
# → {"id":"Xw3Jd0yq9cT8VbL2nRk4pA","summary":{"iv":"...","data":"..."},"hasTranscript":false,"expiresAt":1797000000000,...}

# stop sharing the transcript, or change the expiry
curl -X PUT https://share-api.yogurt.so/v1/shares/Xw3Jd0yq9cT8VbL2nRk4pA -H 'authorization: Bearer b7Hc...' \
  -H 'content-type: application/json' -d '{"transcript":null}'
# → 204

# stop sharing
curl -X DELETE https://share-api.yogurt.so/v1/shares/Xw3Jd0yq9cT8VbL2nRk4pA -H 'authorization: Bearer b7Hc...'
# → 204
```

Limits: summary up to 300 KB and transcript up to 3 MB, encoded. The server never stores an address itself (with
`SHARE_IP_HASH_KEY` set it keeps a keyed hash of the address that made each share) and has no rate limit of
its own: put one on creating shares and on reads at your proxy or CDN, and let only that proxy reach the server.

## Run it

Needs Node 24 and pnpm.

    pnpm install --ignore-workspace
    pnpm dev            # http://localhost:3100, with a local database in .data (no setup)

With your own Postgres, set `DATABASE_URL`. The server applies its migrations when it starts.

    DATABASE_URL=postgres://user:pass@host:5432/db pnpm start

Or with Docker:

    docker build -t yogurt-share .
    docker run -p 3100:3100 -e DATABASE_URL=postgres://user:pass@host:5432/db yogurt-share

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres connection string. Unset: a local database in `SHARE_DATA_DIR` (default `.data`); with `NODE_ENV=production` the server refuses to start without it |
| `PORT` | default `3100` |
| `SHARE_MAX_DAYS` | the longest a share lives, and how long one without an expiry lives, default `30` |
| `SHARE_IP_HEADER` | where the client's address is: `x-forwarded-for` (its right end, what your proxy saw) or `cf-connecting-ip` |
| `SHARE_IP_HASH_KEY` | a long random secret. With it and `SHARE_IP_HEADER`, each share keeps who made it as a keyed hash of their address (IPv6 by its /64), never the address: `pnpm admin top` lists the ones that made the most in the last day. Unset: nothing about addresses is kept |

Serve it over HTTPS only.

## Develop

- `pnpm test`, `pnpm typecheck`. Tests run on a local database; CI runs them on Postgres too (`SHARE_TEST_DATABASE_URL`).
- The schema is `src/schema.ts` (Drizzle). Change it, run `pnpm db:generate` to write the next migration into `drizzle/`,
  and commit both. The server applies new migrations when it starts.
- Take down a reported link: `DATABASE_URL=... pnpm admin remove <id>`.
