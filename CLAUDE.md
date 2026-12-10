# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

GridFlow · 格流（研发项目管理与交付工作台）：a Grid-first web tool replacing spreadsheet-based sprint planning, plus a resource ledger (服务器/域名/云账号/小程序 assets) and Aliyun Yunxiao (Codeup/Flow) integration. UI text, error messages, and commit messages are in Chinese. Product specs live in `docs/PRD.md` and `docs/PRD-assets-ledger.md`.

## Commands

pnpm monorepo (Node ≥ 20, pnpm 11). Run from the repo root:

```bash
pnpm install --config.dangerouslyAllowAllBuilds=true   # needed so prisma/esbuild postinstall scripts run
pnpm dev            # shared (tsc --watch) + server (tsx watch, :3001) + web (vite, :5173) in parallel
pnpm dev:server     # server only
pnpm dev:web        # web only (proxies /api → 127.0.0.1:3001)
pnpm typecheck      # shared → server → web; this is the main verification step
pnpm build          # shared → server → web (order matters)
pnpm db:generate    # prisma generate (run after editing schema.prisma)
pnpm db:push        # prisma db push to local DB
pnpm db:seed        # seed default projects & admin (set DEFAULT_ADMIN_PASSWORD in .env or save generated password)
```

There is no test suite and no linter configured; verify with `pnpm typecheck` and by running the app.

Local setup: `cp .env.development.example apps/server/.env` and set `DATABASE_URL`. `docker-compose.dev.yml` provides a MySQL 8 on host port `33066`. Production uses root `.env.production` loaded by `docker-compose.yml` (`docker compose up -d --build`); `Dockerfile.runtime` (select via `DOCKERFILE=Dockerfile.runtime`) only copies pre-built `apps/` for CI-built deploys.

## Production Pipeline Deploy

- Aliyun Yunxiao Flow pipeline: configurable via `DEPLOY_PIPELINE_ID`, `DEPLOY_PIPELINE_NAME`, and `YUNXIAO_ORG_ID`.
- One-click CLI trigger: `pnpm deploy:prod` (implemented in `scripts/deploy-prod.mjs`). Reads credentials from `.env.deploy.local` (git-ignored, template in `.env.deploy.example`) or shell env (`YUNXIAO_PAT` for direct Yunxiao OpenAPI, or `PM_USERNAME` + `PM_PASSWORD` / `PM_TOKEN` via `POST /api/yunxiao/flow/pipelines/:id/runs`).
- Supports `--branch <name>`, `--comment <text>`, `--no-wait`, `--dry-run`. By default it triggers `main` and polls until completion.

## Architecture

- `packages/shared` — enums, DTO types, and enum display metadata (labels/colors) shared by server and web. Consumed via its compiled `dist/`, so it must be built (or running in watch via `pnpm dev`) before server/web typecheck sees changes.
- `apps/server` — Fastify 5 + Prisma 6 (MySQL), ESM (`"type": "module"`, imports use `.js` suffixes).
  - `src/app.ts` registers every module explicitly (`await xxxRoutes(app)`); each `src/modules/<name>/routes.ts` exports one function that declares full `/api/...` paths. A new module must be added there.
  - Auth: `src/plugins/auth.ts` decorates `app.authenticate` and `app.requireAdmin`, used as `preHandler`. `authenticate` re-reads the user from DB on every request (deactivated users get 401). Roles are only `ADMIN` / `MEMBER`; admin-only fields (e.g. webhooks, secrets) are nulled in responses for members.
  - Request bodies are validated with zod schemas defined at the top of each routes file. Errors are returned as `{ message }` by the global error handler; the web client toasts `message` automatically.
  - In production the server also serves `apps/web/dist` with SPA fallback (single container on :3001).
  - `SystemSetting` (key/value table) holds runtime config edited from the Settings page — Yunxiao org config and Huawei OBS storage config (`modules/storage`) — rather than env vars.
  - Secrets: `lib/crypto.ts` AES-256-GCM. Yunxiao PATs use `YUNXIAO_TOKEN_SECRET` (falls back to a key derived from `JWT_SECRET`); asset credentials use `ASSET_SECRET_KEY`. Changing these keys makes stored secrets undecryptable.
  - Work item codes `REQ/BUG/OTH-YYYYMMDD-XXXXXX` come from `lib/code-gen.ts`.
  - Excel import (`modules/excel/importer.ts`) is tailored to the legacy `2026-12迭代计划排期.xlsx` layout (merged cells, cross-sheet merge by ID, `@成员` cleanup); `modules/assets/importer.ts` is the asset-ledger equivalent.
- `apps/web` — Vue 3 + Vite + Element Plus + UnoCSS + Pinia + ECharts. `@` aliases `src/`.
  - `src/api/client.ts` axios instance (`baseURL: '/api'`, token in `localStorage.pm_token`, 401 → redirect to `/login`); typed API wrappers in `src/api/index.ts` and `src/api/assets.ts`.
  - `stores/workspace.ts` caches projects/users/sprints/modules globally; refresh it after mutating those entities.
  - Routes in `src/router/index.ts` use `meta.requiresAdmin` for admin pages; sidebar groups live in `layouts/MainLayout.vue`.
  - The core grid UX (inline add with Enter, click-to-edit cells, paste-to-create rows, grouping by 项目 → 功能模块) lives in `components/grid/`.

## Database schema changes (important)

The schema is defined twice and both must stay in sync:

1. `apps/server/prisma/schema.prisma` — for the Prisma client (`pnpm db:generate`).
2. `apps/server/src/lib/db-migrations.ts` — `DDL_MIGRATIONS`, the authoritative versioned DDL registry used in production.

On every server start, `lib/db-bootstrap.ts` (`ensureDatabaseSchema`, controlled by `AUTO_MIGRATE_DDL`, default on) takes a MySQL `GET_LOCK`, inspects `information_schema`, and idempotently creates missing tables/columns/indexes/foreign keys/column-type changes, recording applied IDs in `_app_schema_migrations`. Production never runs `prisma db push`.

When adding a table, column, index, or FK: update `schema.prisma`, then **append** a new entry to the end of `DDL_MIGRATIONS` (id format `YYYYMMDD_NNN_description`). Don't edit already-shipped migration entries. Column `definitionSql` used for ALTER self-healing should include a `DEFAULT` for `NOT NULL` columns so it can be added to tables with existing rows.
