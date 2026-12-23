import { createHash, randomBytes } from 'node:crypto'

/** A share id: 16 random bytes as 22 base64url characters (128 bits) */
export const newId = (): string => randomBytes(16).toString('base64url')

/** The owner token: 32 random bytes, given to the sharer once; the server keeps only its hash */
export const newOwnerToken = (): string => randomBytes(32).toString('base64url')
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')
