import type { FastifyInstance, FastifyRequest } from 'fastify'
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

type CalendarRow = {
  id: string
  business: string
  max_participants: number
  webhook_url: string
  booking_format: string
  timezone: string
}
type Instance = { id: string; starts_at: Date; ends_at: Date; booked_count: number }
const bookingId = z.object({ id: z.uuid() })
const expected = z.object({ expectedStartsAt: input.shape.startsAt.optional() })
const adminInput = input.omit({ code: true }).strict()

async function reserve(db: PoolClient, s: CalendarRow, startsAt: string): Promise<Instance> {
  const args = [s.id, startsAt, s.max_participants]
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

  return i
}

async function notify(
  db: PoolClient,
  s: CalendarRow,
  i: Instance,
  booking: {
    id: string
    firstName: string
    lastName: string
    phone: string
    format: string
    zone: string
  },
  type: 'booking.created' | 'booking.cancelled' | 'booking.rescheduled',
  timestamp: Date,
  adminChange?: { previous?: Date; previousZone?: string },
) {
  const event = {
    id: 'evt_' + randomUUID(),
    type,
    timestamp,
    data: {
      booking_id: booking.id,
      business_name: s.business,
      booking_format: booking.format,
      starts_at: i.starts_at,
      ends_at: i.ends_at,
      previous_starts_at: adminChange?.previous,
      timezone: booking.zone,
      capacity: s.max_participants,
      booked_count: i.booked_count,
      client: { first_name: booking.firstName, last_name: booking.lastName, phone_e164: booking.phone },
      status: type === 'booking.cancelled' ? 'cancelled' : 'confirmed',
    },
  }
  await db.query('INSERT INTO outbox_events(id,target_url,payload) VALUES($1,$2,$3)', [
    event.id,
    s.webhook_url,
    event,
  ])
  if (adminChange) {
    await db.query(
      `INSERT INTO client_notifications(event_id,booking_id,kind,starts_at,timezone,previous_starts_at,previous_timezone)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        event.id,
        booking.id,
        type,
        i.starts_at,
        booking.zone,
        adminChange.previous,
        adminChange.previousZone,
      ],
    )
  }
}

export async function book(db: PoolClient, data: z.infer<typeof input>, key?: string, owner?: string) {
  const profile = await user(db, data)
  if (key !== undefined) {
    // Admin and client submissions use separate namespaces. The receipt always
    // refers to the first start time even after multiple reschedules.
    const actor = owner ?? profile.id
    await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [actor])
    const match = owner
      ? 'b.created_by_admin=$1 AND b.admin_key=$2'
      : 'b.client_user_id=$1 AND b.idempotency_key=$2'
    const {
      rows: [previous],
    } = await db.query(
      `SELECT b.id, (s.public_slug=$3 AND coalesce(b.initial_starts_at,i.starts_at)=$4::timestamptz
        AND b.client_first_name=$5 AND b.client_last_name=$6 AND b.client_user_id=$7) AS matches
       FROM bookings b JOIN slot_instances i ON i.id=b.slot_instance_id
       JOIN schedules s ON s.id=i.schedule_id WHERE ${match}`,
      [actor, key, data.scheduleSlug, data.startsAt, data.firstName, data.lastName, profile.id],
    )
    if (previous) {
      if (!previous.matches)
        throw new Problem(409, 'Этот Idempotency-Key уже использован для другой записи')
      return { profile, id: previous.id, replayed: true }
    }
  }
  const {
    rows: [s],
  } = await db.query(
    calendarSql + ' WHERE s.public_slug=$1 AND ($2::uuid IS NULL OR t.owner_user_id=$2) FOR SHARE OF s',
    [data.scheduleSlug, owner],
  )
  if (!s)
    throw owner
      ? new Problem(403, 'Вы можете добавлять записи только в свой календарь')
      : new Problem(404, 'Календарь не найден')
  const i = await reserve(db, s, data.startsAt)
  const {
    rows: [booking],
  } = await db.query(
    `INSERT INTO bookings(slot_instance_id,client_user_id,
     client_first_name,client_last_name,client_phone_e164,booking_format,timezone,idempotency_key,created_by_admin,admin_key)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id,created_at`,
    [
      i.id,
      profile.id,
      data.firstName,
      data.lastName,
      data.phone,
      s.booking_format,
      s.timezone,
      owner ? null : key,
      owner,
      owner ? key : null,
    ],
  )
  if (!booking)
    throw new Problem(409, owner ? 'Клиент уже записан на это время' : 'Вы уже записаны на это время')
  await notify(
    db,
    s,
    i,
    {
      id: booking.id,
      firstName: data.firstName,
      lastName: data.lastName,
      phone: data.phone,
      format: s.booking_format,
      zone: s.timezone,
    },
    'booking.created',
    booking.created_at,
    owner ? {} : undefined,
  )
  return { profile, id: booking.id, replayed: false }
}

type Change = {
  actor: string
  id: string
  asAdmin: boolean
  expectedStartsAt?: string
  startsAt?: string
}
async function changeBooking(
  db: PoolClient,
  { actor, id, asAdmin, expectedStartsAt, startsAt }: Change,
) {
  // A move takes the schedule exclusively before either slot. This serializes
  // inverse moves and excludes edits, new reservations and concurrent cancels.
  const {
    rows: [s],
  } = await db.query(
    calendarSql +
      ` JOIN slot_instances orig ON orig.schedule_id=s.id
     JOIN bookings old ON old.slot_instance_id=orig.id WHERE old.id=$1 AND ` +
      (asAdmin ? 't.owner_user_id=$2' : 'old.client_user_id=$2') +
      (startsAt ? ' FOR UPDATE OF s' : ' FOR SHARE OF s'),
    [id, actor],
  )
  if (!s) {
    if (asAdmin || !(await db.query('SELECT 1 FROM bookings WHERE id=$1', [id])).rowCount)
      throw new Problem(404, 'Запись не найдена')
    throw new Problem(403, 'Нельзя отменить чужую запись')
  }
  // Re-read after the schedule lock: the booking may have moved while waiting.
  const {
    rows: [source],
  } = await db.query(
    `SELECT i.* FROM bookings b JOIN slot_instances i ON i.id=b.slot_instance_id
     WHERE b.id=$1 AND i.schedule_id=$2 FOR UPDATE OF i`,
    [id, s.id],
  )
  const {
    rows: [current],
  } = await db.query(
    'SELECT *, $2::timestamptz>clock_timestamp() AS future FROM bookings WHERE id=$1 FOR UPDATE',
    [id, source.starts_at],
  )
  if (current.status === 'cancelled') {
    if (startsAt) throw new Problem(409, 'Запись уже отменена')
    return { status: 'cancelled' }
  }
  if (!current.future) throw new Problem(409, 'Запись уже началась')
  if (expectedStartsAt && Date.parse(expectedStartsAt) !== source.starts_at.getTime())
    throw new Problem(409, 'Время записи уже изменилось. Откройте её заново.')
  const person = {
    id,
    firstName: current.client_first_name,
    lastName: current.client_last_name,
    phone: current.client_phone_e164,
  }
  let target: Instance | undefined
  if (startsAt) {
    if (Date.parse(startsAt) === source.starts_at.getTime())
      throw new Problem(409, 'Выберите другое время')
    target = await reserve(db, s, startsAt)
    if (
      (
        await db.query(
          "SELECT 1 FROM bookings WHERE slot_instance_id=$1 AND client_user_id=$2 AND status='confirmed'",
          [target.id, current.client_user_id],
        )
      ).rowCount
    )
      throw new Problem(409, 'Клиент уже записан на это время')
  }
  const {
    rows: [released],
  } = await db.query(
    `UPDATE slot_instances SET booked_count=booked_count-1,capacity=greatest(booked_count-1,$2)
      WHERE id=$1 AND starts_at>clock_timestamp() RETURNING *`,
    [source.id, s.max_participants],
  )
  if (!released) throw new Problem(409, 'Запись уже началась')
  if (target) {
    const {
      rows: [changed],
    } = await db.query(
      `UPDATE bookings SET slot_instance_id=$2,booking_format=$3,timezone=$4,
       initial_starts_at=coalesce(initial_starts_at,$5::timestamptz),previous_starts_at=$5,moved_at=clock_timestamp()
       WHERE id=$1 AND $6::timestamptz>clock_timestamp() RETURNING moved_at`,
      [id, target.id, s.booking_format, s.timezone, source.starts_at, target.starts_at],
    )
    if (!changed) throw new Problem(409, 'Новое время уже прошло')
    await notify(
      db,
      s,
      target,
      { ...person, format: s.booking_format, zone: s.timezone },
      'booking.rescheduled',
      changed.moved_at,
      { previous: source.starts_at, previousZone: current.timezone },
    )
    return { id, status: 'confirmed', startsAt: target.starts_at }
  }
  const {
    rows: [cancelled],
  } = await db.query(
    "UPDATE bookings SET status='cancelled',cancelled_at=clock_timestamp() WHERE id=$1 RETURNING cancelled_at",
    [id],
  )
  if (asAdmin)
    await notify(
      db,
      s,
      released,
      { ...person, format: current.booking_format, zone: current.timezone },
      'booking.cancelled',
      cancelled.cancelled_at,
      {},
    )
  return { status: 'cancelled' }
}

function requestKey(req: FastifyRequest) {
  const key = req.headers['idempotency-key']
  if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key))) {
    throw new Problem(
      422,
      'Idempotency-Key должен содержать от 1 до 128 символов A–Z, a–z, 0–9, точки, дефиса, двоеточия или подчёркивания',
    )
  }

  return key
}

export function bookingRoutes(app: FastifyInstance, pool: Pool, otp: OtpProvider) {
  app.post('/api/v1/bookings', async (req, reply) => {
    const data = input.parse(req.body)
    if (session(req)?.phone !== data.phone) otp.verify(data.phone, data.code ?? '')
    const key = requestKey(req)
    const result = await tx(pool, (db) => book(db, data, key))
    if (key !== undefined) reply.header('Idempotency-Replayed', String(result.replayed))
    login(reply, result.profile)
    return reply.code(201).send({ id: result.id, status: 'confirmed' })
  })
  app.post('/api/v1/admin/bookings', async (req, reply) => {
    const owner = identity(req),
      data = adminInput.parse(req.body),
      key = requestKey(req)
    const result = await tx(pool, (db) => book(db, data, key, owner))
    if (key !== undefined) reply.header('Idempotency-Replayed', String(result.replayed))
    return reply.code(201).send({ id: result.id, status: 'confirmed' })
  })
  app.get('/api/v1/client/bookings', (req) => listBookings(pool, identity(req)))
  for (const role of ['client', 'admin']) {
    app.post('/api/v1/' + role + '/bookings/:id/cancel', (req) => {
      const actor = identity(req),
        { id } = bookingId.parse(req.params)
      const { expectedStartsAt } = expected.parse(req.body ?? {})
      return tx(pool, (db) =>
        changeBooking(db, { actor, id, expectedStartsAt, asAdmin: role === 'admin' }),
      )
    })
  }
  app.post('/api/v1/admin/bookings/:id/reschedule', (req) => {
    const actor = identity(req),
      { id } = bookingId.parse(req.params)
    const { startsAt, expectedStartsAt } = expected
      .extend({ startsAt: input.shape.startsAt, expectedStartsAt: input.shape.startsAt })
      .strict()
      .parse(req.body)
    return tx(pool, (db) => changeBooking(db, { actor, id, asAdmin: true, expectedStartsAt, startsAt }))
  })
}
