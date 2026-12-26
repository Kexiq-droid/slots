import type { FastifyInstance } from 'fastify'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import serve from '@fastify/static'

const text = { type: 'string' }
const boolean = { type: 'boolean' }
const integer = { type: 'integer' }
const uuid = { ...text, format: 'uuid' }
const timestamp = { ...text, format: 'date-time' }
const phone = { ...text, example: '+79990000003' }
const code = { ...text, example: '0000' }
const format = { ...text, enum: ['individual', 'group'] }
const ok = { description: 'Успешно' }
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name })
const list = (items: object) => ({ type: 'array', items })
const obj = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
})
const json = (schema: object) => ({ 'application/json': { schema } })
const body = (schema: object) => ({ required: true, content: json(schema) })
const response = (schema: object) => ({ ...ok, content: json(schema) })
const secure = [{ Session: [] }]
const problemNames: Record<number, string> = {
  401: 'Требуется вход или неверный код',
  403: 'Нет доступа',
  404: 'Объект не найден',
  409: 'Конфликт',
  422: 'Ошибка валидации',
  429: 'Слишком много попыток',
  503: 'Демо временно перегружено',
}
function errors(...codes: number[]) {
  return Object.fromEntries(
    codes.map((n) => [
      n,
      {
        description: problemNames[n],
        content: { 'application/problem+json': { schema: ref('Problem') } },
      },
    ]),
  )
}
const path = (name: string, schema: object) => ({ in: 'path', name, required: true, schema })
const operation = (tag: string, summary: string, extra: object) => ({ tags: [tag], summary, ...extra })
const contact = {
  phone,
  firstName: { ...text, example: 'Анна' },
  lastName: { ...text, example: 'Смирнова' },
}
const settings = {
  timezone: { ...text, example: 'Europe/Moscow' },
  bookingFormat: format,
  maxParticipants: { type: 'integer', minimum: 1, maximum: 1000, example: 1 },
  rules: list(
    obj({
      dayOfWeek: { ...integer, minimum: 1, maximum: 7 },
      startHour: { ...integer, minimum: 0, maximum: 23 },
      endHour: { ...integer, minimum: 1, maximum: 24 },
    }),
  ),
  webhookUrl: { ...text, example: '', description: 'Пустая строка включает локальный приёмник' },
}
const record = obj({
  id: uuid,
  business: text,
  slug: text,
  client: text,
  phone,
  bookingFormat: format,
  timezone: text,
  startsAt: timestamp,
  endsAt: timestamp,
  previousStartsAt: { ...timestamp, nullable: true },
  movedAt: { ...timestamp, nullable: true },
  status: { ...text, enum: ['confirmed', 'cancelled'] },
})
const adminRecord = obj(
  {
    ...record.properties,
    createdAt: timestamp,
    cancelledAt: { ...timestamp, nullable: true },
    bookedCount: integer,
    capacity: integer,
  },
  record.required,
)
const slug = { ...text, example: 'balance' }
const notification = obj({
  id: uuid,
  bookingId: uuid,
  business: text,
  kind: { ...text, enum: ['booking.created', 'booking.rescheduled', 'booking.cancelled'] },
  startsAt: timestamp,
  timezone: text,
  previousStartsAt: { ...timestamp, nullable: true },
  previousTimezone: { ...text, nullable: true },
  createdAt: timestamp,
  readAt: { ...timestamp, nullable: true },
})
const login = body(obj({ phone, code }))
const config = obj({ failing: boolean })
const idKey = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  description:
    'Новый ключ для каждой операции. Повтор с тем же номером и данными возвращает исходный ответ 201, в том числе после отмены. При изменении данных — 409.',
  schema: { ...text, pattern: '^[A-Za-z0-9._:-]{1,128}$', example: 'demo-001' },
}

export function specification(hosted = false) {
  const paths: Record<string, object> = {
    '/auth/admin/register': {
      post: operation('Вход', 'Создать календарь или войти', {
        requestBody: body(
          obj(
            {
              ...contact,
              phone: { ...phone, example: '+79990000001' },
              code,
              businessName: text,
              timezone: settings.timezone,
            },
            ['phone', 'code'],
          ),
        ),
        description:
          'Для регистрации обязательны имя и фамилия. Для существующего профиля администратора достаточно номера и кода.',
        responses: {
          200: response(obj({ slug })),
          201: response(obj({ slug })),
          ...errors(401, 422, 429),
        },
      }),
    },
    '/auth/client/verify': {
      post: operation('Вход', 'Войти как клиент', {
        requestBody: login,
        responses: { 200: response(obj({ ok: boolean })), ...errors(401, 404, 422, 429) },
      }),
    },
    '/auth/me': {
      get: operation('Вход', 'Текущая сессия или null', {
        responses: {
          200: response({ ...obj({ ...contact, id: uuid, admin: boolean }), nullable: true }),
        },
      }),
    },
    '/auth/logout': { post: operation('Вход', 'Завершить сессию', { responses: { 204: ok } }) },
    '/admin/schedule': {
      get: operation('Расписание', 'Мой календарь и записи клиентов', {
        security: secure,
        parameters: [
          {
            in: 'query',
            name: 'scope',
            schema: { ...text, enum: ['upcoming', 'all'], default: 'upcoming' },
            description:
              'upcoming — будущие подтверждённые записи. all — все записи владельца, включая историю и отмены, с датами создания, отмены и загрузкой слота.',
          },
        ],
        responses: {
          200: response(
            obj({ ...settings, business: text, slug, publicUrl: text, bookings: list(adminRecord) }),
          ),
          ...errors(401, 403, 422),
        },
      }),
      put: operation('Расписание', 'Сохранить расписание', {
        security: secure,
        requestBody: body(obj(settings, ['timezone', 'bookingFormat', 'maxParticipants', 'rules'])),
        description:
          'Один интервал в день. Individual — одно место, group — от 2 до 1000. Правила передаются целиком.',
        responses: { 200: response(obj({ slug })), ...errors(401, 403, 422) },
      }),
    },
    '/admin/bookings': {
      post: operation('Расписание', 'Записать клиента в свой календарь', {
        security: secure,
        description:
          'Выберите свободный startsAt из своего публичного календаря. Сессия владельца сохраняется. Ключ повтора привязан к администратору.',
        parameters: [idKey],
        requestBody: body(obj({ scheduleSlug: slug, startsAt: timestamp, ...contact })),
        responses: {
          201: {
            ...response(obj({ id: uuid, status: { ...text, enum: ['confirmed'] } })),
            headers: { 'Idempotency-Replayed': { schema: boolean } },
          },
          ...errors(401, 403, 409, 422),
        },
      }),
    },
    '/admin/bookings/{id}/reschedule': {
      post: operation('Расписание', 'Перенести запись клиента', {
        security: secure,
        parameters: [path('id', uuid)],
        description:
          'Передайте текущее время начала в expectedStartsAt и новое в startsAt. Идентификатор записи сохраняется. При конфликте исходное место остаётся за клиентом.',
        requestBody: body(obj({ expectedStartsAt: timestamp, startsAt: timestamp })),
        responses: {
          200: response(
            obj({ id: uuid, startsAt: timestamp, status: { ...text, enum: ['confirmed'] } }),
          ),
          ...errors(401, 404, 409, 422),
        },
      }),
    },
    '/admin/bookings/{id}/cancel': {
      post: operation('Расписание', 'Отменить запись клиента', {
        security: secure,
        parameters: [path('id', uuid)],
        description:
          'Повторная отмена безопасна. Укажите expectedStartsAt для защиты от отмены уже перенесённой записи.',
        requestBody: { ...body(obj({ expectedStartsAt: timestamp }, [])), required: false },
        responses: {
          200: response(obj({ status: { ...text, enum: ['cancelled'] } })),
          ...errors(401, 404, 409, 422),
        },
      }),
    },
    '/public/calendars/{slug}': {
      get: operation('Запись', 'Получить даты и доступные слоты', {
        parameters: [
          path('slug', slug),
          ...['from', 'to'].map((name) => ({ name, in: 'query', schema: { ...text, format: 'date' } })),
        ],
        responses: {
          200: response(
            obj({
              slug,
              business: text,
              timezone: text,
              bookingFormat: format,
              maxParticipants: integer,
              days: {
                type: 'object',
                additionalProperties: list(obj({ startsAt: timestamp, free: integer })),
              },
            }),
          ),
          ...errors(404, 422),
        },
      }),
    },
    '/bookings': {
      post: operation('Запись', 'Записаться на выбранный час', {
        description:
          'Скопируйте startsAt свободного слота из GET /public/calendars/{slug}. Для входа по номеру используйте код 0000. В сессии того же номера код можно пропустить.',
        security: [{}, ...secure],
        parameters: [idKey],
        requestBody: body(
          obj({ scheduleSlug: slug, startsAt: timestamp, ...contact, code }, [
            'scheduleSlug',
            'startsAt',
            'firstName',
            'lastName',
            'phone',
          ]),
        ),
        responses: {
          201: {
            ...response(obj({ id: uuid, status: { ...text, enum: ['confirmed'] } })),
            headers: {
              'Idempotency-Replayed': {
                description: 'true при повторной выдаче сохранённого ответа',
                schema: boolean,
              },
            },
          },
          ...errors(401, 404, 409, 422, 429),
        },
      }),
    },
    '/client/notifications': {
      get: operation('Уведомления', 'Изменения моих записей администратором', {
        security: secure,
        description:
          'В режиме inbox сообщения и актуальные записи возвращаются из одного снимка базы. В режиме summary доступны число непрочитанных и последнее сообщение.',
        parameters: [
          {
            in: 'query',
            name: 'view',
            schema: { ...text, enum: ['inbox', 'summary'], default: 'inbox' },
          },
        ],
        responses: {
          200: response(
            obj({ userId: uuid, unread: integer, items: list(notification), bookings: list(record) }, [
              'userId',
              'unread',
              'items',
            ]),
          ),
          ...errors(401, 422),
        },
      }),
    },
    '/client/notifications/read': {
      post: operation('Уведомления', 'Отметить свои уведомления прочитанными', {
        security: secure,
        description:
          'Используйте идентификаторы уведомлений. Новые сообщения, отсутствующие в запросе, остаются непрочитанными.',
        requestBody: body(obj({ ids: { ...list(uuid), minItems: 1, maxItems: 200 } })),
        responses: { 200: response(obj({ updated: integer })), ...errors(401, 422) },
      }),
    },
    '/client/bookings': {
      get: operation('Запись', 'Список записей клиента', {
        security: secure,
        responses: { 200: response(list(record)), ...errors(401) },
      }),
    },
    '/client/bookings/{id}/cancel': {
      post: operation('Запись', 'Отменить свою запись', {
        security: secure,
        parameters: [path('id', uuid)],
        requestBody: { ...body(obj({ expectedStartsAt: timestamp }, [])), required: false },
        responses: {
          200: response(obj({ status: { ...text, enum: ['cancelled'] } })),
          ...errors(401, 403, 404, 409, 422),
        },
      }),
    },
    '/demo/calendars': {
      get: operation('Демо', 'Календари стенда', {
        responses: {
          200: response({ type: 'object', additionalProperties: obj({ format, business: text }) }),
        },
      }),
    },
    '/demo/race': {
      post: operation('Демо', '20 клиентов на одно место в отдельной схеме', {
        responses: {
          200: response(
            obj({
              results: list(obj({ status: integer, ms: integer })),
              booked: integer,
              confirmed: integer,
              events: integer,
            }),
          ),
          ...errors(409, 429),
        },
      }),
    },
    '/mock-webhook-receiver/logs': {
      get: operation('Вебхуки', 'Последние 100 попыток', {
        responses: {
          200: response(
            obj({
              failing: boolean,
              logs: list(
                obj({
                  id: uuid,
                  webhookId: text,
                  body: text,
                  valid: boolean,
                  status: integer,
                  receivedAt: timestamp,
                }),
              ),
            }),
          ),
        },
      }),
    },
    '/mock-webhook-receiver/config': {
      patch: operation('Вебхуки', 'Включить или отключить ответ 500', {
        requestBody: body(config),
        responses: { 200: response(config), ...errors(422) },
      }),
    },
  }
  if (!hosted)
    paths['/mock-webhook-receiver'] = {
      post: operation('Вебхуки', 'Локальный приёмник подписанных событий', {
        parameters: ['webhook-id', 'webhook-timestamp', 'webhook-signature'].map((name) => ({
          in: 'header',
          required: true,
          name,
          schema: text,
        })),
        requestBody: body({ type: 'object', additionalProperties: true }),
        responses: { 200: ok, ...errors(401), 500: { description: 'Имитация отказа' } },
      }),
    }
  return {
    openapi: '3.0.3',
    info: {
      title: 'Слоты · API онлайн-записи',
      version: '1.3.0',
      description:
        'Только вымышленные контакты. Для проверки войдите как клиент +79990000003 с кодом 0000. Сессия сохраняется в HttpOnly cookie.' +
        (hosted ? ' Данные этого браузера временные.' : ''),
    },
    servers: [{ url: '/api/v1' }],
    paths,
    components: {
      schemas: { Problem: obj({ type: text, title: text, status: integer, detail: text }) },
      securitySchemes: { Session: { type: 'apiKey', in: 'cookie', name: 'sloti' } },
    },
  }
}

export async function pages(app: FastifyInstance, hosted = false) {
  const dist: string = createRequire(import.meta.url)('swagger-ui-dist').getAbsoluteFSPath()
  const spec = specification(hosted)
  app.get('/docs/json', async () => spec)
  app.get('/openapi.json', async () => spec)
  for (const name of [
    'swagger-ui.css',
    'swagger-ui-bundle.js',
    'LICENSE',
    'NOTICE',
    'swagger-ui-bundle.js.LICENSE.txt',
  ]) {
    const data = await readFile(join(dist, name))
    const type = name.endsWith('.css')
      ? 'text/css'
      : name.endsWith('.js')
        ? 'application/javascript'
        : 'text/plain'
    app.get('/docs/' + name, async (_req, reply) => reply.type(type).send(data))
  }
  app.get('/docs/init.js', async (_req, reply) =>
    reply
      .type('application/javascript')
      .send(
        "SwaggerUIBundle({url:'/docs/json',dom_id:'#swagger-ui',deepLinking:true,validatorUrl:null,withCredentials:true,defaultModelsExpandDepth:-1,displayRequestDuration:true})",
      ),
  )
  for (const url of ['/docs', '/docs/'])
    app.get(url, async (_req, reply) =>
      reply.type('text/html; charset=utf-8').send(
        `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Слоты · Swagger UI</title><link rel="icon" href="/mark.svg"><link rel="stylesheet" href="/docs/swagger-ui.css"></head>
    <body><main id="swagger-ui"></main><script src="/docs/swagger-ui-bundle.js"></script><script src="/docs/init.js"></script></body></html>`,
      ),
    )
  await app.register(serve, { root: resolve('dist') })
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/'))
      return reply.header('Cache-Control', 'no-store').sendFile('index.html')
    return reply
      .code(404)
      .type('application/problem+json')
      .send({ type: 'about:blank', title: 'Ошибка запроса', status: 404, detail: 'Маршрут не найден' })
  })
}
