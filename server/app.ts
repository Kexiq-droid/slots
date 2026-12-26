import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import jwt from '@fastify/jwt'
import { pages } from './docs.ts'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Pool } from 'pg'
import { authRoutes, DemoOtp } from './auth.ts'
import { calendarRoutes } from './calendar.ts'
import { bookingRoutes } from './bookings.ts'
import { notificationRoutes } from './notifications.ts'
import { webhookRoutes } from './webhooks.ts'
import { race } from './demo.ts'
import { Problem } from './db.ts'

export async function makeApp(pool: Pool, full = true, internal = false) {
  const app = Fastify({ bodyLimit: 65536 })
  await app.register(cookie)
  await app.register(jwt, {
    secret: process.env.JWT_SECRET || randomBytes(32).toString('hex'),
    sign: { algorithm: 'HS256' },
    verify: { algorithms: ['HS256'] },
  })
  app.setErrorHandler((e, req, reply) => {
    const err = e as Error & { statusCode?: number }
    const status = e instanceof z.ZodError ? 422 : err.statusCode || 500
    if (status >= 500) console.error(req.method, req.routeOptions.url, err)
    const detail =
      e instanceof Problem
        ? e.message
        : status >= 500
          ? 'Ошибка сервиса. Попробуйте ещё раз.'
          : 'Проверьте заполненные поля и формат данных'
    reply
      .code(status)
      .type('application/problem+json')
      .send({ type: 'about:blank', title: 'Ошибка запроса', status, detail })
  })
  app.addHook('onRequest', async (req) => {
    if (
      (req.url.startsWith('/api/v1/mock-webhook-receiver') || req.url.startsWith('/api/v1/demo/')) &&
      !['localhost', '127.0.0.1', '[::1]', '::1'].includes(req.hostname)
    ) {
      throw new Problem(403, 'Этот маршрут доступен только на локальном стенде')
    }
    if (req.url.startsWith('/api/') && req.headers['sec-fetch-site'] === 'cross-site')
      throw new Problem(403, 'Внешний доступ закрыт')
  })
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store')
    return payload
  })
  const otp = new DemoOtp()
  bookingRoutes(app, pool, otp)
  if (full) {
    authRoutes(app, pool, otp)
    calendarRoutes(app, pool)
    notificationRoutes(app, pool)
    await webhookRoutes(app, pool)
    let running = false
    app.post('/api/v1/demo/race', async () => {
      if (running) throw new Problem(409, 'Дождитесь окончания предыдущего теста')
      running = true
      try {
        return await race(pool)
      } finally {
        running = false
      }
    })
    if (!internal) await pages(app)
  }
  return app
}
