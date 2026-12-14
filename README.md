# Secure Student Academic Record Portal

React/TypeScript frontend and Express API backed by SQLite. Students view their own courses and results; department staff register courses and enter scores; administrators manage accounts, the academic catalogue and audit logs. Sign-in requires a password and a six-digit OTP.

## Local development

Requires Node.js 20 or later and npm. From the project root:

```sh
npm --prefix backend ci
npm --prefix frontend ci
cp .env.example backend/.env
```

Edit `backend/.env`: set `JWT_SECRET` to a private random value of at least 32 characters (`openssl rand -hex 32`). Use `NODE_ENV=development` locally; development OTPs appear in the backend terminal. SQLite needs no separate database server. `DATABASE_PATH` defaults to `backend/data/academic_portal.db`; relative paths are resolved from the process working directory.

```sh
cd backend
npm run db:migrate
BOOTSTRAP_ADMIN_LOGIN=portal-admin \
BOOTSTRAP_ADMIN_EMAIL=admin@example.edu \
BOOTSTRAP_ADMIN_NAME='Portal Administrator' \
BOOTSTRAP_ADMIN_PASSWORD='replace-with-a-private-password' \
npm run bootstrap-admin
npm start
```

Alternatively, explicitly set `ADMIN_LOGIN_ID`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` on the backend. Startup creates or synchronizes that administrator from these variables; changes take effect after restarting. Sign-in still requires email OTP.

Bootstrap requires a password of at least 12 characters and at most 72 UTF-8 bytes. It never overwrites an existing login. Migrations do not create default accounts or passwords. Previously created accounts retain their credentials; reset any old default password with `RESET_ADMIN_LOGIN` and `RESET_ADMIN_PASSWORD` using `npm run reset-admin-password` from `backend`.

In another terminal, from the project root:

```sh
npm --prefix frontend start
```

Open `http://localhost:3000`. The frontend defaults to `/api`; Vite proxies local `/api` requests to `http://localhost:5000`. For separate production services, set `VITE_API_URL=https://<backend-domain>/api` before rebuilding the frontend. A backend origin without `/api` is normalized automatically. Administrators create departments, programmes, semesters and sessions before courses and student accounts. Staff accounts need a department matching the student's programme department. Course registration checks programme, level, department and semester; grades require an existing registration. Changes exceeding five points require a reason.

## Checks

```sh
npm --prefix backend test
npm --prefix frontend run build
npm --prefix frontend run test:browser
```

Browser checks use installed Google Chrome on macOS, `CHROME_EXECUTABLE_PATH` when provided, or Playwright Chromium (`cd frontend && npx playwright install chromium`). They start isolated local services on port 3100.

API regression tests use an isolated in-memory SQLite database and cover weighted GPA/CGPA, student isolation, registration and grading, OTP lockout/reuse, administrator authorization, account creation, session revocation, health checks and CORS.

## Docker

Copy `.env.example` to `.env` in the project root, set a private `JWT_SECRET`, and run:

```sh
docker compose up --build
```

Open `http://localhost:3000`. SQLite is persisted in the `portal_data` volume. The migration service runs before the API. Bootstrap an administrator with the same environment variables shown above using `docker compose exec -e BOOTSTRAP_ADMIN_LOGIN=... -e BOOTSTRAP_ADMIN_EMAIL=... -e BOOTSTRAP_ADMIN_PASSWORD=... backend npm run bootstrap-admin`.

For production, set `NODE_ENV=production`, the exact `CORS_ORIGIN`, `VITE_API_URL=/api`, and valid `BREVO_API_KEY` and `BREVO_FROM_EMAIL` for OTP delivery. Production sign-in fails if email delivery is not configured; codes are never printed in production. Terminate HTTPS at the deployment ingress. Back up the SQLite volume and use a single backend instance; this configuration does not use PostgreSQL.

`npm start` initializes the SQLite schema before accepting requests. `GET /api/health` checks the database. Access tokens expire after two hours. Suspension, password resets and role changes revoke existing access. Administrator changes use the current authenticated admin session, without additional password or OTP prompts. Academic identity is read-only for students; they can update their phone and change their password.

The documents in `docs/` describe earlier project designs and may reference PostgreSQL, SMTP or workflows that differ from this SQLite implementation. This README and executable tests describe the current setup.

Catalogue changes return validation errors for invalid or duplicate entries. Registered courses retain their credit units, programme, level and semester so edits cannot change historical GPA. Create a replacement course when these academic fields change. Set `TRUST_PROXY=1` only behind a single trusted reverse proxy (Compose sets this for its Nginx service).
