# Railway deployment

The current API uses SQLite, not PostgreSQL. Deploy the backend and frontend as separate services from this repository. Keep existing database services and volumes until you have backed up and verified their contents; setting PostgreSQL variables does not migrate data into SQLite.

## Backend

Use these service settings:

- Root Directory: `/`
- Dockerfile path: `backend/Dockerfile` (or variable `RAILWAY_DOCKERFILE_PATH=backend/Dockerfile`)
- Railway Config File: `/railway.json` for the backend. This pins `node server.js` as the start command and clears migration-only pre-deploy commands.
- If your service does not use config files, set Start Command to `node server.js` with the backend Dockerfile. Never use `npm run migrate` or `npm run db:migrate` as the Start Command; those commands exit after migrations.
- Pre-deploy command: leave empty. Startup applies SQLite migrations against the mounted volume.
- Health check: `/api/health`
- Health check timeout: 300 seconds
- Attach a persistent volume at `/app/data` and use one backend replica.

Set the backend variables:

```dotenv
NODE_ENV=production
JWT_SECRET=<private random secret of at least 32 characters>
TRUST_PROXY=1
CORS_ORIGIN=https://<frontend-domain>
DATABASE_PATH=/app/data/academic_portal.db
RAILWAY_RUN_UID=0
BREVO_API_KEY=<private Brevo API key>
BREVO_FROM_EMAIL=<verified sender email>
BREVO_FROM_NAME=Academic Record Portal
```

Generate a secret locally with `openssl rand -hex 32` and enter it in Railway's variable editor. Keep the same secret across restarts. Do not use the `.env.example` placeholder. Let Railway supply `PORT`; the backend listens on that port.

Railway mounts volumes as root. `RAILWAY_RUN_UID=0` is Railway's documented setting for images whose default user cannot write to the mounted volume. Build-time directory ownership does not change the mounted volume's ownership. See [Railway volume permissions](https://docs.railway.com/volumes).

Volumes are not available during pre-deploy commands; migrations run during API startup. See [Railway volume availability](https://docs.railway.com/volumes).

`TRUST_PROXY=true` is accepted for compatibility and means one trusted proxy. Prefer the explicit value `1` behind Railway's ingress. `DB_*` and SMTP variables belong to older versions; this API uses `DATABASE_PATH` and Brevo. Missing Brevo configuration produces a sign-in delivery error, while a missing/placeholder JWT secret prevents startup.

Generate a backend public domain and check `https://<backend-domain>/api/health` for HTTP 200 with `database: "connected"`.

## Frontend

Use these settings:

- Root Directory: `/frontend`
- Dockerfile path: `Dockerfile`
- Railway Config File: `/frontend/railway.json`. Do not apply the backend root config to this service.
- Start command: `/docker-entrypoint.sh nginx -g "daemon off;"` (pinned in the frontend config). Never use `node server.js` for the frontend Nginx image.
- Health check: `/`
- Set `VITE_API_URL=https://<backend-domain>/api` before building.

Nginx listens on Railway's `PORT`, defaulting to 80 for Docker Compose. Update backend `CORS_ORIGIN` to match the frontend's exact HTTPS origin without a trailing slash. Changes to `VITE_API_URL` require a frontend rebuild.

## Administrator credentials in Railway

Set `ADMIN_LOGIN_ID`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in the **backend** service Variables, then deploy/restart. Optionally set `ADMIN_DISPLAY_NAME`. Use a private password of at least 12 characters. Existing configured passwords of at least 8 characters are supported for compatibility; the limit is 72 UTF-8 bytes. No default credentials are used.

Startup creates the configured administrator if absent. If that login already belongs to an administrator, startup synchronizes the configured email/password; password or email changes invalidate existing sessions. Unchanged credentials preserve sessions. A login or email belonging to a different account is rejected. A suspended account stays suspended; a second active administrator must restore its access.

Sign in using `ADMIN_LOGIN_ID`, then complete the OTP sent to `ADMIN_EMAIL`. `ADMIN_ROLE` is not used; this managed account always has the admin role. `BOOTSTRAP_ADMIN_LOGIN/EMAIL/PASSWORD/NAME` are accepted as fallback variable names. Local `.env` edits do not change Railway variables.

The one-off `npm run bootstrap-admin` and `npm run reset-admin-password` commands remain available. If a password is managed through startup variables, update the variable as well or the next restart will restore its configured value.

## If the backend crashes

Open the crashed deployment's logs and match the startup error:

| Log error | Action |
| --- | --- |
| `TRUST_PROXY must be ...` | Set `TRUST_PROXY=1`, or deploy the compatibility fix. |
| `JWT_SECRET must be ...` | Set a private random secret of at least 32 characters. |
| `EACCES`, `SQLITE_CANTOPEN`, `SQLITE_READONLY` | Check the `/app/data` volume mount, `DATABASE_PATH`, and `RAILWAY_RUN_UID=0`. |
| `Missing script`, `Cannot find module ...server.js` | Clear custom start/pre-deploy commands and use the backend Dockerfile with repository root `/`. |
| `no such table` | Deploy the startup migration changes; ensure the service is using the intended database path. |
| Migrations finish but no listener starts | Check the active Start Command. Use `node server.js`, not a migration command. Startup logs must show `API listening on 0.0.0.0:<port>`. |
| Health check times out | Inspect startup logs, use `/api/health`, and let Railway set `PORT`. The server explicitly binds `0.0.0.0`. |

Deploy the commit containing the fixes. A restart of an older image cannot pick up code that has not been pushed to GitHub. Custom Dockerfile settings are documented in [Railway Dockerfiles](https://docs.railway.com/builds/dockerfiles).

## Frontend cannot reach the backend

A healthy API can still be blocked by the browser if its CORS origin is wrong. On the backend, set `CORS_ORIGIN` to the frontend HTTPS origin, with no `/login` path. On the frontend, set `VITE_API_URL` to the backend HTTPS origin followed by `/api`, and rebuild/redeploy. The frontend normalizes a bare backend origin to `/api`; it never defaults to a visitor's localhost.

A 502 at the frontend public URL is a separate service startup or networking failure. Check that the frontend uses Root Directory `/frontend`, config `/frontend/railway.json`, and the Nginx start command above. The repository-root config is for the backend and must not be applied to the frontend. Set the frontend domain's target port to the service's actual `PORT`.
