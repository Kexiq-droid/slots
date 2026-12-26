-- Retain the original receipt even after cancellation. Missing keys remain unrestricted.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS idempotency_key varchar(128);
CREATE UNIQUE INDEX IF NOT EXISTS booking_request
  ON bookings(client_user_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
