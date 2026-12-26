import type { Pool, PoolClient } from 'pg'

export async function listBookings(
  db: Pool | PoolClient,
  actor: string,
  scope: 'client' | 'upcoming' | 'all' = 'client',
) {
  const criteria = {
    client: 'b.client_user_id=$1',
    upcoming: "t.owner_user_id=$1 AND i.starts_at>now() AND b.status='confirmed'",
    all: 't.owner_user_id=$1',
  }[scope]
  const extra =
    scope === 'all'
      ? `, b.created_at AS "createdAt",b.cancelled_at AS "cancelledAt",
    i.booked_count AS "bookedCount",
    CASE WHEN i.starts_at > now() THEN s.max_participants ELSE i.capacity END AS capacity`
      : ''
  return (
    await db.query(
      `SELECT b.id, i.starts_at AS "startsAt", i.ends_at AS "endsAt",
    b.status,b.timezone,b.booking_format AS "bookingFormat",s.public_slug AS slug,
    b.previous_starts_at AS "previousStartsAt",b.moved_at AS "movedAt",
    coalesce(t.name,u.first_name||' '||u.last_name) AS business,
    b.client_first_name||' '||b.client_last_name AS client,b.client_phone_e164 AS phone ${extra}
    FROM bookings b JOIN slot_instances i ON i.id=b.slot_instance_id
    JOIN schedules s ON s.id=i.schedule_id JOIN tenants t ON t.id=s.tenant_id
    JOIN users u ON u.id=t.owner_user_id WHERE ${criteria} ORDER BY i.starts_at,b.created_at,b.id`,
      [actor],
    )
  ).rows
}
