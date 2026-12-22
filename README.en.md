<div align="center">
  <img src="docs/images/logo.png" width="112" alt="Hachime">
  <h1>Hachime</h1>
  <p>A self-hosted gateway for publishing static frontend sites.</p>
  <p>
    <a href="https://github.com/yuxino/Hachime/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/yuxino/Hachime/ci.yml?style=flat&amp;logo=githubactions&amp;logoColor=white&amp;branch=main&amp;event=push&amp;label=CI" alt="CI status on main"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yuxino/Hachime?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license"></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.12-555?style=flat&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+"></a>
  </p>
  <p><a href="https://hachime.yuxino.cn"><strong>Website</strong></a> · <a href="docs/deployment.md">Deployment</a> · <a href="https://github.com/yuxino/Hachime/issues">Report an issue</a></p>
  <p><a href="README.md">简体中文</a> · <strong>English</strong></p>
</div>

Hachime serves the release gateway, web console and first-start setup wizard in one process. The `hachime` CLI and GitHub Actions upload builds without storage credentials. Run it with Node.js, or with Docker.

![Setup wizard](docs/images/setup-wizard.png)

## Quick start

Requires Node.js 22.12 or later. SQLite uses `better-sqlite3`; on Linux, install `python3`, `make` and `g++` first.

```bash
git clone https://github.com/yuxino/Hachime.git
cd Hachime
npm install
npm run build
npm start
```

The first start prints a one-time Setup Token in the terminal. Open `http://localhost:2003` and finish setup with that token. Choose SQLite and Local Disk for a zero-configuration start. Data is stored in `data/` at the repository root by default.

Copy the Admin Token, Release Token and login command shown once at the end. npm lists `hachime@0.1.0` as public, but that published tarball still installs the `mofu` command and still points at the old homepage and repository. Until a new release is published, use the CLI built from this repository:

```bash
node packages/cli/dist/cli.js login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
node /path/to/Hachime/packages/cli/dist/cli.js deploy dist --project demo-site
```

Docker remains available:

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d
docker logs hachime   # prints the one-time Setup Token
```

## Features

- CLI and GitHub Actions deploys through presigned uploads, so storage keys never leave the server.
- Immutable versions with per-version preview addresses, instant switching, staged rollout and rollback.
- Project subdomains under a root domain, plus custom domain bindings.
- Built-in monochrome passcode gate. A custom `auth` project overrides the built-in page.
- Script injection and lightweight visit analytics.

![Projects](docs/images/projects.png)

![Versions](docs/images/versions.png)

## Storage and databases

| Database | Local Disk | Aliyun OSS | Tencent COS | Cloudflare R2 | S3 compatible |
| --- | --- | --- | --- | --- | --- |
| SQLite | yes | yes | yes | yes | yes |
| MySQL 8 | yes | yes | yes | yes | yes |

SQLite with Local Disk needs no external service. See [docs/deployment.md](docs/deployment.md).

## HTTPS and wildcard domains

Put Hachime behind a reverse proxy that forwards the original `Host` header. Templates: [deploy/Caddyfile.example](deploy/Caddyfile.example) and [deploy/nginx.example.conf](deploy/nginx.example.conf).

## CLI

```text
hachime login       save the server address and tokens in ~/.hachime/config.json
hachime deploy      upload a build directory
hachime ls          list projects
hachime versions    list versions of a project
hachime rollback    switch back to an earlier version
hachime pass        turn the passcode gate on or off
hachime rm          delete a project and its files
hachime init        write a GitHub Actions workflow
```

![CLI](docs/images/cli.png)

## Docs

- Custom gate page: deploy a project named `auth`.
- Storage drivers: `apps/server/src/services`.
- GitHub Actions: `hachime init`, or the composite action in `packages/cli/action.yml`.
- Architecture notes: [docs/architecture.md](docs/architecture.md).
- Security: [SECURITY.md](SECURITY.md).

---

<p align="center"><a href="LICENSE">MIT</a> © 2026 yuxino</p>
