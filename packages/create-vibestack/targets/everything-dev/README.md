# my-vibestack-app

An everything-dev app whose business core is a vibestack spec: stories and
rules in `spec/counter/index.md`, a generated, simulated and proved machine
in `apps/app/api/gen/`, and the app doing what a model cannot — storage, the
typed API surface (`apps/app/api/`), pages (`apps/app/ui/`), composition
(`apps/app/bos.app.ts`).

## Commands

```
pnpm check      prove the spec, typecheck, run tests and conformance drivers
pnpm dev        boot the runtime (host, auth, API, UI — SSR by default)
pnpm build      build everything the deploy needs (bos build)
pnpm deploy     deploy the app (bos deploy)
pnpm gen        regenerate gen/ from the spec (never edit gen/)
pnpm studio     read and edit the spec in Vibestack Studio
```

`bos` / `pnpm dev` / `pnpm build` run inside `apps/app/` — the everything-dev
app. The spec, its lockfile and the check run at this root.

The spec is the contract: change a rule in `spec/counter/index.md`, run
`pnpm check`, and the lockfile records what moved for review (`pnpm accept`
with sign-off). The API's routes dispatch through the generated machine
(`enabled` guard → `step` transition), so the API can only do what the rules
allow; refusals become typed `BAD_REQUEST` errors. Persisted state rehydrates
through `parseState`, which refuses invariant-breaking state.

## Layout

- `apps/app/bos.app.ts` — the authored runtime: extends the base, mounts the
  `api` and `ui` workspaces
- `apps/app/api/` — the app's API workspace (an every-plugin module):
  `src/contract.ts` declares the counter routes, `src/service.ts` wraps the
  generated machine with PGlite storage, `test/` holds the journey test and
  the conformance driver, `gen/` is the proved machine
- `apps/app/ui/` — the app's UI workspace: the counter page over the typed
  API client, styled with semantic tokens
- `spec/` — the stories and rules this app is proved against

## Composition

`apps/app/bos.app.ts` names the base runtime to extend, the platform release
pin, the app's account and domain, and its `api`/`ui` workspaces. Set
`account`, `domain` and `extends` to your own runtime before publishing. Dev
secrets live in `apps/app/.env` (`BETTER_AUTH_SECRET`,
`AUTH_ALLOW_PGLITE_DEFAULT`, `COUNTER_DATABASE_URL`).
