# Andromeda Cantina

A full-fledged single-file TypeScript snippet and HTTP endpoint hosting service built with [Persei](../../README.md) and [Andromeda](https://tryandromeda.dev).

## Features

- **Script snippets** executed in isolated Andromeda subprocesses with timeout protection and captured `stdout`/`stderr`.
- **Live HTTP endpoints** (`export default (req: Request) => Response`) served at `/x/@username/slug` and subpaths for any HTTP method.
- **Interactive workbench** with a Preact island editor, built-in HTTP request tester, run history, and revision snapshots with restore.
- **Accounts and sharing** with username/password auth, optional GitHub OAuth, public/private visibility, starring, forking, and user profiles (`/@username`).
- **Secret environment variables** per user (`/settings/env`), injected into the owner's snippet runs via `andromeda:process`.

## Running locally

```bash
cd examples/cantina
andromeda run server.tsx
```

Open `http://localhost:8095`.

### Optional environment variables

- `PORT` (default `8095`)
- `PUBLIC_ORIGIN` (default `http://localhost:8095`)
- `SESSION_SECRET` (required when `APP_ENV=production`)
- `DB_PATH` (default `./cantina.sqlite`)
- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (enables GitHub OAuth sign-in)
- `CANTINA_SCRIPT_TIMEOUT_MS` (default `5000`)
- `CANTINA_HTTP_TIMEOUT_MS` (default `8000`)
