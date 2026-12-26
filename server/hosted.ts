import { database } from './db.ts'
import { preview } from './preview.ts'

const root = database('public', 4)
const leader = await root.connect()
const {
  rows: [db],
} = await leader.query('SELECT current_database() AS name, pg_try_advisory_lock(3628067) AS exclusive')
if (db.name !== 'slots_preview' || !db.exclusive)
  throw Error('Requires dedicated single-instance slots_preview database')
// Only this deployment uses this dedicated database. Recover ephemeral rooms
// after an unclean shutdown, never touch public or operator-provided schemas.
const stale = await root.query(
  "SELECT nspname FROM pg_namespace WHERE nspname ~ '^run_[0-9a-f]{32}$' AND pg_get_userbyid(nspowner)=current_user",
)
for (const row of stale.rows) await root.query('DROP SCHEMA "' + row.nspname + '" CASCADE')
const app = await preview(root)
await app.listen({ port: 3087, host: '0.0.0.0' })
async function shutdown() {
  await app.close()
  leader.release()
  await root.end()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
