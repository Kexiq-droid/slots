import type { Pool } from 'pg'
import { register } from './auth.ts'
import { save } from './calendar.ts'
import { book } from './bookings.ts'
import { sandbox, tx } from './db.ts'
import { makeApp } from './app.ts'

export const daily = Array.from({ length: 7 }, (_, i) => ({
  dayOfWeek: i + 1,
  startHour: 9,
  endHour: 21,
}))
const client = { firstName: 'Анна', lastName: 'Смирнова', phone: '+79990000003' }

export async function seed(pool: Pool) {
  await tx(pool, async (db) => {
    if ((await db.query('SELECT 1 FROM users LIMIT 1')).rowCount) return
    for (const group of [true, false]) {
      const slug = group ? 'balance' : 'anna'
      const { profile, calendar } = await register(
        db,
        {
          firstName: group ? 'Дарья' : 'Анна',
          lastName: group ? 'Орлова' : 'Миронова',
          businessName: group ? 'Студия Баланс' : undefined,
          phone: group ? '+79990000001' : '+79990000002',
          timezone: 'Europe/Moscow',
          code: '0000',
        },
        slug,
      )
      await save(db, profile.id, {
        timezone: 'Europe/Moscow',
        bookingFormat: group ? 'group' : 'individual',
        maxParticipants: group ? 5 : 1,
        rules: daily,
        webhookUrl: '',
      })
      const { rows } = await db.query(
        `SELECT * FROM calendar_grid($1) WHERE starts_at IS NOT NULL
        AND day>(now() AT TIME ZONE 'Europe/Moscow')::date::text ORDER BY starts_at`,
        [calendar.id],
      )
      await book(db, {
        ...client,
        scheduleSlug: slug,
        startsAt: rows[group ? 1 : 6].starts_at.toISOString(),
      })
    }
  })
}

export async function race(root: Pool) {
  const temp = await sandbox(root)
  try {
    const app = await makeApp(temp.pool, false)
    try {
      const { slug, startsAt } = await tx(temp.pool, async (db) => {
        const { profile, calendar } = await register(
          db,
          { phone: '+79990009999', firstName: 'Демо', lastName: 'Тест', timezone: 'UTC', code: '0000' },
          'race',
        )
        await save(db, profile.id, {
          timezone: 'UTC',
          bookingFormat: 'individual',
          maxParticipants: 1,
          rules: daily,
          webhookUrl: '',
        })
        const { rows } = await db.query(
          `SELECT starts_at FROM calendar_grid($1) WHERE starts_at>now()+interval '1 hour' ORDER BY starts_at LIMIT 1`,
          [calendar.id],
        )
        return { slug: calendar.public_slug, startsAt: rows[0].starts_at.toISOString() }
      })
      await app.ready()
      const start = performance.now()
      const results = await Promise.all(
        Array.from({ length: 20 }, async (_, i) => {
          const res = await app.inject({
            method: 'POST',
            url: '/api/v1/bookings',
            payload: {
              scheduleSlug: slug,
              startsAt,
              phone: '+799900001' + String(i).padStart(2, '0'),
              firstName: 'Гость',
              lastName: String(i + 1),
              code: '0000',
            },
          })
          return { status: res.statusCode, ms: Math.round(performance.now() - start) }
        }),
      )
      const {
        rows: [state],
      } = await temp.pool.query(`SELECT
        (SELECT coalesce(sum(booked_count),0)::int FROM slot_instances) AS booked,
        (SELECT count(*)::int FROM bookings WHERE status='confirmed') AS confirmed,
        (SELECT count(*)::int FROM outbox_events) AS events`)
      return { results, ...state }
    } finally {
      await app.close()
    }
  } finally {
    await temp.close()
  }
}
