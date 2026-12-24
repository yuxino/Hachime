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
  <p><a href="https://hachime.yuxino.cn"><strong>Website</strong></a> · <a href="docs/usage.md">User guide</a> · <a href="docs/deployment.md">Deployment</a> · <a href="https://github.com/yuxino/Hachime/issues">Issues</a></p>
  <p><a href="README.md">简体中文</a> · <strong>English</strong></p>
</div>

Hachime turns a static build into a live site you can switch and roll back with confidence. A single Node.js process serves the release gateway, web console and first-start setup wizard. After uploading `dist/`, use the console to bind domains, switch versions, add a passcode, enable shared scripts and review visits.

Publishing takes three commands, with no storage credentials on the build machine:

```bash
npm install -g hachime
hachime login --api http://localhost:2003/api/v1 --release-token <release-token>
hachime deploy dist --project demo-site
```

![Hachime project workspace](docs/images/projects.png)

## Highlights

- **Immutable releases.** Every deploy creates a separate version with a preview address. Activate, conditionally roll out or roll back without uploading the files again.
- **Domains and access control.** Projects get subdomains under your release root domain or custom domain bindings. Each project can be public, passcode-protected or offline.
- **Shared script library.** Manage scripts and their parameters in one place, then enable them per project and choose where the server injects them. No site rebuild is needed.
- **Visit analytics.** When enabled with MySQL 8, Hachime adds a same-origin collector to hosted HTML and shows traffic sources, pages, devices and visitor journeys in the console.
- **Build-friendly delivery.** The `hachime` CLI supports local builds and npm distribution. Build artifacts are uploaded through short-lived URLs, so object-storage credentials stay on the server.

## Quick start

Requires Node.js 22.12 or later. SQLite uses `better-sqlite3`; on Linux, install `python3`, `make` and `g++` before installing from source.

```bash
git clone https://github.com/yuxino/Hachime.git
cd Hachime
npm install
npm run build
npm start
```

Open `http://localhost:2003` and enter the one-time **Setup Token** printed by the server. The wizard starts with SQLite and Local Disk by default; data is stored in `data/` at the repository root. At the end of setup, copy the Admin Token, Release Token and login command shown once on screen.

Docker works from a fresh checkout too:

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d
docker logs hachime
```

Open `http://localhost:2003` and finish setup. Container data is kept in the `hachime-data` volume. For MySQL, HTTPS, backup and upgrades, see [Deployment](docs/deployment.md).

## Publish your first site

The `hachime` CLI requires Node.js 20 or later. The `login` command above stores the server URL and release token. Add an Admin Token as well if you want to manage projects from the terminal.

```bash
npm install -g hachime
hachime login --api http://localhost:2003/api/v1 \
  --release-token <release-token> \
  --admin-token <admin-token>
cd your-site
hachime deploy dist --project demo-site
```

The artifact directory must contain an entry HTML file (`index.html` by default). A regular deploy activates the new version when it completes. Use `hachime versions` to inspect history and `hachime rollback demo-site <version>` to return to a specific release. You can run `npx hachime` instead of a global install. To run a CLI built from this repository, replace `hachime` with `node packages/cli/dist/cli.js`.

## Documentation

- **Getting started:** uploads, domains, passcodes, scripts, analytics and CI are covered in the [User guide](docs/usage.md).
- **Running in production:** runtime requirements, persistent data, MySQL, object storage, HTTPS, configuration, backup and upgrades are covered in [Deployment](docs/deployment.md).
- **CLI and CI:** commands, flags, environment variables and a GitHub Actions example are in the [CLI reference](packages/cli/README.md).
- **How it works:** see [Architecture](docs/architecture.md) for the request path and data model, and [Security](SECURITY.md) for credentials, the passcode gate and security boundaries.

Found a problem or have a documentation improvement? Open an [issue](https://github.com/yuxino/Hachime/issues).

---

<p align="center"><a href="LICENSE">MIT</a> © 2026 yuxino</p>
