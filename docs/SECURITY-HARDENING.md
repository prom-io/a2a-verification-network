# Security Hardening

This document summarizes hardening controls added to `a2a-verification-network`.

## Threat model

Primary risks:

- Unauthorized access to verification mutations.
- Replay and session abuse on token lifecycle endpoints.
- Cross-site request forgery against browser-based operator panels.
- Input-based payload injection in validator/job metadata.

## Controls

### Authentication and authorization

- JWT access token validation via `JwtStrategy` + `JwtAuthGuard`.
- Role checks via `RolesGuard` and `@Roles(...)` metadata.
- Public endpoint bypass via `@Public()`.

### Token lifecycle

- `RefreshTokenService` issues access/refresh pairs.
- Refresh token rotation revokes the previous token.
- In-memory revocation list blocks replay after rotation/revoke.

### Credential handling

- `PasswordService` hashes with `scrypt` (`N=16384`, `r=8`, `p=1`).
- Verification uses constant-time `timingSafeEqual`.
- Helper includes basic password strength checks.

### Request protection

- `SecurityHeadersMiddleware` sets defensive browser headers:
  - `X-Content-Type-Options`
  - `X-Frame-Options`
  - `Content-Security-Policy`
  - `Strict-Transport-Security`
- `CsrfMiddleware` enforces signed double-submit tokens on mutating requests.
- `SanitizePipe` strips HTML/script-style payload content.

### Rate and abuse limits

- Dual-tier throttling via `@nestjs/throttler`.
- Health/readiness remain exempt where operationally required.

## Operational recommendations

- Rotate JWT/CSRF secrets per environment.
- Persist refresh token revocation for multi-instance deployment.
- Wire audit logs to centralized SIEM and alert on role/CSRF violations.

## Emergency pause

`POST /ops/pause` with `{ scope, reason, actor }` stops, on every instance
within `PAUSE_REFRESH_MS`:

| scope | effect |
| --- | --- |
| `job_intake` | `POST /jobs` answers 503 with the reason |
| `verdict_posting` | no verdict is decided or published: accepted jobs wait in the queue, commit-reveal rounds keep their reveals, finalize answers 503, the queue drain and the timeout sweep do nothing |
| `all` | both |

Reads, disputes, appeals, evidence and webhook deliveries keep working.
`POST /ops/resume` lifts it; `GET /ops/pause` and `GET /health` show it. When
the API itself cannot be trusted, `EMERGENCY_PAUSE=all` (or a list of scopes)
pauses from the environment; such a pause is only lifted by removing the
variable and restarting.

## Startup validation on mainnet

With `NETWORK_PROFILE=mainnet` the service checks its environment before any
module starts (`src/config/config-validation.ts`) and refuses to boot, listing
every problem at once, when it finds:

- `NODE_ENV` other than `production`;
- a missing, development or testnet `CHAIN_ID`, or one that differs from
  `PROM_MAINNET_CHAIN_ID`;
- an RPC URL that is local or not https/wss;
- no signer key, or one of the published anvil/hardhat keys;
- a missing, zero or duplicated contract address;
- confirmations below 12, a finality timeout under a minute, a fee cap of 0;
- a missing, repository-default or short (under 32 characters) JWT, CSRF or
  webhook signing secret, or one secret used for both JWT and CSRF;
- `WEBHOOK_ALLOW_PRIVATE_TARGETS=true`, or a payment rail callback without
  https or without its own secret;
- a default database password, the `postgres` superuser, or
  `DATABASE_SYNCHRONIZE=true`;
- `SLASHING_ENABLED=false`, or no explicit `VALIDATOR_MIN_STAKE_WEI`;
- CORS origins that are missing, wildcards, local or plain http; HSTS off;
  test-sized rate limits.

`local` and `testnet` are not checked: their defaults are what is refused here.
