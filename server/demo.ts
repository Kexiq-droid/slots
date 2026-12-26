import type { Pool, PoolClient } from 'pg'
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

// Historical fixtures are imported without emitting notifications. The two
// future bookings of the shared demo client still use the real API service.
async function seedDiary(db: PoolClient, id: string, group: boolean) {
  const people = [
    'София Морозова',
    'Кирилл Орлов',
    'Лиза Волкова',
    'Илья Белов',
    'Ольга Фролова',
    'Виктор Смирнов',
    'Алиса Соколова',
    'Нина Лебедева',
    'Михаил Зайцев',
    'Инна Романова',
    'Денис Котов',
    'Яна Сидорова',
  ]
  await db.query(
    `INSERT INTO users(phone_e164,first_name,last_name)
    SELECT '+799900002'||lpad(n::text,2,'0'),split_part(full_name,' ',1),split_part(full_name,' ',2)
    FROM unnest($1::text[]) WITH ORDINALITY AS p(full_name,n)
    ON CONFLICT (phone_e164) DO NOTHING`,
    [people],
  )
  const samples = []
  for (let offset = -7; offset <= 6; offset++) {
    const index = offset + 7
    const hours = [9 + (index % 3), 13 + ((index * 2) % 3), 17 + (index % 4)]
    for (const [j, hour] of hours.entries()) {
      if (offset === 1 && hour === (group ? 10 : 15)) continue
      const count = group ? ((index + j * 2) % 5) + 1 : 1
      const cancelled = (index + j * 3) % 8 === 0
      samples.push({
        offset_days: offset,
        hour,
        first_person: (index * 3 + j * 5) % people.length,
        total: cancelled ? 0 : count,
        withdrawn: cancelled || (group && index === 7 && j === 1),
      })
    }
  }
  await db.query(
    `WITH fixtures AS (
    SELECT s.id,s.timezone,s.booking_format,s.max_participants,f.*,
      (((now() AT TIME ZONE s.timezone)::date+offset_days)+make_interval(hours=>hour)) AT TIME ZONE s.timezone AS start
    FROM schedules s CROSS JOIN jsonb_to_recordset($2::jsonb)
      f(offset_days int,hour int,first_person int,total int,withdrawn boolean) WHERE s.id=$1
  ), slots AS (
    INSERT INTO slot_instances(schedule_id,starts_at,ends_at,capacity,booked_count)
    SELECT id,start,start+interval '1 hour',max_participants,total FROM fixtures
    RETURNING id,starts_at
  )
  INSERT INTO bookings(slot_instance_id,client_user_id,client_first_name,client_last_name,client_phone_e164,
    booking_format,timezone,status,created_at,cancelled_at)
  SELECT i.id,u.id,u.first_name,u.last_name,u.phone_e164,f.booking_format,f.timezone,
    CASE WHEN n=f.total THEN 'cancelled' ELSE 'confirmed' END,
    least(i.starts_at,now())-interval '2 days',
    CASE WHEN n=f.total THEN least(i.starts_at,now())-interval '1 day' END
  FROM slots i JOIN fixtures f ON i.starts_at=f.start
  CROSS JOIN LATERAL generate_series(0,f.total-1+f.withdrawn::int) n
  JOIN users u ON u.phone_e164='+799900002'||lpad((((f.first_person+n)%$3)+1)::text,2,'0')`,
    [id, JSON.stringify(samples), people.length],
  )
}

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
      await seedDiary(db, calendar.id, group)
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
