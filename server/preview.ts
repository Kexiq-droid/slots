// Isolate the public evaluation site from the local prototype. One process owns
// the ephemeral database. A read-only lobby serves visitors until their first write.
import type { Pool } from 'pg'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import { randomBytes } from 'node:crypto'
import { sandbox } from './db.ts'
import { makeApp } from './app.ts'
import { seed } from './demo.ts'
import { pages } from './docs.ts'
import { deliver } from './webhooks.ts'

const keyName = '__Host-slots-demo'
const ttl = 45 * 60
const cookieOpts = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const
const writes = new Set([
  'POST /auth/admin/register',
  'POST /auth/client/verify',
  'POST /bookings',
  'PATCH /mock-webhook-receiver/config',
])
async function createRoom(root: Pool) {
  const temp = await sandbox(root, 3)
  try {
    await seed(temp.pool)
    const api = await makeApp(temp.pool, true, true)
    // Only the worker connects to this private HTTP listener.
    const base = await api.listen({ port: 0, host: '127.0.0.1' })
    let pending: Promise<unknown> | undefined
    const handle = setInterval(() => {
      if (!pending)
        pending = deliver(temp.pool, base)
          .catch(console.error)
          .finally(() => {
            pending = undefined
          })
    }, 1500)
    return {
      api,
      created: Date.now(),
      last: Date.now(),
      active: 0,
      async close() {
        clearInterval(handle)
        await pending
        await api.close()
        await temp.close()
      },
    }
  } catch (e) {
    await temp.close()
    throw e
  }
}
type Room = Awaited<ReturnType<typeof createRoom>>

export async function preview(root: Pool) {
  if (process.env.DEFAULT_WEBHOOK_URL || process.env.WEBHOOK_HOSTS)
    throw Error('External webhooks disabled in preview')
  const app = Fastify({ bodyLimit: 32768 })
  await app.register(cookie, { secret: randomBytes(32).toString('hex') })
  const lobby = await createRoom(root)
  const rooms = new Map<string, Room>()
  const opening = new Map<string, Promise<Room>>()
  // Give the browser its namespace before a write. Two concurrent first
  // submissions must share initialization even if one response is lost.
  app.addHook('onRequest', async (req, reply) => {
    if (
      !req.url.startsWith('/api/v1/') &&
      !['/docs', '/docs/', '/docs/json', '/openapi.json', '/'].includes(req.url)
    )
      return
    const raw = req.cookies[keyName]
    const session = raw ? req.unsignCookie(raw) : null
    const id = session?.valid ? session.value : randomBytes(24).toString('hex')
    req.cookies[keyName] = id
    reply.setCookie(keyName, id, { ...cookieOpts, signed: true, maxAge: ttl })
    reply.header('Cache-Control', 'private, no-store')
  })
  const collect = setInterval(async () => {
    for (const [id, room] of rooms) {
      if (
        room.active === 0 &&
        (Date.now() - room.last >= ttl * 1000 || Date.now() - room.created >= 7200000)
      ) {
        rooms.delete(id)
        await room.close().catch(console.error)
      }
    }
  }, 15000)
  app.addHook('onClose', async () => {
    clearInterval(collect)
    await Promise.all([lobby, ...rooms.values()].map((r) => r.close()))
  })
  app.get('/healthz', async () => {
    await root.query('SELECT 1')
    return { ok: true }
  })
  app.route({
    method: ['GET', 'POST', 'PUT', 'PATCH'],
    url: '/api/v1/*',
    handler: async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      function fail(status: number, detail: string) {
        return reply
          .code(status)
          .type('application/problem+json')
          .send({ type: 'about:blank', status, title: 'Демо', detail })
      }
      const route = req.url.split('?')[0].slice('/api/v1'.length)
      const method = req.method as 'GET' | 'POST' | 'PUT' | 'PATCH'
      const origin = req.headers.origin
      if (
        (origin && origin !== 'https://slots.2alexs.ru') ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        return fail(403, 'Внешний доступ закрыт')
      if (!/^\/[a-zA-Z0-9_/-]+$/.test(route) || route.includes('//'))
        return fail(404, 'Маршрут не найден')
      if (route === '/mock-webhook-receiver') return fail(403, 'Приёмник доступен только воркеру')
      const isRace = method === 'POST' && route === '/demo/race'
      const operation = method + ' ' + route
      const id = req.cookies[keyName]!
      let room = rooms.get(id)
      if (!room && writes.has(operation)) {
        let task = opening.get(id)
        if (!task) {
          if (rooms.size + opening.size >= 15 || opening.size >= 2)
            return fail(503, 'Все демо-календари заняты. Повторите позже.')
          task = createRoom(root)
            .then((created) => {
              rooms.set(id, created)
              return created
            })
            .finally(() => {
              opening.delete(id)
            })
          opening.set(id, task)
        }
        room = await task
      }
      if (!room && !isRace && method !== 'GET' && operation !== 'POST /auth/logout')
        return fail(401, 'Войдите в демо заново')
      if (room) {
        room.last = Date.now()
      }
      const target = isRace ? lobby : room || lobby
      const headers: Record<string, string> = {}
      const key = req.headers['idempotency-key']
      if (typeof key === 'string') headers['idempotency-key'] = key
      if (room && req.cookies.sloti) headers.cookie = 'sloti=' + encodeURIComponent(req.cookies.sloti)
      if (req.body !== undefined) headers['content-type'] = 'application/json'
      target.active++
      try {
        const res = await target.api.inject({
          method,
          url: req.url,
          headers,
          payload: req.body === undefined ? undefined : JSON.stringify(req.body),
        })
        for (const field of ['content-type', 'idempotency-replayed']) {
          const value = res.headers[field]
          if (value) reply.header(field, value)
        }
        for (const cookie of res.cookies)
          if (cookie.name === 'sloti') {
            if (cookie.value) reply.setCookie('sloti', cookie.value, { ...cookieOpts, maxAge: ttl })
            else reply.clearCookie('sloti', cookieOpts)
          }
        return reply.code(res.statusCode).send(res.rawPayload)
      } finally {
        target.active--
      }
    },
  })
  await pages(app, true)
  return app
}
