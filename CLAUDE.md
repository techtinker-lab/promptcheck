# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Read [AGENTS.md](AGENTS.md) first** — it holds the binding rules for UI/UX (dark mode, status colors), stack choices, strict typing (no `any`), privacy/LGPD constraints, i18n, security (token hashing, auth cookies, CORS, rate limits) and Conventional Commits (scopes: `api`, `web`, `cli`, `shared`). [docs/arquitetura.md](docs/arquitetura.md) is the technical source of truth (data model, drift rule, routes, payloads) and wins over `docs/requisitos.md`. Docs, comments and user-facing strings are mostly in Portuguese.

## Commands

pnpm monorepo (`packageManager: pnpm@12.14.0`, Node ≥ 20). Run from the repo root unless noted.

```bash
pnpm install
pnpm run lint            # biome check . (lint:fix / format to write)
pnpm run typecheck       # tsc --noEmit in every package
pnpm test                # vitest run at root — picks up tests from ALL packages
pnpm run build           # packages/* first, then apps/*

# Single test file / single test
pnpm vitest run packages/cli/tests/assertions.test.ts
pnpm vitest run -t "name of the test"

# Control Plane (needs Postgres)
pnpm run db:up                                   # docker compose: Postgres 16
pnpm --filter @promptcheck/api run db:push       # sync Drizzle schema to DB (db:generate / db:migrate also exist)
pnpm run db:seed                                 # runs apps/api/src/db/seed-local.ts
pnpm run dev                                     # API :3333 + web :5173 (vite proxies /api → :3333); dev:api / dev:web for one side

# CLI without building (cwd becomes packages/cli, so pass -c for the yaml)
pnpm --filter @techtinker/promptcheck dev test --no-upload -c <path/to/promptcheck.yaml>
```

`apps/api/src/config/env.ts` supplies dev defaults for every variable (`DATABASE_URL`, `JWT_SECRET`, `COOKIE_SECRET`, …), so the API and its tests start without a `.env`. Only `docker-compose.prod.yml` makes the secrets mandatory.

There is no vitest config file; vitest runs with defaults from the root. `apps/api/tests/e2e-live-flow.test.ts` hits a real Postgres via `DATABASE_URL` (CI provisions one and runs `db:push --force` first) — it will fail locally without the DB up and schema pushed. CI order: lint → typecheck → db:push → test → build.

Biome style: 2-space indent, single quotes, semicolons, trailing commas es5, line width 100, `noExplicitAny` is an error.

## Architecture

Two planes sharing one contract package:

- **`packages/shared`** (`@promptcheck/shared`, private) — Zod schemas for every payload exchanged CLI ↔ API ↔ Web (`src/schemas/*`), error codes (`src/errors/codes.ts`), `canonicalHash` (SHA-256 of canonicalized content, used for `prompt_hash`/schema hashes), JSONPath helper, and `detectSecrets`. It is consumed as **raw TS source** (exports point at `src/index.ts`, no build step). Never redefine these types elsewhere.

- **`packages/cli`** (`@techtinker/promptcheck`, published to npm, binary `promptcheck`) — Execution Plane. Built with tsup into `bin/cli.js`; `@promptcheck/shared` is a *devDependency* that gets bundled (`noExternal`), so the published package must not depend on it at runtime. Commands in `src/cli.ts`: `init`, `scan` (= `init --force`), `test`.
  - `scanner/code-scanner.ts` detects LLM calls in user source files and generates contracts; `init` writes `promptcheck.yaml` and, if a local Control Plane is reachable, provisions the project and writes `PROMPTCHECK_TOKEN` to `.env.local`.
  - `config/schema.ts` validates `promptcheck.yaml`; each contract needs one of `source_file` (Live Code Binding — prompt extracted from the app's real source at test time), `prompt`, or `prompt_file`.
  - Providers live in `providers/`: `registry.ts` maps each `provider` id to its env var(s), `base_url` requirement and adapter; `http.ts` holds the shared fetch/retry (only 429/5xx/timeout/network are retried); `schema-sanitize.ts` adapts JSON Schemas to each provider's structured-output limits (Ajv still validates the original). `openai.ts` is the generic chat-completions adapter reused by `azure_openai`, `maritaca` and `openai_compatible`; `bedrock.ts` uses the Converse API with Bedrock API keys or IAM creds signed by the in-house `aws-sigv4.ts` (no AWS SDK). Providers with composite credentials implement `resolve` in the registry. `init`/`scan` pick the AI provider for contract generation via `scanner/scan-provider.ts` and write it as the YAML `defaults`. `test.ts` resolves every selected contract's provider/key up front and exits 1 listing all problems before any call.
  - `commands/test.ts` → `runner/contract-runner.ts` (calls the contract's provider adapter, with `runner/concurrency.ts`) → Ajv schema validation + `runner/assertions.ts` → reporters (`reporter/terminal.ts`, `reporter/markdown.ts` for PR comments) → optional upload to the API.
  - Works fully standalone: drift is computed locally against `.promptcheck/baseline.json` (`runner/local-baseline.ts`) when not uploading.

- **`apps/api`** (`@promptcheck/api`) — optional self-hosted Control Plane. `src/app.ts` exports `buildApp()` (used by tests through `app.inject`), registers cookie/CORS/rate-limit, a custom JSON parser that keeps `rawBody`, and route modules under `/api/v1/*`. Actual layout is `src/modules/<domain>/<domain>.routes.ts` plus shared logic in `src/services/` (auth, drift, schema-validator) — not the `{routes,service,repository,schemas}.ts` split described in AGENTS.md. `src/modules/cli/cli.routes.ts` is the CLI-facing surface (Bearer project token): it runs `detectSecrets` on bodies (→ `422 PAYLOAD_CONTAINS_SECRET`), plus `detectPii` on `/runs` only (→ `422 PAYLOAD_CONTAINS_PII`; `/sync` carries synthetic fixtures), and validates with shared Zod schemas. Drift evaluation lives in `services/drift.service.ts` (`FINGERPRINT_CHANGED`, `PASS_RATE_DROPPED`, `LATENCY_INCREASED`). Env is Zod-validated at import time in `src/config/env.ts`. DB schema: `src/db/schema.ts` (Drizzle, postgres-js).

- **`apps/web`** (`@promptcheck/web`) — Vite + React dashboard. Feature folders in `src/features/*`, UI primitives in `src/components/ui`, API calls in `src/lib/api-client.ts` (TanStack Query), translations in `src/locales/{en,pt}.json` — every new UI string needs both.

The privacy boundary is the core invariant across all of this: only engineering metadata (hashes, JSON paths, rule/type names, latency, token counts, `system_fingerprint`) may cross from CLI to API — never prompt text, LLM output, case input values, or keys.
