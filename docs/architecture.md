# Architecture

Hachime is a single Node.js process.

- `apps/server`: HTTP gateway and control plane. It resolves the project from the `Host` header, serves the active version, applies the passcode gate, injects scripts and records analytics events.
- `apps/console`: React console and setup wizard, built to static files and served by the server.
- `packages/cli`: the `hachime` CLI and a composite GitHub Action.

## Data

All persistent state lives under `MOFU_DATA_DIR` (`/data` in Docker, `./data` when started with `npm start` from a source checkout): the instance configuration written by the setup wizard, the SQLite database, local site files and task records. MySQL 8 can replace SQLite. The server can also run without Docker after `apps/console` and `apps/server` are built.

## Storage drivers

`local`, `aliyun-oss`, `tencent-cos`, `cloudflare-r2` and `s3`. Uploads from the CLI use presigned URLs issued by the server, except for Local Disk, where the server receives the files directly.

## Passcode gate

When a project requires a passcode, unauthenticated requests receive HTTP 401 and the gate page. If a project named `auth` is deployed, its page is used; otherwise the built-in monochrome page is served. A correct passcode sets a signed cookie.

## Releases

Each deploy creates an immutable version. Activating or rolling back a version only changes which version is served, so switching is immediate. Version preview addresses use `<project>-v<version>.<root domain>`.

## Extension points

- Custom gate UI through the `auth` project.
- Script library entries injected into hosted pages.
- Optional GitHub integration, enabled by `MOFU_GITHUB_OWNER`.
