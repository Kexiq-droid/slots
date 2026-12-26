import type { Pool, PoolClient } from 'pg'

export async function listBookings(db: Pool | PoolClient, actor: string, admin = false) {
  const criteria = admin
    ? "t.owner_user_id=$1 AND i.starts_at>now() AND b.status='confirmed'"
    : 'b.client_user_id=$1'
  return (
    await db.query(
      `SELECT b.id, i.starts_at AS "startsAt", i.ends_at AS "endsAt",
    b.status,b.timezone,b.booking_format AS "bookingFormat",s.public_slug AS slug,
    coalesce(t.name,u.first_name||' '||u.last_name) AS business,
    b.client_first_name||' '||b.client_last_name AS client,b.client_phone_e164 AS phone
    FROM bookings b JOIN slot_instances i ON i.id=b.slot_instance_id
    JOIN schedules s ON s.id=i.schedule_id JOIN tenants t ON t.id=s.tenant_id
    JOIN users u ON u.id=t.owner_user_id WHERE ${criteria} ORDER BY i.starts_at`,
      [actor],
    )
  ).rows
}
