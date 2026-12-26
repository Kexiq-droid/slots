import { beforeAll, afterAll, expect, it } from 'vitest'
import { database, sandbox, tx } from '../server/db.ts'
import { makeApp } from '../server/app.ts'
import { daily, seed } from '../server/demo.ts'
import { deliver } from '../server/webhooks.ts'
import { book } from '../server/bookings.ts'
import { randomUUID } from 'node:crypto'
import { preview } from '../server/preview.ts'

const root = database()
let temp: Awaited<ReturnType<typeof sandbox>>, app: Awaited<ReturnType<typeof makeApp>>, base: string
beforeAll(async () => {
  temp = await sandbox(root)
  await seed(temp.pool)
  app = await makeApp(temp.pool)
  base = await app.listen({ port: 0, host: '127.0.0.1' })
})
afterAll(async () => {
  await app?.close()
  await temp?.close()
  await root.end()
})

function request(url: string, payload?: object, cookie = '', method?: 'GET' | 'POST' | 'PUT' | 'PATCH') {
  return app.inject({
    url: '/api/v1' + url,
    method: method ?? (payload ? 'POST' : 'GET'),
    payload,
    headers: { cookie },
  })
}
const profile = (n: number) => ({
  phone: '+7999010' + String(n).padStart(4, '0'),
  firstName: 'Иван',
  lastName: 'Тестов',
  code: '0000',
})
const session = (res: { headers: Record<string, unknown> }) =>
  String(res.headers['set-cookie']).split(';')[0]
const settings = (n: number) => ({
  timezone: 'Europe/Moscow',
  bookingFormat: n > 1 ? 'group' : 'individual',
  maxParticipants: n,
  rules: daily,
})
async function setup(id: number, capacity: number) {
  const reg = await request('/auth/admin/register', { ...profile(id), businessName: 'Календарь ' + id })
  expect(reg.statusCode, reg.body).toBe(201)
  const admin = session(reg),
    slug = reg.json().slug
  const save = (n: number) => request('/admin/schedule', settings(n), admin, 'PUT')
  expect((await save(capacity)).statusCode).toBe(200)
  const read = async () =>
    Object.values<{ startsAt: string; free: number }[]>(
      (await request('/public/calendars/' + slug)).json().days,
    ).flat()
  const startsAt = (await read())[15].startsAt
  const data = (client: number) => ({ ...profile(client), scheduleSlug: slug, startsAt })
  const reserve = (client: number) => request('/bookings', data(client))
  const state = async () =>
    (
      await temp.pool.query(
        `SELECT i.booked_count,
    (SELECT count(*)::int FROM bookings b WHERE b.slot_instance_id=i.id AND b.status='confirmed') AS n,
    (SELECT count(*)::int FROM outbox_events WHERE payload->'data'->>'business_name'=$2) AS events
    FROM slot_instances i JOIN schedules s ON s.id=i.schedule_id WHERE public_slug=$1`,
        [slug, 'Календарь ' + id],
      )
    ).rows[0]
  return { slug, save, read, startsAt, data, reserve, state, admin }
}

it.each([
  [1, 20],
  [3, 12],
])('атомарно распределяет %i мест при %i запросах', async (capacity, total) => {
  const cal = await setup(capacity, capacity)
  const results = await Promise.all(Array.from({ length: total }, (_, i) => cal.reserve(100 + i)))
  const codes = results.map((r) => r.statusCode)
  expect(codes.filter((c) => c === 201)).toHaveLength(capacity)
  expect(codes.filter((c) => c === 409)).toHaveLength(total - capacity)
  expect(await cal.state()).toEqual({ booked_count: capacity, n: capacity, events: capacity })
})
it('дубли одного клиента не расходуют свободные места и не создают событий', async () => {
  const cal = await setup(4, 5)
  const codes = (await Promise.all([cal.reserve(300), cal.reserve(300)])).map((r) => r.statusCode)
  expect(codes.sort()).toEqual([201, 409])
  expect(await cal.state()).toEqual({ booked_count: 1, n: 1, events: 1 })
})
it('снижает лимит 5 → 3 и сохраняет брони при удалении рабочего дня', async () => {
  const cal = await setup(5, 5)
  const booked = await Promise.all([301, 302, 303, 304].map(cal.reserve))
  const cancel = (i: number) =>
    request('/client/bookings/' + booked[i].json().id + '/cancel', {}, session(booked[i]))
  const free = async () => (await cal.read()).find((t) => t.startsAt === cal.startsAt)?.free
  expect((await cal.save(3)).statusCode).toBe(200)
  expect(await free()).toBe(0)
  expect((await cal.reserve(305)).statusCode).toBe(409)
  await cancel(0)
  expect(await free()).toBe(0)
  await cancel(1)
  expect(await free()).toBe(1)
  expect(
    (await Promise.all([cal.reserve(306), cal.reserve(307)])).map((r) => r.statusCode).sort(),
  ).toEqual([201, 409])
  expect(await cal.state()).toEqual({ booked_count: 3, n: 3, events: 5 })
  const graph = { ...settings(1), rules: daily.map((r) => ({ ...r, startHour: 1, endHour: 2 })) }
  expect((await request('/admin/schedule', graph, cal.admin, 'PUT')).statusCode).toBe(200)
  expect(await free()).toBeUndefined()
  expect((await cal.reserve(308)).statusCode).toBe(422)
  const mine = await request('/client/bookings', undefined, session(booked[2]))
  expect(mine.json()[0].bookingFormat).toBe('group')
  expect((await cancel(2)).statusCode).toBe(200)
})
it('полный календарь возвращает только свои записи, включая историю, отмены и размер группы', async () => {
  const url = '/admin/schedule?scope=all'
  const login = async (n: number) =>
    session(await request('/auth/client/verify', { phone: '+7999000000' + n, code: '0000' }))
  const owner = await login(1)
  expect((await request(url)).statusCode).toBe(401)
  expect((await request(url, undefined, await login(3))).statusCode).toBe(403)
  expect((await request('/admin/schedule?scope=nope', undefined, owner)).statusCode).toBe(422)
  const { bookings } = (await request(url + '&slug=anna', undefined, owner)).json()
  expect(bookings.length).toBeGreaterThan(20)
  type Row = {
    slug: string
    cancelledAt: string | null
    status: string
    startsAt: string
    bookedCount: number
    capacity: number
  }
  expect(bookings.every((b: Row) => b.slug === 'balance' && b.capacity === 5)).toBe(true)
  expect(bookings.some((b: Row) => b.status === 'cancelled' && b.cancelledAt)).toBe(true)
  expect(bookings.some((b: Row) => Date.parse(b.startsAt) < Date.now())).toBe(true)
  const group = bookings.find((b: Row) => b.bookedCount === 5)
  expect(
    bookings.filter((b: Row) => b.startsAt === group.startsAt && b.status === 'confirmed'),
  ).toHaveLength(5)
  const upcoming = (await request('/admin/schedule', undefined, owner)).json().bookings
  expect(
    upcoming.every((b: Row) => b.status === 'confirmed' && Date.parse(b.startsAt) > Date.now()),
  ).toBe(true)
  const other = (await request(url, undefined, await login(2))).json().bookings
  expect(other.every((b: Row) => b.slug === 'anna' && b.capacity === 1)).toBe(true)
})
it('один телефон, два календаря, доступ, двойная отмена и повторная бронь', async () => {
  const login = await request('/auth/client/verify', { phone: '8 (999) 000-00-03', code: '0000' })
  const client = session(login)
  const all = await request('/client/bookings', undefined, client)
  expect(all.json()).toHaveLength(2)
  const item = all.json().find((i: { slug: string }) => i.slug === 'anna')
  const url = '/client/bookings/' + item.id + '/cancel'
  expect((await request(url, {})).statusCode).toBe(401)
  const other = session(await request('/auth/client/verify', { phone: '79990000001', code: '0000' }))
  expect((await request(url, {}, other)).statusCode).toBe(403)
  expect((await request('/client/bookings/' + randomUUID() + '/cancel', {}, client)).statusCode).toBe(
    404,
  )
  const cancelled = await Promise.all([request(url, {}, client), request(url, {}, client)])
  expect(cancelled.map((x) => x.statusCode)).toEqual([200, 200])
  const data = {
    firstName: 'Анна',
    lastName: 'Смирнова',
    phone: '79990000003',
    startsAt: item.startsAt,
    scheduleSlug: item.slug,
  }
  expect((await request('/bookings', { ...data, phone: profile(77).phone }, client)).statusCode).toBe(
    401,
  )
  expect((await request('/bookings', data, client)).statusCode).toBe(201)
  const admin = await request('/auth/admin/register', { ...profile(7), phone: '79990000003' })
  expect(admin.statusCode).toBe(201)
  expect((await request('/client/bookings', undefined, session(admin))).json()).toHaveLength(3)
  expect(
    (await request('/auth/admin/register', { phone: '79990000003', code: '0000' })).json().slug,
  ).toBe(admin.json().slug)
})
it('сервер отклоняет прошлое, время вне сетки, горизонт и отмену начавшейся записи', async () => {
  const cal = await setup(8, 1)
  for (const ms of [
    Date.now() - 3600000,
    Date.parse(cal.startsAt) + 60000,
    Date.parse(cal.startsAt) + 15 * 86400000,
  ]) {
    const res = await request('/bookings', { ...cal.data(401), startsAt: new Date(ms).toISOString() })
    expect(res.statusCode).toBe(422)
  }
  const r = await cal.reserve(401)
  await temp.pool.query(
    `UPDATE slot_instances SET starts_at=now()-interval '10 min',ends_at=now()+interval '50 min'
    WHERE id=(SELECT slot_instance_id FROM bookings WHERE id=$1)`,
    [r.json().id],
  )
  expect((await request('/client/bookings/' + r.json().id + '/cancel', {}, session(r))).statusCode).toBe(
    409,
  )
  expect((await cal.state()).booked_count).toBe(1)
})
it('откат транзакции не оставляет ни слота, ни события', async () => {
  const cal = await setup(9, 1)
  await expect(
    tx(temp.pool, async (db) => {
      await book(db, cal.data(504))
      throw Error('откат')
    }),
  ).rejects.toThrow('откат')
  expect(await cal.state()).toBeUndefined()
  expect(
    (
      await temp.pool.query(
        "SELECT FROM outbox_events WHERE payload->'data'->>'business_name'='Календарь 9'",
      )
    ).rowCount,
  ).toBe(0)
})
it('проверяет подпись и доставляет тот же webhook после ответа 500', async () => {
  const path = '/mock-webhook-receiver'
  expect((await request(path, {})).statusCode).toBe(401)
  while (await deliver(temp.pool, base)) {
    /* deliver earlier events */
  }
  await request(path + '/config', { failing: true }, '', 'PATCH')
  const cal = await setup(10, 1)
  expect((await cal.reserve(501)).statusCode).toBe(201)
  expect(await deliver(temp.pool, base)).toBe(1)
  const last = async () => (await request(path + '/logs')).json().logs[0]
  const failed = await last()
  expect(failed).toMatchObject({ status: 500, valid: true })
  await request(path + '/config', { failing: false }, '', 'PATCH')
  await temp.pool.query('UPDATE outbox_events SET next_attempt_at=now() WHERE id=$1', [failed.webhookId])
  await Promise.all([deliver(temp.pool, base), deliver(temp.pool, base)])
  expect(await last()).toMatchObject({
    status: 200,
    valid: true,
    webhookId: failed.webhookId,
    body: failed.body,
  })
  expect(
    (await temp.pool.query('SELECT status,attempts FROM outbox_events WHERE id=$1', [failed.webhookId]))
      .rows[0],
  ).toEqual({ status: 'sent', attempts: 2 })
})
it('демонстрация последнего места изолирована', async () => {
  const count = async () => (await temp.pool.query('SELECT count(*) FROM bookings')).rows[0].count
  const before = await count()
  const result = (await request('/demo/race', {})).json()
  expect(result).toMatchObject({ booked: 1, confirmed: 1, events: 1 })
  expect(result.results.filter((r: { status: number }) => r.status === 409)).toHaveLength(19)
  expect(await count()).toBe(before)
})

it('после смены часового пояса хранит исходное время и закрывает пересекающиеся слоты', async () => {
  const cal = await setup(11, 1)
  const res = await cal.reserve(601)
  const change = {
    ...settings(1),
    timezone: 'Asia/Kolkata',
    rules: daily.map((d) => ({ ...d, startHour: 0, endHour: 24 })),
  }
  expect((await request('/admin/schedule', change, cal.admin, 'PUT')).statusCode).toBe(200)
  const overlap = (await cal.read()).filter(
    (s) => Math.abs(Date.parse(s.startsAt) - Date.parse(cal.startsAt)) === 1800000,
  )
  expect(overlap).toHaveLength(2)
  expect(overlap.every((s) => s.free === 0)).toBe(true)
  const mine = await request('/client/bookings', undefined, session(res))
  expect(mine.json()[0]).toMatchObject({ startsAt: cal.startsAt, timezone: 'Europe/Moscow' })
  expect(
    (await request('/bookings', { ...cal.data(602), startsAt: overlap[0].startsAt })).statusCode,
  ).toBe(409)
  await request('/client/bookings/' + res.json().id + '/cancel', {}, session(res))
  expect(
    (await request('/bookings', { ...cal.data(602), startsAt: overlap[0].startsAt })).statusCode,
  ).toBe(201)
})

it('разграничивает доступ, ограничивает попытки и не принимает произвольный адрес доставки', async () => {
  const cal = await setup(12, 1)
  const client = session(await cal.reserve(701))
  expect((await request('/admin/schedule', undefined, client)).statusCode).toBe(403)
  expect((await request('/admin/schedule', settings(3), client, 'PUT')).statusCode).toBe(403)
  expect(
    (
      await request(
        '/admin/schedule',
        { ...settings(1), webhookUrl: 'http://example.org/' },
        cal.admin,
        'PUT',
      )
    ).statusCode,
  ).toBe(422)
  const external = await app.inject({
    url: '/api/v1/mock-webhook-receiver/logs',
    headers: { host: 'example.org' },
  })
  expect(external.statusCode).toBe(403)
  for (let n = 0; n < 5; n++)
    expect((await request('/auth/client/verify', { ...profile(702), code: '0001' })).statusCode).toBe(
      401,
    )
  expect((await request('/auth/client/verify', profile(702))).statusCode).toBe(429)
})

it('сохраняет постоянную ссылку, рабочие часы и границы периода', async () => {
  const cal = await setup(13, 1)
  const edit = { ...settings(1), rules: daily.map((d) => ({ ...d, endHour: 18 })) }
  const saved = await request('/admin/schedule', edit, cal.admin, 'PUT')
  expect(saved.json().slug).toBe(cal.slug)
  const url = '/public/calendars/' + cal.slug
  const { days } = (await request(url)).json()
  expect(Object.keys(days)).toHaveLength(14)
  const date = Object.keys(days)[3]
  const range = (await request(url + '?from=' + date + '&to=' + date)).json().days
  expect(Object.keys(range)).toEqual([date])
  expect(range[date]).toHaveLength(9)
  expect(range[date][8].startsAt).toBe(date + 'T14:00:00.000Z')
  expect(
    (await request('/admin/schedule', { ...edit, timezone: 'Mars/Olympus' }, cal.admin, 'PUT'))
      .statusCode,
  ).toBe(422)
})

it('одинаковый ключ на 12 параллельных запросах создаёт один чек, одну бронь и одно событие', async () => {
  const cal = await setup(14, 3)
  const data = cal.data(820)
  const send = (payload: object, key = 'same-key') =>
    app.inject({ method: 'POST', url: '/api/v1/bookings', payload, headers: { 'idempotency-key': key } })
  const responses = await Promise.all(Array.from({ length: 12 }, () => send(data)))
  expect(responses.map((r) => r.statusCode)).toEqual(Array(12).fill(201))
  expect(new Set(responses.map((r) => r.body)).size).toBe(1)
  expect(responses.filter((r) => r.headers['idempotency-replayed'] === 'true')).toHaveLength(11)
  expect(await cal.state()).toEqual({ booked_count: 1, n: 1, events: 1 })
  expect((await send({ ...data, phone: '8' + data.phone.slice(2) })).body).toBe(responses[0].body)
  expect((await send({ ...data, firstName: 'Павел' })).statusCode).toBe(409)
  expect((await send({ ...data, code: '1234' })).statusCode).toBe(401)
  expect((await send(data, 'bad key')).statusCode).toBe(422)
  expect((await send(data, 'a'.repeat(129))).statusCode).toBe(422)
  const other = await send(cal.data(821))
  expect(other.statusCode).toBe(201)
  expect(other.json().id).not.toBe(responses[0].json().id)
  await request('/client/bookings/' + responses[0].json().id + '/cancel', {}, session(responses[0]))
  expect((await send(data)).body).toBe(responses[0].body)
  expect(await cal.state()).toEqual({ booked_count: 1, n: 1, events: 2 })
  expect((await send(data, 'next-key')).statusCode).toBe(201)
  expect(await cal.state()).toEqual({ booked_count: 2, n: 2, events: 3 })
})

it('ошибка до коммита не расходует ключ, повтор с новыми данными допустим', async () => {
  const cal = await setup(15, 1)
  const send = (payload: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/bookings',
      payload,
      headers: { 'idempotency-key': 'after-rollback' },
    })
  expect((await send({ ...cal.data(822), startsAt: '2020-01-01T10:00:00Z' })).statusCode).toBe(422)
  expect((await send(cal.data(822))).statusCode).toBe(201)
})

it('администратор создаёт, переносит и отменяет одну запись без смены сессии и повторных событий', async () => {
  const c = await setup(51, 3),
    foreign = await setup(52, 1)
  const { code, ...body } = c.data(901)
  const add = (payload: object = body) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/admin/bookings',
      payload,
      headers: { cookie: c.admin, 'idempotency-key': 'reception-1' },
    })
  expect((await request('/admin/bookings', body)).statusCode).toBe(401)
  expect((await request('/admin/bookings', body, foreign.admin)).statusCode).toBe(403)
  const first = await add()
  expect(first.statusCode, first.body).toBe(201)
  expect(first.headers['set-cookie']).toBeUndefined()
  const id = first.json().id
  const api = '/admin/bookings/' + id
  const startsAt = (await c.read())[16].startsAt
  const move = { startsAt, expectedStartsAt: c.startsAt }
  const client = session(await request('/auth/client/verify', { phone: body.phone, code }))
  expect((await request('/admin/bookings', body, client)).statusCode).toBe(403)
  for (const other of [foreign.admin, client]) {
    expect((await request(api + '/cancel', {}, other)).statusCode).toBe(404)
    expect((await request(api + '/reschedule', move, other)).statusCode).toBe(404)
  }
  const result = await request(api + '/reschedule', move, c.admin)
  expect(result.statusCode, result.body).toBe(200)
  expect(result.json()).toMatchObject({ id, startsAt })
  const replay = await add()
  expect(replay.body).toBe(first.body)
  expect(replay.headers['idempotency-replayed']).toBe('true')
  expect((await add({ ...body, startsAt })).statusCode).toBe(409)
  const mine = async () => (await request('/client/bookings', undefined, client)).json()
  expect(await mine()).toMatchObject([
    { id, startsAt, previousStartsAt: c.startsAt, status: 'confirmed' },
  ])
  const free = async () => (await c.read()).slice(15, 17).map((s) => s.free)
  expect(await free()).toEqual([3, 2])
  expect((await request(api + '/cancel', { expectedStartsAt: c.startsAt }, c.admin)).statusCode).toBe(
    409,
  )
  expect(
    (await request('/client/bookings/' + id + '/cancel', { expectedStartsAt: c.startsAt }, client))
      .statusCode,
  ).toBe(409)
  const cancel = () => request(api + '/cancel', { expectedStartsAt: startsAt }, c.admin)
  expect((await Promise.all([cancel(), cancel()])).map((r) => r.statusCode)).toEqual([200, 200])
  expect(await free()).toEqual([3, 3])
  expect(await mine()).toMatchObject([{ id, status: 'cancelled' }])
  expect((await request(api + '/reschedule', move, c.admin)).statusCode).toBe(409)
  const events = await temp.pool.query(
    "SELECT payload->>'type' AS type FROM outbox_events WHERE payload->'data'->>'booking_id'=$1 ORDER BY type",
    [id],
  )
  expect(events.rows.map((e) => e.type)).toEqual([
    'booking.cancelled',
    'booking.created',
    'booking.rescheduled',
  ])
  const inbox = (await request('/client/notifications', undefined, client)).json()
  expect(inbox.unread).toBe(3)
  expect(inbox.items).toMatchObject([
    { kind: 'booking.cancelled', bookingId: id, startsAt, readAt: null },
    { kind: 'booking.rescheduled', bookingId: id, previousStartsAt: c.startsAt, startsAt },
    { kind: 'booking.created', bookingId: id, startsAt: c.startsAt },
  ])
  expect(inbox.bookings).toEqual(await mine())
})
it('только адресат видит изменения, чтение не затрагивает новые уведомления и переживает повторный вход', async () => {
  const c = await setup(55, 3)
  const created = await c.reserve(906),
    client = session(created)
  const other = session(await c.reserve(907))
  const url = '/client/notifications'
  const inbox = async (cookie: string) => (await request(url, undefined, cookie)).json()
  const mark = async (cookie: string, ids: string[]) =>
    (await request(url + '/read', { ids }, cookie)).json()
  expect((await request(url)).statusCode).toBe(401)
  expect((await request(url + '/read', { ids: [randomUUID()] })).statusCode).toBe(401)
  expect((await request(url + '/read', { ids: [] }, client)).statusCode).toBe(422)
  expect((await inbox(client)).unread).toBe(0)
  const id = created.json().id
  const move = (expectedStartsAt: string, startsAt: string) =>
    request('/admin/bookings/' + id + '/reschedule', { expectedStartsAt, startsAt }, c.admin)
  const times = await c.read()
  const second = times[16].startsAt,
    third = times[17].startsAt
  expect((await move(c.startsAt, second)).statusCode).toBe(200)
  const first = (await inbox(client)).items[0]
  expect(first).toMatchObject({
    bookingId: id,
    kind: 'booking.rescheduled',
    startsAt: second,
    previousStartsAt: c.startsAt,
  })
  expect((await inbox(other)).items).toEqual([])
  expect(await mark(other, [first.id])).toEqual({ updated: 0 })
  expect((await move(c.startsAt, third)).statusCode).toBe(409)
  expect((await move(second, third)).statusCode).toBe(200)
  expect(await mark(client, [first.id])).toEqual({ updated: 1 })
  expect(await mark(client, [first.id])).toEqual({ updated: 0 })
  const again = session(
    await request('/auth/client/verify', { phone: profile(906).phone, code: '0000' }),
  )
  const result = await inbox(again)
  expect(result.unread).toBe(1)
  expect(result.items).toHaveLength(2)
  expect(result.items[1].readAt).toBeTruthy()
  expect(result.items[1].startsAt).toBe(second)
  expect(result.items[0].previousStartsAt).toBe(second)
  expect(result.bookings[0].startsAt).toBe(third)
  const summary = (await request(url + '?view=summary', undefined, again)).json()
  expect(summary.items).toEqual([result.items[0]])
  expect(summary.bookings).toBeUndefined()
})
it('откат изменения не оставляет клиенту уведомления', async () => {
  const c = await setup(56, 1)
  const client = session(await c.reserve(908))
  const { code, ...body } = c.data(908)
  const startsAt = (await c.read())[16].startsAt
  const actor = (await request('/auth/me', undefined, c.admin)).json().id
  await expect(
    tx(temp.pool, async (db) => {
      await book(db, { ...body, startsAt }, 'cancel-transaction', actor)
      throw new Error('test-rollback')
    }),
  ).rejects.toThrow('test-rollback')
  const inbox = (await request('/client/notifications', undefined, client)).json()
  expect(inbox.items).toEqual([])
  expect(inbox.bookings).toHaveLength(1)
})
it('защищает исходную запись при конфликте, дубликате и одновременном переносе', async () => {
  const c = await setup(53, 2)
  const first = await c.reserve(902)
  const times = await c.read()
  const move = (n: number) =>
    request(
      '/admin/bookings/' + first.json().id + '/reschedule',
      { expectedStartsAt: c.startsAt, startsAt: times[n].startsAt },
      c.admin,
    )
  const bookAt = (n: number, id: number) =>
    request('/bookings', { ...c.data(id), startsAt: times[n].startsAt })
  await bookAt(16, 902)
  expect((await move(16)).statusCode).toBe(409)
  await bookAt(16, 903)
  expect((await move(16)).statusCode).toBe(409)
  expect((await c.read()).slice(15, 17).map((s) => s.free)).toEqual([1, 0])
  const responses = await Promise.all([move(17), move(18)])
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409])
  expect((await c.read())[15].free).toBe(2)
  expect(
    (await c.read())
      .slice(17, 19)
      .map((s) => s.free)
      .sort(),
  ).toEqual([1, 2])
})
it('одновременные перенос и бронирование последнего места не теряют исходную запись', async () => {
  const c = await setup(54, 1)
  const first = await c.reserve(904)
  const startsAt = (await c.read())[16].startsAt
  const [move, create] = await Promise.all([
    request(
      '/admin/bookings/' + first.json().id + '/reschedule',
      { expectedStartsAt: c.startsAt, startsAt },
      c.admin,
    ),
    request('/bookings', { ...c.data(905), startsAt }),
  ])
  expect([
    [200, 409],
    [409, 201],
  ]).toContainEqual([move.statusCode, create.statusCode])
  expect((await c.read()).slice(15, 17).map((s) => s.free)).toEqual([move.statusCode === 200 ? 1 : 0, 0])
  const mine = (await request('/client/bookings', undefined, session(first))).json()
  expect(mine).toMatchObject([
    {
      id: first.json().id,
      status: 'confirmed',
      startsAt: move.statusCode === 200 ? startsAt : c.startsAt,
    },
  ])
})

it('Swagger UI загружает локальные ресурсы и описывает маршрут записи', async () => {
  for (const url of [
    '/docs',
    '/docs/',
    '/docs/swagger-ui.css',
    '/docs/swagger-ui-bundle.js',
    '/docs/init.js',
  ]) {
    expect((await app.inject({ url })).statusCode).toBe(200)
  }
  const doc = (await app.inject({ url: '/openapi.json' })).json()
  expect(doc.paths['/client/notifications'].get.responses['200']).toBeTruthy()
  expect(doc.paths['/client/notifications/read'].post.security).toEqual([{ Session: [] }])
  expect(doc.paths['/bookings'].post.parameters[0].name).toBe('Idempotency-Key')
  expect(doc.paths['/admin/bookings'].post.parameters[0].name).toBe('Idempotency-Key')
  expect(doc.paths['/admin/bookings/{id}/reschedule'].post.responses['409']).toBeTruthy()
  expect(doc.paths['/admin/bookings/{id}/cancel'].post.responses['200']).toBeTruthy()
  expect(doc.paths['/bookings'].post.responses['201'].headers['Idempotency-Replayed']).toBeTruthy()
  expect((await app.inject({ url: '/docs/json' })).json()).toEqual(doc)
})

it('демо изолирует сессии, данные и состояние приёмника в разных браузерах', async () => {
  const gateway = await preview(root)
  try {
    const login = async () => {
      const r = await gateway.inject({
        method: 'POST',
        url: '/api/v1/auth/client/verify',
        payload: { phone: '+79990000003', code: '0000' },
      })
      expect(r.statusCode, r.body).toBe(200)
      expect(r.cookies.every((c) => c.secure && c.httpOnly)).toBe(true)
      expect(r.cookies).toHaveLength(2)
      return r.cookies.map((c) => c.name + '=' + c.value).join('; ')
    }
    const a = await login(),
      b = await login()
    const initial = await gateway.inject({ url: '/api/v1/public/calendars/balance' })
    const initialCookie = initial.headers['set-cookie']!.toString().split(';')[0]
    const startsAt = Object.values<{ startsAt: string; free: number }[]>(initial.json().days)
      .flat()
      .find((s, i) => i > 4 && s.free === 5)!.startsAt
    const bookOnce = () =>
      gateway.inject({
        url: '/api/v1/bookings',
        method: 'POST',
        headers: { cookie: initialCookie, 'idempotency-key': 'first-contact' },
        payload: { ...profile(902), scheduleSlug: 'balance', startsAt },
      })
    const first = await Promise.all([bookOnce(), bookOnce()])
    expect(first.map((r) => r.statusCode)).toEqual([201, 201])
    expect(first[0].json().id).toBe(first[1].json().id)
    const mine = async (cookie: string) =>
      (await gateway.inject({ url: '/api/v1/client/bookings', headers: { cookie } })).json()
    const id = (await mine(a))[0].id
    expect((await mine(b))[0].id).not.toBe(id)
    const cancel = (cookie: string) =>
      gateway.inject({
        url: '/api/v1/client/bookings/' + id + '/cancel',
        method: 'POST',
        headers: { cookie },
      })
    expect((await cancel(b)).statusCode).toBe(404)
    expect((await cancel(a)).statusCode).toBe(200)
    expect((await mine(b))[0].status).toBe('confirmed')
    const path = '/api/v1/mock-webhook-receiver'
    await gateway.inject({
      url: path + '/config',
      method: 'PATCH',
      payload: { failing: true },
      headers: { cookie: a },
    })
    expect((await gateway.inject({ url: path + '/logs', headers: { cookie: b } })).json().failing).toBe(
      false,
    )
    expect((await gateway.inject({ url: path, method: 'POST', payload: {} })).statusCode).toBe(403)
    expect(
      (await gateway.inject({ url: '/openapi.json' })).json().paths['/mock-webhook-receiver'],
    ).toBeUndefined()
    expect(
      (
        await gateway.inject({
          url: '/api/v1/auth/me',
          headers: { cookie: b, origin: 'https://example.com' },
        })
      ).statusCode,
    ).toBe(403)
  } finally {
    await gateway.close()
  }
})
