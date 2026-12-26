-- Immutable change details survive later edits to the same booking.
CREATE TABLE IF NOT EXISTS client_notifications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  event_id text NOT NULL UNIQUE,
  booking_id uuid NOT NULL REFERENCES bookings,
  kind text NOT NULL CHECK (kind IN ('booking.created','booking.rescheduled','booking.cancelled')),
  starts_at timestamptz NOT NULL,
  timezone text NOT NULL,
  previous_starts_at timestamptz,
  previous_timezone text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  CHECK ((kind='booking.rescheduled') = (previous_starts_at IS NOT NULL)),
  CHECK ((previous_starts_at IS NULL) = (previous_timezone IS NULL))
);
CREATE INDEX IF NOT EXISTS client_notification_booking ON client_notifications (booking_id, id DESC);
