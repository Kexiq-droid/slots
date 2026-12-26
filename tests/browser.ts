import { sandbox, database } from '../server/db.ts'
import { makeApp } from '../server/app.ts'
import { seed } from '../server/demo.ts'
import { deliver } from '../server/webhooks.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
await mkdir('.local', { recursive: true })
const root = database()
const temp = await sandbox(root)
try {
  await seed(temp.pool)
  const app = await makeApp(temp.pool)
  const base = await app.listen({ port: 0, host: '127.0.0.1' })
  const timer = setInterval(() => deliver(temp.pool, base).catch(console.error), 500)
  try {
    const runner = spawn(process.env.PYTHON || 'python', ['-X', 'utf8', 'tests/browser_flow.py', base], {
      stdio: 'inherit',
    })
    process.exitCode = Number((await once(runner, 'exit'))[0] ?? 1)
  } finally {
    clearInterval(timer)
    await app.close()
  }
} finally {
  await temp.close()
  await root.end()
}
