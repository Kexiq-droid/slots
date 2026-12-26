#!/bin/sh
set -eu
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=1 --set runtime_password="$RUNTIME_PASSWORD" <<'SQL'
CREATE ROLE slots_runtime LOGIN PASSWORD :'runtime_password';
GRANT CONNECT, CREATE ON DATABASE slots_preview TO slots_runtime;
SQL
