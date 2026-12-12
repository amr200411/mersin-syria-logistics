# Backend Authentication & Security Environment Configuration

Do **not** commit real secrets to Git or prefix server-only secrets with `NEXT_PUBLIC_`.

## Required Variables

- `NEXT_PUBLIC_SUPABASE_URL` — Supabase project URL (public).
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — Supabase publishable/anon key (public).
- `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) — **Server-only** Supabase secret/service-role key used exclusively by `src/lib/supabase/admin.ts` for Auth Admin user provisioning, ban synchronization, and login timestamp updates.
- `AUTH_COOKIE_SECRET` — **Server-only** high-entropy secret (minimum 32 characters; 64 hex chars recommended) used to HMAC-SHA256 sign `msl_last_activity` cookies bound to the authenticated user ID.
  - **Fail-closed behavior:** If `AUTH_COOKIE_SECRET` is missing or shorter than 32 characters, login, proxy session refresh, and protected route authorization fail closed.
  - **Generate securely (Node.js):**
    ```bash
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    ```
  - **Generate securely (PowerShell):**
    ```powershell
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    ```

## Optional Security & Rate-Limiting Variables

- `AUTH_IDLE_TIMEOUT_SECONDS` — Sliding inactivity timeout in seconds (positive integer up to `86400`; defaults to `1800` = 30 minutes).
- `AUTH_ALLOWED_ORIGINS` — Optional comma-separated list of allowed origins (e.g., `https://app.example.com,https://staging.example.com`) in addition to the request's host origin for strict same-origin validation on mutating routes.
- `RATE_LIMIT_REDIS_REST_URL` and `RATE_LIMIT_REDIS_REST_TOKEN` — Optional shared Redis REST endpoint and bearer token (Upstash-compatible `/pipeline` REST API) for multi-instance rate limiting on `/api/auth/login`, `/api/auth/mfa/challenge`, and `/api/auth/mfa/verify`.
  - **Limitation when unconfigured:** No in-memory rate limiter is used because per-process memory does not enforce limits across multiple serverless/container instances. When these variables are unset, rate limiting falls back to Supabase Auth's built-in rate limits.
- `AUTH_LOGIN_RATE_LIMIT_MAX` / `AUTH_LOGIN_RATE_LIMIT_WINDOW_SECONDS` — Defaults: `10` attempts per `300` seconds.
- `AUTH_MFA_RATE_LIMIT_MAX` / `AUTH_MFA_RATE_LIMIT_WINDOW_SECONDS` — Defaults: `5` attempts per `300` seconds.
