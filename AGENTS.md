# Agent guide — Baybound

Read this first, then [`docs/PLAN.md`](docs/PLAN.md). The plan is the source of truth for scope,
architecture, status, next actions, and the decision log. This file covers how to work in the
repo.

## What this is

Baybound is an unofficial BART transit app (trip planner, fares, live departures, train map,
alerts) whose flagship feature is **Train Sync**: two riders from different stations end up on
the same train, with live re-planning when delays happen. It's a Turborepo + pnpm monorepo in
TypeScript. One maintainer works on it with AI coding agents.

## Where things stand

See **PLAN.md §1 (Status)** for the current state. In short: Phases 0 and 1a are done. The next
step is to refresh the GTFS data (this needs the maintainer's go-ahead) and then build Phase 1b
(`bart-math`). After that come the backend (1c) and the web portal (Phase 2).

## Repo map

| Path | What it is |
| --- | --- |
| `packages/bart-config` | Shared tsconfig (strict), ESLint flat config, Prettier |
| `packages/bart-data` | GTFS refresh pipeline (`src/pipeline/`), Zod schemas (`src/schemas.ts`), checked-in dataset (`generated/`). See its [README](packages/bart-data/README.md) |
| `packages/bart-math` | Pure transit logic. **Phase 1b target, currently a stub** |
| `apps/backend` | Express app with only `/health` so far. Phase 1c target |
| `docs/PLAN.md` | The plan (canonical) |
| `docs/plan.html` | The maintainer's published plan page; must render the same content as PLAN.md |
| `docs/archive/` | Superseded documents, kept verbatim for history |

## Commands

```bash
pnpm install
pnpm check          # lint + typecheck + test + build across the workspace (what CI runs)
pnpm test           # tests only
pnpm refresh-data   # re-download BART GTFS and regenerate packages/bart-data/generated (network!)
pnpm --filter @baybound/bart-data refresh -- --from-file path/to/google_transit.zip   # offline
```

## Working agreements

1. **Ask before touching BART's live services.** That includes `pnpm refresh-data`, the legacy
   API, and GTFS-RT. Get the maintainer's go-ahead first. Tests never touch the network;
   they run against the checked-in dataset and synthetic fixtures. Installing npm packages
   is fine.
2. **Never use BART's logo, trademarks, or official map graphic.** The app is unofficial.
3. **No personal data on the server, no accounts, no database.** User preferences stay on the
   device. Don't add Postgres, Redis, Docker, or auth. The dev machine can't run Docker, and
   the architecture deliberately has no infrastructure (PLAN.md §4).
4. **All transit logic goes in `bart-math` as pure functions**
   `(staticData, overlay, params) → result`. The backend and clients stay thin. Derive stations,
   transfers, and lines from data; never hard-code them.
5. **Never hand-edit `packages/bart-data/generated/*.json`.** Change the pipeline and
   regenerate. Validation runs before any file is written, so a bad feed can't land.
6. **`pnpm check` must be green before committing.** It's a solo project: commit straight to
   `main` and push. Commit subjects follow the pattern `Phase 1b: <what>`. Don't commit `.env`
   (it holds the real `BART_API_KEY`).
7. **Keep the docs current.** When you finish a phase or make a decision, update PLAN.md (§1
   status, the relevant section, and §12 decision log) and `docs/plan.html` in the same
   commit. Claude sessions running as the maintainer should also republish `docs/plan.html`
   to the existing plan artifact (its URL is in the maintainer's local Claude memory) rather
   than creating a new one.
8. **Ask the maintainer for product, design, and scope decisions** rather than guessing. That
   includes the open sync-flow UX, the logo, hosting choices, and timeline changes.

## Conventions

- ESM everywhere. TypeScript strict with `noUncheckedIndexedAccess` and
  `verbatimModuleSyntax` (use `import type`). Workspace packages export TypeScript source
  directly; the backend's tsup bundles them.
- Zod schemas are the single source of truth for data shapes. Types come from `z.infer`.
- **Money:** integer cents. **Times:** seconds since midnight of the service day; values can
  exceed 86,400 for post-midnight trips. **Dates:** GTFS `YYYYMMDD` strings.
- Tests: Vitest, colocated as `*.test.ts`. Data-dependent tests should assert invariants
  ("every trip's platforms resolve"), not snapshot specific trips that a feed refresh would
  change.
- Comments explain constraints the code can't show. Match the existing density.

## Environment gotchas

- The dev machine runs **Windows 10 + PowerShell**, Node 24, and pnpm 10. Git warns that CRLF
  will replace LF; that's harmless.
- Windows PowerShell 5.1's `Set-Content`/`Out-File` add a UTF-8 BOM. Don't rewrite JSON or
  `package.json` files with them; use the editor tools or a BOM-free writer.
- `.env` (gitignored) holds the maintainer's registered `BART_API_KEY`. `.env.example` has the
  public demo key.
