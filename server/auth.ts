import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { z } from 'zod'
import { Problem, tx } from './db.ts'
import { randomBytes } from 'node:crypto'

export const name = z.string().trim().min(1).max(100)
export const phone = z
  .string()
  .max(40)
  .transform((value) => {
    const input = value.trim().replace(/[\s()-]/g, '')
    const parsed = parsePhoneNumberFromString(/^7\d{10}$/.test(input) ? '+' + input : input, {
      defaultCountry: 'RU',
      extract: false,
    })
    if (!parsed?.isValid()) throw new Problem(422, 'Проверьте номер телефона')
    return String(parsed.number)
  })
export const timezone = z.string().transform((value) => {
  if (value === 'UTC') return value
  if (value.includes('/')) {
    try {
      return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
    } catch {
      /* unknown IANA name */
    }
  }
  throw new Problem(422, 'Выберите часовой пояс из списка')
})
const credentials = z.object({ phone, code: z.string() })
const registration = credentials.extend({
  firstName: name.optional(),
  lastName: name.optional(),
  businessName: z.string().trim().max(150).optional(),
  timezone: timezone.default('Europe/Moscow'),
})

export interface OtpProvider {
  verify(phone: string, code: string): void
}
export class DemoOtp implements OtpProvider {
  private failures = new Map<string, { until: number; count: number }>()
  verify(phone: string, code: string) {
    const now = Date.now()
    for (const [key, x] of this.failures) if (x.until <= now) this.failures.delete(key)
    const window = this.failures.get(phone) ?? { until: now + 120000, count: 0 }
    if (window.count >= 5) throw new Problem(429, 'Слишком много попыток. Попробуйте через две минуты.')
    if (code !== '0000') {
      window.count++
      this.failures.set(phone, window)
      throw new Problem(401, 'Неверный код подтверждения')
    }
    this.failures.delete(phone)
  }
}

export async function findUser(db: Pool | PoolClient, phone: string) {
  return (await db.query('SELECT * FROM users WHERE phone_e164=$1', [phone])).rows[0]
}
export async function user(
  db: PoolClient,
  data: { phone: string; firstName: string; lastName: string },
) {
  const existing = await findUser(db, data.phone)
  if (existing) return existing
  const created = await db.query(
    `INSERT INTO users(phone_e164,first_name,last_name)
    VALUES($1,$2,$3) ON CONFLICT(phone_e164) DO NOTHING RETURNING *`,
    [data.phone, data.firstName, data.lastName],
  )
  return created.rows[0] ?? (await findUser(db, data.phone))
}
export function session(req: FastifyRequest) {
  try {
    const token = req.cookies.sloti
    if (token) return req.server.jwt.verify<{ sub: string; phone: string }>(token)
  } catch {
    /* expired */
  }
}
export function identity(req: FastifyRequest) {
  const actor = session(req)
  if (!actor) throw new Problem(401, 'Войдите по номеру телефона')
  return actor.sub
}
export function login(reply: FastifyReply, profile: { id: string; phone_e164: string }) {
  const token = reply.server.jwt.sign(
    { sub: profile.id, phone: profile.phone_e164 },
    { expiresIn: '24h' },
  )
  reply.setCookie('sloti', token, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 86400 })
}

export async function register(db: PoolClient, data: z.infer<typeof registration>, slug?: string) {
  const firstName = data.firstName,
    lastName = data.lastName
  const profile =
    firstName && lastName
      ? await user(db, { phone: data.phone, firstName, lastName })
      : await findUser(db, data.phone)
  if (!profile) throw new Problem(422, 'Укажите имя и фамилию для создания календаря')
  await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [profile.id])
  const existing = await db.query(
    `SELECT s.* FROM tenants t JOIN schedules s ON s.tenant_id=t.id
    WHERE t.owner_user_id=$1`,
    [profile.id],
  )
  if (existing.rows.length) return { profile, calendar: existing.rows[0], created: false }
  if (!firstName || !lastName) throw new Problem(422, 'Сначала создайте календарь, указав имя и фамилию')
  await db.query('UPDATE users SET first_name=$2,last_name=$3 WHERE id=$1', [
    profile.id,
    firstName,
    lastName,
  ])
  const calendar = (
    await db.query(
      `WITH business AS (
    INSERT INTO tenants(owner_user_id,name) VALUES($1,$2) RETURNING id)
    INSERT INTO schedules(tenant_id,public_slug,timezone,webhook_url)
    SELECT id,$3,$4,$5 FROM business RETURNING *`,
      [
        profile.id,
        data.businessName || null,
        slug ?? randomBytes(9).toString('hex'),
        data.timezone,
        process.env.DEFAULT_WEBHOOK_URL || '',
      ],
    )
  ).rows[0]
  await db.query(`INSERT INTO schedule_rules SELECT $1,d,9,18 FROM generate_series(1,5) d`, [
    calendar.id,
  ])
  return { profile, calendar, created: true }
}

export function authRoutes(app: FastifyInstance, pool: Pool, otp: OtpProvider) {
  app.post('/api/v1/auth/admin/register', async (req, reply) => {
    const data = registration.parse(req.body)
    otp.verify(data.phone, data.code)
    const result = await tx(pool, (db) => register(db, data))
    login(reply, result.profile)
    return reply.code(result.created ? 201 : 200).send({ slug: result.calendar.public_slug })
  })
  app.post('/api/v1/auth/client/verify', async (req, reply) => {
    const data = credentials.parse(req.body)
    otp.verify(data.phone, data.code)
    const profile = await findUser(pool, data.phone)
    if (!profile) throw new Problem(404, 'Для этого номера пока нет профиля. Оформите первую запись.')
    login(reply, profile)
    return { ok: true }
  })
  app.get('/api/v1/auth/me', async (req) => {
    const actor = session(req)
    if (!actor) return null
    return (
      (
        await pool.query(
          `SELECT u.id,first_name AS "firstName",last_name AS "lastName",
      phone_e164 AS phone, t.id IS NOT NULL AS admin FROM users u LEFT JOIN tenants t
      ON t.owner_user_id=u.id WHERE u.id=$1`,
          [actor.sub],
        )
      ).rows[0] ?? null
    )
  })
  app.post('/api/v1/auth/logout', async (_req, reply) =>
    reply.clearCookie('sloti', { path: '/' }).code(204).send(),
  )
}
