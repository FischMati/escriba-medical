import type { DatabaseSync } from 'node:sqlite'
import { loadEscribaBridge, type NativeSqlCipherDb } from './bridge'

const ENCRYPTED_TAG = Symbol.for('escriba.sqlcipher.db')

export type EncryptedDbExtras = {
  readonly [ENCRYPTED_TAG]: true
  snapshotTo(destPath: string): void
  openSibling(siblingPath: string, opts?: { readOnly?: boolean }): DatabaseSync & EncryptedDbExtras
}

export function isEncryptedDb(db: unknown): db is DatabaseSync & EncryptedDbExtras {
  return !!db && typeof db === 'object' && ENCRYPTED_TAG in db
}

/**
 * Envuelve una instancia `NativeSqlCipherDb` (`rusqlite` + SQLCipher 4 en `escriba-bridge.node`)
 * exponiendo la misma superficie de `node:sqlite::DatabaseSync` usada por `store.ts`,
 * `library/store.ts` (incluyendo blobs `Uint8Array` / `Float32Array` de vectores) y `backup.ts`.
 */
export function wrapSqlCipherDb(native: NativeSqlCipherDb): DatabaseSync & EncryptedDbExtras {
  const wrapper = {
    [ENCRYPTED_TAG]: true as const,
    exec(sql: string) {
      native.exec(sql)
    },
    prepare(sql: string) {
      return {
        run(...params: unknown[]) {
          return native.runQuery(sql, params)
        },
        get(...params: unknown[]) {
          return native.getQuery(sql, params) ?? undefined
        },
        all(...params: unknown[]) {
          return native.allQuery(sql, params)
        },
        *iterate(...params: unknown[]) {
          for (const row of native.allQuery(sql, params)) {
            yield row
          }
        },
      }
    },
    close() {
      native.close()
    },
    snapshotTo(destPath: string) {
      native.snapshotTo(destPath)
    },
    openSibling(siblingPath: string, opts?: { readOnly?: boolean }) {
      return wrapSqlCipherDb(native.openSibling(siblingPath, opts?.readOnly === true))
    },
  }
  return wrapper as unknown as DatabaseSync & EncryptedDbExtras
}

/** Abre `file` cifrado con la subclave SQLCipher derivada en Rust desde la bóveda abierta. */
export function openVaultDatabase(file: string): DatabaseSync & EncryptedDbExtras {
  return wrapSqlCipherDb(loadEscribaBridge().openVaultStoreDb(file))
}

/** Abre `file` con una clave hex explícita (para tests unitarios y validación del adapter SQLCipher). */
export function openSqlCipherDatabase(
  file: string,
  keyHex: string,
  opts?: { readOnly?: boolean },
): DatabaseSync & EncryptedDbExtras {
  const bridge = loadEscribaBridge()
  return wrapSqlCipherDb(new bridge.SqlCipherDb(file, keyHex, opts?.readOnly === true))
}
