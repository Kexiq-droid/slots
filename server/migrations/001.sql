CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 phone_e164 text NOT NULL UNIQUE,
 first_name text NOT NULL, last_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tenants (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 owner_user_id uuid NOT NULL UNIQUE REFERENCES users,
 name text
);
CREATE TABLE IF NOT EXISTS schedules (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 public_slug text NOT NULL UNIQUE,
 tenant_id uuid NOT NULL UNIQUE REFERENCES tenants,
 timezone text NOT NULL,
 booking_format text NOT NULL DEFAULT 'individual',
 max_participants integer NOT NULL DEFAULT 1,
 webhook_url text NOT NULL DEFAULT '',
 CHECK ((booking_format='group' AND max_participants BETWEEN 2 AND 1000)
     OR (booking_format='individual' AND max_participants=1))
);
CREATE TABLE IF NOT EXISTS schedule_rules (
 schedule_id uuid REFERENCES schedules,
 day_of_week int CHECK(day_of_week BETWEEN 1 AND 7),
 start_hour int NOT NULL CHECK(start_hour >= 0),
 end_hour int NOT NULL CHECK(end_hour <= 24 AND end_hour > start_hour),
 PRIMARY KEY(schedule_id,day_of_week)
);
CREATE TABLE IF NOT EXISTS slot_instances (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 schedule_id uuid NOT NULL REFERENCES schedules,
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL CHECK(ends_at=starts_at+interval '60 minutes'),
 capacity integer NOT NULL CHECK(capacity BETWEEN 1 AND 1000),
 booked_count integer NOT NULL DEFAULT 0 CHECK(booked_count BETWEEN 0 AND capacity),
 UNIQUE(schedule_id,starts_at)
);
CREATE TABLE IF NOT EXISTS bookings (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 slot_instance_id uuid NOT NULL REFERENCES slot_instances,
 client_user_id uuid NOT NULL REFERENCES users,
 client_first_name text NOT NULL, client_last_name text NOT NULL, client_phone_e164 text NOT NULL,
 booking_format text NOT NULL, timezone text NOT NULL,
 status text NOT NULL DEFAULT 'confirmed', cancelled_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((status='confirmed' AND cancelled_at IS NULL) OR (status='cancelled' AND cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS active_client ON bookings(slot_instance_id,client_user_id) WHERE status='confirmed';
CREATE INDEX IF NOT EXISTS client_list ON bookings(client_user_id);
CREATE TABLE IF NOT EXISTS outbox_events (
 id text PRIMARY KEY, target_url text NOT NULL, payload jsonb NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','failed')),
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 locked_until timestamptz, lease_version integer NOT NULL DEFAULT 0, last_error text
);
CREATE INDEX IF NOT EXISTS pending_events ON outbox_events(next_attempt_at) WHERE status='pending';
CREATE TABLE IF NOT EXISTS mock_webhook_logs (
 id uuid PRIMARY KEY DEFAULT uuidv7(), webhook_id text NOT NULL,
 signature_valid boolean NOT NULL, raw_body text NOT NULL,
 response_status integer NOT NULL, received_at timestamptz NOT NULL DEFAULT now()
);

-- Local wall-clock hours are projected to instants once for both reading and writing.
CREATE OR REPLACE FUNCTION calendar_grid(cal uuid)
RETURNS TABLE(day text, starts_at timestamptz, free integer)
LANGUAGE sql STABLE AS $$
 WITH days AS (
   SELECT s.*, (now() AT TIME ZONE timezone)::date+n AS d
   FROM schedules s CROSS JOIN generate_series(0,13) n WHERE s.id=cal
 ), hours AS (
   SELECT d,timezone,max_participants, d + h * interval '1 hour' AS wall
   FROM days LEFT JOIN schedule_rules r
     ON r.schedule_id=cal AND r.day_of_week=extract(isodow FROM d)
   LEFT JOIN LATERAL generate_series(r.start_hour,r.end_hour-1) h ON true
 ), grid AS (
   SELECT *, wall AT TIME ZONE timezone AS instant FROM hours
 )
 SELECT to_char(d,'YYYY-MM-DD'),
   CASE WHEN instant>now() AND instant AT TIME ZONE timezone=wall THEN instant END,
   CASE WHEN EXISTS (
     SELECT FROM slot_instances old WHERE old.schedule_id=cal AND old.booked_count>0
     AND old.starts_at<>instant AND old.starts_at<instant+interval '60 minutes' AND old.ends_at>instant
   ) THEN 0 ELSE greatest(0,max_participants-coalesce(i.booked_count,0)) END
 FROM grid LEFT JOIN slot_instances i ON i.schedule_id=cal AND i.starts_at=instant
 ORDER BY d,wall
$$;
