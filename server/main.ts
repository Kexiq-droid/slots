import { database, migrate } from './db.ts'
import { makeApp } from './app.ts'
import { seed } from './demo.ts'
import { deliver, validateTarget } from './webhooks.ts'

const pool = database()
validateTarget(process.env.DEFAULT_WEBHOOK_URL || '')
await migrate(pool)
await seed(pool)
const port = Number(process.env.PORT || 3087),
  base = 'http://127.0.0.1:' + port
const app = await makeApp(pool)
await app.listen({ port, host: process.env.HOST || '127.0.0.1' })
console.log('Слоты · ' + base)
let closing = false
let pending: Promise<unknown> = Promise.resolve()
async function tick() {
  pending = deliver(pool, base).catch(console.error)
  await pending
  if (!closing) setTimeout(tick, 1000).unref()
}
void tick()
async function stop() {
  closing = true
  await pending
  await app.close()
  await pool.end()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
