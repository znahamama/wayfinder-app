#!/bin/sh
# Creates the least-privilege role layout. Runs automatically on the first start of the
# docker-compose volume, and explicitly in CI. Connection settings come from the standard
# PG* variables (PGHOST, PGUSER, PGPASSWORD); the docker entrypoint uses the local socket.
#
#   wayfinder_owner  owns both databases and every table; Prisma migrations run as this role.
#   wayfinder_app    the running API: CONNECT, USAGE, and DML on tables and sequences only.
#                    It cannot CREATE, ALTER or DROP anything.
set -eu

: "${DB_OWNER_PASSWORD:?DB_OWNER_PASSWORD is required}"
: "${DB_APP_PASSWORD:?DB_APP_PASSWORD is required}"
SUPERUSER="${POSTGRES_USER:-${PGUSER:-postgres}}"

psql -v ON_ERROR_STOP=1 -U "$SUPERUSER" -d postgres \
  -v owner_pw="$DB_OWNER_PASSWORD" -v app_pw="$DB_APP_PASSWORD" <<'SQL'
-- CREATEDB lets `prisma migrate dev` create its throwaway shadow database when authoring migrations.
CREATE ROLE wayfinder_owner LOGIN CREATEDB PASSWORD :'owner_pw';
CREATE ROLE wayfinder_app LOGIN PASSWORD :'app_pw';
CREATE DATABASE wayfinder OWNER wayfinder_owner;
CREATE DATABASE wayfinder_test OWNER wayfinder_owner;
SQL

for DB in wayfinder wayfinder_test; do
  psql -v ON_ERROR_STOP=1 -U "$SUPERUSER" -d "$DB" <<SQL
REVOKE ALL ON DATABASE $DB FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE $DB TO wayfinder_owner;
GRANT CONNECT ON DATABASE $DB TO wayfinder_app;

-- The owner role owns the public schema; nobody else may create objects in it.
ALTER SCHEMA public OWNER TO wayfinder_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO wayfinder_app;

-- Tables and sequences that already exist (none on first run) ...
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO wayfinder_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO wayfinder_app;

-- ... and every table or sequence the owner creates later through migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE wayfinder_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO wayfinder_app;
ALTER DEFAULT PRIVILEGES FOR ROLE wayfinder_owner IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO wayfinder_app;
SQL
done

echo "wayfinder roles and databases created"
