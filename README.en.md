<div align="center">
  <img src="docs/images/logo.png" width="112" alt="Hachime">
  <h1>Hachime</h1>
  <p>A self-hosted gateway for publishing static frontend sites.</p>
  <p>
    <a href="https://github.com/yuxino/Hachime/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/yuxino/Hachime/ci.yml?style=flat&amp;logo=githubactions&amp;logoColor=white&amp;branch=main&amp;event=push&amp;label=CI" alt="CI status on main"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yuxino/Hachime?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license"></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.12-555?style=flat&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+"></a>
    <a href="https://www.npmjs.com/package/hachime"><img src="https://img.shields.io/npm/v/hachime?style=flat&amp;logo=npm&amp;logoColor=white&amp;label=cli" alt="hachime CLI on npm"></a>
  </p>
  <p><a href="https://hachime.yuxino.cn"><strong>Website</strong></a> · <a href="docs/deployment.md">Deployment</a> · <a href="https://github.com/yuxino/Hachime/issues">Report an issue</a></p>
  <p><a href="README.md">简体中文</a> · <strong>English</strong></p>
</div>

Hachime serves the release gateway, web console and first-start setup wizard in one process. After a static build is published, you can switch versions, bind domains, add a passcode, inject scripts and review visits. The `hachime` CLI and GitHub Actions upload builds without storage credentials. Run it with Node.js, or with Docker.

![Setup wizard](docs/images/setup-wizard.png)

## Features

- CLI and GitHub Actions deploy through presigned uploads, so storage keys stay on the server.
- Versions are immutable. Each version has its own preview address, with instant switching, staged rollout and rollback.
- Project subdomains under a root domain, plus custom domain bindings.
- Built-in monochrome passcode gate. A project named `auth` can replace the built-in page.
- Shared script library: write a script once, enable it per project, and the server injects it into hosted pages without rebuilding the site.
- Lightweight visit analytics. When enabled, hosted pages receive a same-origin collector script automatically.

![Projects](docs/images/projects.png)

![Versions](docs/images/versions.png)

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

Copy the Admin Token, Release Token and login command shown once at the end.

Docker is also available:

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d
docker logs hachime
```

`docker logs hachime` prints the one-time Setup Token. Open `http://localhost:2003` and finish the same setup.

## Publish a site

The CLI needs Node.js 20 or later. The current npm release is `hachime@0.1.1`, and the installed command is `hachime`.

```bash
npm install -g hachime
hachime login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
hachime deploy dist --project demo-site
```

You can also run `npx hachime` without a global install. When using a CLI built from this repository, replace `hachime` with `node packages/cli/dist/cli.js`.

## Scripts

The console Scripts page stores shared scripts. A new script starts disabled; you then choose the projects where it should run. When the server returns HTML, it inserts that project's enabled scripts at the start or end of `head`, or the start or end of `body`.

- One script can be enabled on several projects. A project can inherit the default on/off state and inject position, or override them.
- A script can declare `{{variable}}` parameters, and each project fills in its own values.
- Editing the shared script content affects every project that uses it. Per-project on/off, position and parameter changes take effect immediately.
- [`apps/server/scripts/library/version-update.html`](apps/server/scripts/library/version-update.html) is a sample: when the live version changes, the page asks the visitor to refresh. It is not installed automatically. Add it to the script library and enable it on a project.

Visit analytics uses its own collector script, configured separately from script library entries.

## Storage and databases

| Database | Local Disk | Aliyun OSS | Tencent COS | Cloudflare R2 | S3 compatible |
| --- | --- | --- | --- | --- | --- |
| SQLite | yes | yes | yes | yes | yes |
| MySQL 8 | yes | yes | yes | yes | yes |

SQLite with Local Disk needs no external service. MySQL, object storage, HTTPS and wildcard domains are covered in [docs/deployment.md](docs/deployment.md).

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

- Deployment, MySQL and object storage: [docs/deployment.md](docs/deployment.md)
- Custom gate page: deploy a project named `auth`
- Page-update sample: [apps/server/scripts/library/version-update.html](apps/server/scripts/library/version-update.html)
- GitHub Actions: `hachime init`, or the composite action in `packages/cli/action.yml`
- Architecture notes: [docs/architecture.md](docs/architecture.md)
- Security: [SECURITY.md](SECURITY.md)

---

<p align="center"><a href="LICENSE">MIT</a> © 2026 yuxino</p>
