# Deployment and operations

KEEN ships as **one service**: the backend image builds the frontend and serves it, so the site and the API share one address and the sign-in cookie works without CORS. An optional second service runs the analytics worker from the same image.

## Build

- One image, built from the repository root: `docker build -f backend/Dockerfile -t keen .`
- Without Docker: `npm ci && npm run build`, then `npm start --workspace @keen/backend`. The API serves `frontend/dist` when it is present.

## Database (once per environment)

Run these from a machine that can reach the database, with `MIGRATION_DATABASE_URL` set to the owner (admin) connection. On managed hosts such as Render, use the external URL with `?sslmode=require`.

1. `npm run db:migrate`: creates or updates the schema.
2. `npm run db:logins`: creates the restricted runtime logins `keen_api` and `keen_jobs` and prints their connection strings. Passwords are shown once; running it again resets them.
3. `npm run db:provision -- platform <email> "<name>"`: creates the first platform administrator and prints a one-time activation token for `/activate` (valid for 24 hours).

Never give the owner credentials to the API or worker.

## Run on Render

| Setting | Value |
|---|---|
| Service type | Web Service, Docker |
| Root Directory | *(empty)* |
| Dockerfile Path | `./backend/Dockerfile` |
| Docker Build Context Directory | `.` |

Environment variables:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the `keen_api` URL from `db:logins`, with `?sslmode=require` |
| `WORKER_DATABASE_URL` | the `keen_jobs` URL, if the worker runs |
| `APP_ORIGIN` | the service's own HTTPS address, no trailing slash |
| `SESSION_SIGNING_KEY` | 32+ random characters |
| `GEMINI_API_KEY` | the decision-model key |
| `MODEL_INPUT_TOKENS_PER_MINUTE` | your Gemini plan's limit, e.g. `2000000`; too low a value sends turns to the on-box judge |

Leave `PORT` unset (the platform provides it). `REDIS_URL` is optional and must be `rediss://` in production.

The worker is the same image with the command `node dist/layer-7-telemetry-analytics/index.js`.

## Operations

- Health: `GET /health/live` (process) and `GET /health/ready` (restricted-role database and migrations).
- Check decision quality after changes: `npm run bench:decisions -- final-benchmark.json` (any file in `backend/fixtures/*-benchmark.json`), and `npm run prompt:render` to see the exact model prompt in `docs/DECISION_PROMPT.md`.
- Latency: `npm run bench:latency` (target p95 under 1.5 s).
- Backups: encrypted `pg_dump` custom-format backups; test `pg_restore` into a separate empty database and verify row-level security under the restricted logins before trusting a restore.
