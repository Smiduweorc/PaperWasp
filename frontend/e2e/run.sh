#!/usr/bin/env bash
# Runs the browser tests with servers and a database of their own. Needs the services of
# docker-compose.yml (bun run db:up) and a Chromium: bunx playwright install chromium
#
#   frontend/e2e/run.sh [playwright arguments]
set -euo pipefail
cd "$(dirname "$0")/../../backend"

# Exported values win over backend/.env, which Bun reads by itself.
export NODE_ENV=development
services="${POSTGRES_URL:-postgres://paperwasp:paperwasp@localhost:5442}"
export DATABASE_URL="$services/paperwasp_e2e"
export USER_URL=http://localhost:3200 ADMIN_URL=http://localhost:3201
export S3_BUCKET=paperwasp-e2e CORS_ORIGIN="http://localhost:3200,http://localhost:3201"
export LOG_LEVEL="${LOG_LEVEL:-warn}"
JWT_SECRET="$(openssl rand -base64 48)"
SECRET_KEY="$(openssl rand -base64 32)"
export JWT_SECRET SECRET_KEY

bun run --cwd ../frontend build

# shellcheck disable=SC2016 # JavaScript, not shell.
POSTGRES="$services/postgres" bun -e '
	const sql = new Bun.SQL(process.env.POSTGRES);
	const [found] = await sql`select 1 from pg_database where datname = ${"paperwasp_e2e"}`;
	if (!found) await sql`create database paperwasp_e2e`;
	await sql.end();'
bun run db:migrate
# Its container has no health check, so it may have only just started.
curl --fail --silent --show-error --output /dev/null --retry 30 --retry-delay 1 \
	--retry-all-errors "${S3_ENDPOINT:-http://localhost:8343}/healthz"
bun run create-bucket

servers=()
trap 'kill "${servers[@]}" 2>/dev/null || true' EXIT

serve() { # surface port metrics-port
	SURFACE=$1 PORT=$2 METRICS_PORT=$3 WEB_ROOT="../frontend/dist/$1" APP_URL="$USER_URL" \
		WEB_URL="http://localhost:$2" JWT_ISSUER="http://localhost:$2" \
		JWT_AUDIENCE="http://localhost:$2/trpc" bun src/index.ts &
	servers+=($!)
}
serve user 3200 9474
serve admin 3201 9475

for port in 3200 3201; do
	curl --fail --silent --show-error --output /dev/null --retry 30 --retry-delay 1 \
		--retry-all-errors "http://localhost:$port/health"
done

cd ../frontend
bun run test:e2e "$@"
