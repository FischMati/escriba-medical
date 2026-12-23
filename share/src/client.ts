/**
 * The encryption every Yogurt share uses, for the app (sharing) and the viewer page (reading). WebCrypto only, so it
 * runs the same in Node and in browsers.
 *
 * A share has one random 256-bit key. It travels only in the link's fragment (https://yogurt.so/s/<id>#<key>),
 * which browsers never send to a server, so the server stores ciphertext it can't open. Each part (the summary, the
 * transcript) is sealed on its own with AES-256-GCM and a fresh 96-bit IV; the part's name is bound in as additional
 * data, so a server can't serve one part as the other.
 */

/** one sealed part, as stored and served: base64url IV and ciphertext (with GCM's tag) */
export type Sealed = { iv: string; data: string }
export type Part = 'summary' | 'transcript'
/** what the summary part holds once opened */
export type SharedSummary = { v: 1; title: string; startedAt: number; durationMs: number | null; people: string[]; summary: string }
/** what the transcript part holds once opened: the app's Markdown transcript */
export type SharedTranscript = { v: 1; text: string }

// btoa/atob, not Buffer: the viewer page runs this in a browser
const b64 = (bytes: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>
const aad = (part: Part) => new TextEncoder().encode(`yogurt-share/v1/${part}`)
const importKey = (key: string) => crypto.subtle.importKey('raw', unb64(key), 'AES-GCM', false, ['encrypt', 'decrypt'])

/** a new share key: 32 random bytes, base64url (43 characters) */
export const newShareKey = (): string => b64(crypto.getRandomValues(new Uint8Array(32)))

export async function seal(key: string, part: Part, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(part) }, await importKey(key), new TextEncoder().encode(JSON.stringify(value)))
  return { iv: b64(iv), data: b64(new Uint8Array(data)) }
}

/** opens a part; throws when the key is wrong or anything was changed */
export async function open<T>(key: string, part: Part, sealed: Sealed): Promise<T> {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: aad(part) }, await importKey(key), unb64(sealed.data))
  return JSON.parse(new TextDecoder().decode(plain)) as T
}

/** the link a person sends: the key after #, never in the path or query */
export const shareLink = (origin: string, id: string, key: string): string => `${origin.replace(/\/$/, '')}/s/${id}#${key}`

/** a link's id and key; null when it isn't a share link */
export function parseLink(link: string): { id: string; key: string } | null {
  const m = /\/s\/([A-Za-z0-9_-]{22})#([A-Za-z0-9_-]{43})$/.exec(link.trim())
  return m ? { id: m[1], key: m[2] } : null
}
