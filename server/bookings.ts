import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { identity, login, name, phone, session, user, type OtpProvider } from './auth.ts'
import { calendarSql } from './calendar.ts'
import { listBookings } from './records.ts'
import { Problem, tx } from './db.ts'

const input = z.object({
  scheduleSlug: z.string().min(1),
  startsAt: z.iso.datetime({ offset: true }),
  phone,
  firstName: name,
  lastName: name,
  code: z.string().optional(),
})
const full = () => new Problem(409, 'Свободных мест больше нет. Выберите другое время.')

export async function book(db: PoolClient, data: z.infer<typeof input>, key?: string) {
  const profile = await user(db, data)
  if (key !== undefined) {
    // Serialize only this client's keyed submissions. Read the committed receipt
    // in the following statement, before checking if the slot is still open.
    await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [profile.id])
    const {
      rows: [previous],
    } = await db.query(
      `SELECT b.id, (s.public_slug=$3 AND i.starts_at=$4::timestamptz
         AND b.client_first_name=$5 AND b.client_last_name=$6) AS matches
       FROM bookings b JOIN slot_instances i ON i.id=b.slot_instance_id
       JOIN schedules s ON s.id=i.schedule_id
       WHERE b.client_user_id=$1 AND b.idempotency_key=$2`,
      [profile.id, key, data.scheduleSlug, data.startsAt, data.firstName, data.lastName],
    )
    if (previous) {
      if (!previous.matches)
        throw new Problem(409, 'Этот Idempotency-Key уже использован для другой записи')
      return { profile, id: previous.id, replayed: true }
    }
  }
  // Shared schedule lock permits parallel reservations, but excludes rule changes.
  const {
    rows: [s],
  } = await db.query(calendarSql + ' WHERE s.public_slug=$1 FOR SHARE OF s', [data.scheduleSlug])
  if (!s) throw new Problem(404, 'Календарь не найден')
  const args = [s.id, data.startsAt, s.max_participants]
  const {
    rows: [slot],
  } = await db.query(
    `SELECT free FROM calendar_grid($1)
    WHERE starts_at=$2::timestamptz`,
    args.slice(0, 2),
  )
  if (!slot) throw new Problem(422, 'Время вне расписания или уже прошло')
  if (!slot.free) throw full()
  await db.query(
    `INSERT INTO slot_instances(schedule_id,starts_at,ends_at,capacity)
    VALUES($1,$2::timestamptz,$2::timestamptz+interval '60 minutes',$3)
    ON CONFLICT(schedule_id,starts_at) DO NOTHING`,
    args,
  )
  const {
    rows: [i],
  } = await db.query(
    `UPDATE slot_instances SET booked_count=booked_count+1,capacity=$3
    WHERE schedule_id=$1 AND starts_at=$2 AND booked_count<$3 AND starts_at>clock_timestamp()
    RETURNING *`,
    args,
  )
  if (!i) throw full()
  // Recheck the database clock after a possible wait for the row lock.
  const current = await db.query('SELECT clock_timestamp() < $1::timestamptz AS future', [i.starts_at])
  if (!current.rows[0].future) throw new Problem(422, 'Время уже прошло')
  const {
    rows: [booking],
  } = await db.query(
    `INSERT INTO bookings(slot_instance_id,client_user_id,
    client_first_name,client_last_name,client_phone_e164,booking_format,timezone,idempotency_key)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id,created_at`,
    [i.id, profile.id, data.firstName, data.lastName, data.phone, s.booking_format, s.timezone, key],
  )
  if (!booking) throw new Problem(409, 'Вы уже записаны на это время')
  const event = {
    id: 'evt_' + randomUUID(),
    type: 'booking.created',
    timestamp: booking.created_at,
    data: {
      booking_id: booking.id,
      business_name: s.business,
      booking_format: s.booking_format,
      starts_at: i.starts_at,
      ends_at: i.ends_at,
      timezone: s.timezone,
      capacity: s.max_participants,
      booked_count: i.booked_count,
      client: { first_name: data.firstName, last_name: data.lastName, phone_e164: data.phone },
      status: 'confirmed',
    },
  }
  await db.query('INSERT INTO outbox_events(id,target_url,payload) VALUES($1,$2,$3)', [
    event.id,
    s.webhook_url,
    event,
  ])
  return { profile, id: booking.id, replayed: false }
}

async function cancel(db: PoolClient, actor: string, id: string) {
  // Lock the slot before the booking, matching the order used by book().
  const {
    rows: [row],
  } = await db.query(
    `SELECT i.id,b.client_user_id FROM bookings b
    JOIN slot_instances i ON i.id=b.slot_instance_id WHERE b.id=$1 FOR UPDATE OF i`,
    [id],
  )
  if (!row) throw new Problem(404, 'Запись не найдена')
  if (row.client_user_id !== actor) throw new Problem(403, 'Нельзя отменить чужую запись')
  const {
    rows: [state],
  } = await db.query(
    `SELECT status,starts_at>clock_timestamp() AS future
    FROM bookings JOIN slot_instances ON slot_instances.id=slot_instance_id WHERE bookings.id=$1`,
    [id],
  )
  if (state.status === 'cancelled') return { status: 'cancelled' }
  if (!state.future) throw new Problem(409, 'Запись уже началась')
  await db.query("UPDATE bookings SET status='cancelled',cancelled_at=now() WHERE id=$1", [id])
  await db.query(
    `UPDATE slot_instances i SET booked_count=booked_count-1,
    capacity=greatest(booked_count-1,s.max_participants)
    FROM schedules s WHERE i.schedule_id=s.id AND i.id=$1`,
    [row.id],
  )
  return { status: 'cancelled' }
}

export function bookingRoutes(app: FastifyInstance, pool: Pool, otp: OtpProvider) {
  app.post('/api/v1/bookings', async (req, reply) => {
    const data = input.parse(req.body)
    if (session(req)?.phone !== data.phone) otp.verify(data.phone, data.code ?? '')
    const key = req.headers['idempotency-key']
    if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key))) {
      throw new Problem(
        422,
        'Idempotency-Key должен содержать от 1 до 128 символов A–Z, a–z, 0–9, точки, дефиса, двоеточия или подчёркивания',
      )
    }
    const result = await tx(pool, (db) => book(db, data, key))
    if (key !== undefined) reply.header('Idempotency-Replayed', String(result.replayed))
    login(reply, result.profile)
    return reply.code(201).send({ id: result.id, status: 'confirmed' })
  })
  app.get('/api/v1/client/bookings', (req) => listBookings(pool, identity(req)))
  app.post('/api/v1/client/bookings/:id/cancel', (req) => {
    const actor = identity(req),
      { id } = z.object({ id: z.uuid() }).parse(req.params)
    return tx(pool, (db) => cancel(db, actor, id))
  })
}
