import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { identity, timezone } from './auth.ts'
import { Problem, tx } from './db.ts'
import { validateTarget } from './webhooks.ts'
import { listBookings } from './records.ts'

const rule = z
  .object({
    dayOfWeek: z.int().min(1).max(7),
    startHour: z.int().min(0).max(23),
    endHour: z.int().min(1).max(24),
  })
  .refine((r) => r.startHour < r.endHour, 'Проверьте начало и конец рабочего дня')
const settings = z
  .object({
    timezone,
    bookingFormat: z.enum(['individual', 'group']),
    maxParticipants: z.int().min(1).max(1000),
    rules: z.array(rule).min(1).max(7),
    webhookUrl: z.string().trim().max(2048).optional(),
  })
  .refine(
    (d) => (d.bookingFormat === 'individual') === (d.maxParticipants === 1),
    'Укажите верное число мест',
  )
  .refine(
    (d) => new Set(d.rules.map((r) => r.dayOfWeek)).size === d.rules.length,
    'Повторяется день недели',
  )

export const calendarSql = `SELECT s.*, coalesce(t.name,u.first_name||' '||u.last_name) AS business
  FROM schedules s JOIN tenants t ON t.id=s.tenant_id JOIN users u ON u.id=t.owner_user_id`

export async function save(db: PoolClient, owner: string, data: z.infer<typeof settings>) {
  if (data.webhookUrl) validateTarget(data.webhookUrl)
  const supported = await db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [data.timezone])
  if (!supported.rowCount) throw new Problem(422, 'Часовой пояс недоступен на сервере')
  const {
    rows: [current],
  } = await db.query(calendarSql + ' WHERE t.owner_user_id=$1 FOR UPDATE OF s', [owner])
  if (!current) throw new Problem(403, 'Создайте календарь')
  await db.query(
    `UPDATE schedules SET booking_format=$2,max_participants=$3,timezone=$4,
    webhook_url=coalesce($5,webhook_url) WHERE id=$1`,
    [current.id, data.bookingFormat, data.maxParticipants, data.timezone, data.webhookUrl],
  )
  await db.query(
    `UPDATE slot_instances SET capacity=greatest(booked_count,$2)
    WHERE schedule_id=$1 AND starts_at>now()`,
    [current.id, data.maxParticipants],
  )
  await db.query('DELETE FROM schedule_rules WHERE schedule_id=$1', [current.id])
  for (const r of data.rules) {
    await db.query('INSERT INTO schedule_rules VALUES($1,$2,$3,$4)', [
      current.id,
      r.dayOfWeek,
      r.startHour,
      r.endHour,
    ])
  }
  return { slug: current.public_slug }
}

export function calendarRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/api/v1/demo/calendars', async () => {
    const { rows } = await pool.query(calendarSql + " WHERE s.public_slug IN ('anna','balance')")
    return Object.fromEntries(
      rows.map((s) => [s.public_slug, { format: s.booking_format, business: s.business }]),
    )
  })
  app.get('/api/v1/public/calendars/:slug', async (req) => {
    const { slug } = z.object({ slug: z.string() }).parse(req.params)
    const { from, to } = z
      .object({ from: z.iso.date().optional(), to: z.iso.date().optional() })
      .parse(req.query)
    if (from && to && from > to) throw new Problem(422, 'Проверьте диапазон дат')
    return tx(pool, async (db) => {
      const {
        rows: [s],
      } = await db.query(calendarSql + ' WHERE s.public_slug=$1 FOR SHARE OF s', [slug])
      if (!s) throw new Problem(404, 'Календарь не найден')
      const { rows } = await db.query(
        `SELECT * FROM calendar_grid($1) WHERE
        ($2::text IS NULL OR day >= $2) AND ($3::text IS NULL OR day <= $3) ORDER BY day,starts_at`,
        [s.id, from, to],
      )
      const days: Record<string, { startsAt: string; free: number }[]> = {}
      for (const row of rows) {
        days[row.day] ??= []
        if (row.starts_at) days[row.day].push({ startsAt: row.starts_at.toISOString(), free: row.free })
      }
      return {
        slug,
        business: s.business,
        timezone: s.timezone,
        bookingFormat: s.booking_format,
        maxParticipants: s.max_participants,
        days,
      }
    })
  })
  app.get('/api/v1/admin/schedule', async (req) => {
    const owner = identity(req)
    const { scope } = z
      .object({ scope: z.enum(['upcoming', 'all']).default('upcoming') })
      .parse(req.query)
    return tx(pool, async (db) => {
      const {
        rows: [s],
      } = await db.query(calendarSql + ' WHERE t.owner_user_id=$1 FOR SHARE OF s', [owner])
      if (!s) throw new Problem(403, 'Создайте свой календарь')
      const rules = (
        await db.query(
          `SELECT day_of_week AS "dayOfWeek", start_hour AS "startHour",
        end_hour AS "endHour" FROM schedule_rules WHERE schedule_id=$1 ORDER BY day_of_week`,
          [s.id],
        )
      ).rows
      return {
        rules,
        slug: s.public_slug,
        publicUrl: '/book/' + s.public_slug,
        business: s.business,
        timezone: s.timezone,
        bookingFormat: s.booking_format,
        maxParticipants: s.max_participants,
        webhookUrl: s.webhook_url,
        bookings: await listBookings(db, owner, scope),
      }
    })
  })
  app.put('/api/v1/admin/schedule', async (req) => {
    const owner = identity(req),
      data = settings.parse(req.body)
    return tx(pool, (db) => save(db, owner, data))
  })
}
