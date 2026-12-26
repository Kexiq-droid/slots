import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Pool, PoolClient } from 'pg'

export function database(schema = 'public', max = 24) {
  return new pg.Pool({
    connectionString: process.env.DATABASE_URL || 'postgresql://sloti:local_demo@127.0.0.1:55487/sloti',
    options: '-c search_path=' + schema + ' -c timezone=UTC',
    max,
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 10000,
  })
}

export async function tx<T>(pool: Pool, action: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await action(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

export async function migrate(pool: Pool) {
  const sql = await Promise.all(
    ['001', '002', '003', '004'].map((id) =>
      readFile(new URL('./migrations/' + id + '.sql', import.meta.url), 'utf8'),
    ),
  )
  await tx(pool, async (db) => {
    for (const migration of sql) await db.query(migration)
  })
}

// Each test run owns a new schema. Never run cleanup on an operator-supplied name.
export async function sandbox(root: Pool, max = 24) {
  const name = 'run_' + randomUUID().replaceAll('-', '')
  await root.query('CREATE SCHEMA ' + name)
  const pool = database(name, max)
  async function close() {
    await pool.end()
    await root.query('DROP SCHEMA ' + name + ' CASCADE')
  }
  try {
    await migrate(pool)
    return { pool, close }
  } catch (error) {
    await close()
    throw error
  }
}

export class Problem extends Error {
  statusCode: number
  constructor(status: number, detail: string) {
    super(detail)
    this.statusCode = status
  }
}
