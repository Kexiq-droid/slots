import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { Problem } from './db.ts'

const key = process.env.WEBHOOK_SECRET || randomBytes(32)
const path = '/api/v1/mock-webhook-receiver'

export function validateTarget(target: string) {
  if (!target) return
  const allowed = (process.env.WEBHOOK_HOSTS || '').split(',').map((h) => h.trim().toLowerCase())
  if (URL.canParse(target)) {
    const url = new URL(target)
    if (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      allowed.includes(url.hostname)
    )
      return
  }
  throw new Problem(
    422,
    'Для внешней доставки укажите разрешённый HTTPS-адрес. Пустое поле включает локальный приёмник.',
  )
}
function signature(id: string, time: string, body: string) {
  return 'v1,' + createHmac('sha256', key).update([id, time, body].join('.')).digest('base64')
}

export async function webhookRoutes(app: FastifyInstance, pool: Pool) {
  let failing = false
  app.patch(path + '/config', async (req) => {
    failing = z.object({ failing: z.boolean() }).parse(req.body).failing
    return { failing }
  })
  app.get(path + '/logs', async () => {
    const result = await pool.query(`SELECT id,webhook_id AS "webhookId",signature_valid AS valid,
      response_status AS status,raw_body AS body,received_at AS "receivedAt"
      FROM mock_webhook_logs ORDER BY received_at DESC LIMIT 100`)
    return { failing, logs: result.rows }
  })
  await app.register(async (receiver) => {
    receiver.removeContentTypeParser('application/json')
    receiver.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    )
    receiver.post(path, async (req, reply) => {
      const body = String(req.body),
        id = String(req.headers['webhook-id'] || '')
      const timestamp = String(req.headers['webhook-timestamp'] || '')
      const sent = Buffer.from(String(req.headers['webhook-signature'] || ''))
      const expected = Buffer.from(signature(id, timestamp, body))
      const valid =
        !!id &&
        Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300 &&
        sent.length === expected.length &&
        timingSafeEqual(sent, expected)
      const status = !valid ? 401 : failing ? 500 : 200
      await pool.query(
        `INSERT INTO mock_webhook_logs(webhook_id,signature_valid,raw_body,response_status)
        VALUES($1,$2,$3,$4)`,
        [id, valid, body, status],
      )
      if (!valid) throw new Problem(401, 'Подпись не прошла проверку')
      return reply.code(status).send({ received: !failing })
    })
  })
}

export async function deliver(pool: Pool, base: string) {
  // A single statement leases work. No connection is held while waiting for HTTP.
  const { rows } = await pool.query(`WITH batch AS (
    SELECT id FROM outbox_events WHERE status='pending' AND next_attempt_at<=now()
      AND (locked_until IS NULL OR locked_until<now())
      ORDER BY next_attempt_at LIMIT 8 FOR UPDATE SKIP LOCKED)
    UPDATE outbox_events o SET locked_until=now()+interval '15 seconds',
      attempts=attempts+1,lease_version=lease_version+1
    FROM batch WHERE o.id=batch.id RETURNING o.*`)
  await Promise.all(
    rows.map(async (event) => {
      const time = String(Math.floor(Date.now() / 1000)),
        body = JSON.stringify(event.payload)
      let retry = true,
        error: string | null = null
      try {
        validateTarget(event.target_url)
        const response = await fetch(event.target_url || base + path, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          body,
          headers: {
            'content-type': 'application/json',
            'webhook-id': event.id,
            'webhook-timestamp': time,
            'webhook-signature': signature(event.id, time, body),
          },
        })
        await response.body?.cancel()
        if (!response.ok) {
          error = 'HTTP ' + response.status
          retry = response.status === 429 || response.status >= 500
        }
      } catch (e) {
        error = String(e)
      }
      const status = !error ? 'sent' : retry && event.attempts < 6 ? 'pending' : 'failed'
      await pool.query(
        `UPDATE outbox_events SET status=$3,last_error=$4,locked_until=NULL,
      next_attempt_at=now()+$5*interval '1 second' WHERE id=$1 AND lease_version=$2`,
        [event.id, event.lease_version, status, error, 2 ** event.attempts],
      )
    }),
  )
  return rows.length
}
