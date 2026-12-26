-- Keep keyed creation requests immutable when the meeting changes time.
ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS initial_starts_at timestamptz,
  ADD COLUMN IF NOT EXISTS previous_starts_at timestamptz,
  ADD COLUMN IF NOT EXISTS moved_at timestamptz,
  ADD COLUMN IF NOT EXISTS created_by_admin uuid REFERENCES users,
  ADD COLUMN IF NOT EXISTS admin_key varchar(128);
CREATE UNIQUE INDEX IF NOT EXISTS admin_booking_request
  ON bookings(created_by_admin,admin_key) WHERE admin_key IS NOT NULL;
