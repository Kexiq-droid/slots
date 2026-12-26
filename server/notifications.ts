import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { identity } from './auth.ts'
import { tx } from './db.ts'
import { listBookings } from './records.ts'

export function notificationRoutes(app: FastifyInstance, pool: Pool) {
  app.get('/api/v1/client/notifications', (req) => {
    const actor = identity(req)
    const { view } = z.object({ view: z.enum(['inbox', 'summary']).default('inbox') }).parse(req.query)
    return tx(pool, async (db) => {
      // A single snapshot for messages and appointments. A concurrent change
      // must not show a new notification next to an old appointment.
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      const {
        rows: [counts],
      } = await db.query(
        `SELECT count(*)::int AS unread FROM client_notifications n
        JOIN bookings b ON b.id=n.booking_id WHERE b.client_user_id=$1 AND n.read_at IS NULL`,
        [actor],
      )
      const { rows: items } = await db.query(
        `SELECT n.id,n.booking_id AS "bookingId",n.kind,
          coalesce(t.name,u.first_name||' '||u.last_name) AS business,
          n.starts_at AS "startsAt",n.timezone,n.previous_starts_at AS "previousStartsAt",
          n.previous_timezone AS "previousTimezone",n.created_at AS "createdAt",n.read_at AS "readAt"
        FROM client_notifications n JOIN bookings b ON b.id=n.booking_id
        JOIN slot_instances i ON i.id=b.slot_instance_id JOIN schedules s ON s.id=i.schedule_id
        JOIN tenants t ON t.id=s.tenant_id JOIN users u ON u.id=t.owner_user_id
        WHERE b.client_user_id=$1 ORDER BY n.id DESC LIMIT $2`,
        [actor, view === 'summary' ? 1 : null],
      )
      return {
        userId: actor,
        unread: counts.unread,
        items,
        bookings: view === 'inbox' ? await listBookings(db, actor) : undefined,
      }
    })
  })

  app.post('/api/v1/client/notifications/read', async (req) => {
    const actor = identity(req)
    // Only mark the IDs seen on this screen. New arrivals stay unread.
    const { ids } = z.object({ ids: z.array(z.uuid()).min(1).max(200) }).parse(req.body)
    const result = await pool.query(
      `UPDATE client_notifications n SET read_at=clock_timestamp()
       FROM bookings b WHERE n.booking_id=b.id AND b.client_user_id=$1
       AND n.read_at IS NULL AND n.id=ANY($2::uuid[])`,
      [actor, ids],
    )
    return { updated: result.rowCount }
  })
}
