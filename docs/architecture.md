# Architecture

**English** · [简体中文](architecture.zh-CN.md)

Hachime is a single Node.js process that combines a static-site gateway with a control plane. The same process also serves the built web console. The console, [CLI](../packages/cli/README.md) and composite GitHub Action coordinate releases through the API. For remote storage, the uploader can send files straight to the bucket with short-lived URLs. The server owns database writes.

## Components

| Component | Responsibility |
| --- | --- |
| `apps/server` | Express HTTP server, REST API under `/api/v1`, release gateway on project hosts, setup API, HTML transformations and analytics collection. |
| `apps/console` | React console and setup wizard. Built as static assets and served by the server for the configured management host. |
| `packages/cli` | `hachime` CLI for publishing, inspecting projects, rollback, passcode changes and project cleanup. Also exposes a composite Action for split reserve/build/release workflows. |
| `deploy/` | Docker Compose examples (SQLite or MySQL) and reverse-proxy templates. |

```mermaid
flowchart LR
    visitor[Visitor browser] --> proxy[HTTPS reverse proxy]
    operator[Web console] --> proxy
    cli[CLI or CI] --> proxy
    proxy --> server[Hachime process]
    server --> db[(SQLite or MySQL 8)]
    server --> local[(Local disk)]
    server --> bucket[(Remote bucket)]
    operator -. signed PUT .-> bucket
    cli -. signed PUT .-> bucket
```

The operator supplies a reverse proxy to terminate TLS and preserve the request hostname. A local installation can use HTTP directly.

## Request path

1. **Resolve the site.** For a project request, the gateway maps the `Host` header to a project and optional version using the configured release root domain or an enabled custom-domain binding.
2. **Choose a release.** A project normally serves its live build. Rollout rules can direct selected traffic to a candidate. A `pv-` hostname requires its own grant and stays pinned to one build. An environment requires a separate environment grant.
3. **Apply the access policy.** `offline` projects receive `503`. Protected (`passcode`) projects receive `401` plus the gate page until the browser presents a valid signed cookie. `public` skips only the passcode check. Any configured [OIDC and group requirements](access.md) still apply.
4. **Read and transform HTML.** The server retrieves the selected HTML, applies the project's enabled scripts at their configured positions and, when enabled, injects the analytics collector. Assets are fetched or served without HTML rewriting.
5. **Return the response.** The server applies release-aware cache headers. Stable HTML is not cached indefinitely, while versioned assets can be cached as immutable.

Management and publishing endpoints use separate Bearer tokens. Setup, authorized local uploads and hosted sites use their own access checks. Management endpoints check browser origins against the configured management origin. See [`apps/server/docs/api-authentication.md`](../apps/server/docs/api-authentication.md) for endpoint-level details.

## From upload to rollback

1. **Reserve.** A release token authorizes `POST /api/v1/releases/builds/reserve`. The gateway reserves a version number and records the activation policy for that build. The sibling `reserve-preview` endpoint sets only this build's snapshot to `stage`. Reusing a request key across endpoints fails. Preview recovery supplies `expectedPreviewId` and returns `409` if the original reservation is missing or has a different identity.
2. **Upload.** The client requests upload URLs in batches and sends the files and `meta.json`. A successful transfer alone does not activate a version.
3. **Finalize.** The client confirms the reserved build. If the response is lost, retry confirmation for the same build. Staged uploads remain available for preview. Immediate builds go live.
4. **Roll back.** For `hachime rollback demo-site`, the CLI sends the observed live build ID to `POST /api/v1/releases/projects/demo-site/builds/rollback-previous`. Under the project lock, the server rechecks that ID and selects a non-current build by its last activation time. It rejects stale requests, missing history and ambiguous timestamps. Only an explicit version can activate a never-live candidate through the rollback command.

The console distinguishes an unused candidate from a former live build using `activatedAt`. Both can have status `uploaded`. A full switch ends the current conditional rollout. Direct activation from the console sends both `expectedCurrentBuildId` (`null` for first activation) and `expectedRevision`. The gateway checks both under the project lock and returns `409` on a change. Legacy empty requests remain compatible without this protection. Activation changes metadata and preserves files.

## Release and domain model

- A project is addressed by a lowercase slug. A build record reserves a monotonically increasing version and an object-storage prefix.
- Uploads finish through a finalize call. A regular build (`immediate`) becomes active when finalized. A staged build remains uploaded as a candidate until activation or promotion. Activating a version changes which record is current and leaves artifact files intact.
- With the release root `example.com`, the project uses `demo-site.example.com`. A private preview uses `pv-` followed by 24 random hexadecimal digits. Compatible pre-upgrade addresses retain their original project policy. See [preview access](previews.md).
- A custom-domain binding maps an external hostname to a project. The reverse proxy must route that hostname and preserve its `Host` header.
- Forwarded protocol and client address depend on the trusted proxy boundary. Loopback is trusted by default. Set `HACHIME_TRUSTED_PROXY_IPS` to a comma-separated list of additional proxy IP addresses. CIDR blocks are unsupported. See [proxy setup](deployment.md#https-and-wildcard-domains).
- Project settings control runtime routing (`history`, `hash` or `static`), entry file, asset prefixes and access policy. They are applied on the next gateway request without rebuilding artifacts.

## Data and storage

The following paths are relative to `MOFU_DATA_DIR` by default.

| Item | Purpose |
| --- | --- |
| `instance-config.json` | Settings written by setup, including control-plane tokens, storage and database configuration. It contains secrets. |
| `hachime.sqlite` | SQLite database when selected. MySQL 8 stores projects, builds, bindings, runtime settings, scripts and analytics tables remotely. |
| `releases/` | Local artifact storage. Remote drivers use a bucket or container instead. |
| Task and category files | Local records for CI task tracking and script categories. |

The storage abstraction supports `local`, `aliyun-oss`, `tencent-cos`, `cloudflare-r2` and `s3`. By default, the server issues short-lived upload instructions to the CLI and keeps storage credentials server-side. Local uploads pass through the server. Remote providers can upload directly from the build machine. The instance configuration, database and local files must stay together for a consistent backup.

## Extension points

- **Shared scripts.** A script-library entry stores content, declared variables, a default position and enabled state. Project-specific settings override them and are applied when HTML is served.
- **Analytics.** Optional same-origin collection runs in the gateway and stores reports in MySQL 8. It is disabled by default and requires explicit schema migration. See [`apps/server/docs/analytics.md`](../apps/server/docs/analytics.md).
- **Custom gate page.** A deployed project named `auth` supplies the HTML returned with `401` responses for protected sites. Hachime injects metadata and the page verifies the shared passcode through the server API.
- **Optional GitHub integration.** Setting `MOFU_GITHUB_OWNER` enables additional bootstrap and central release workflow integration. It is off when unset and is separate from publishing with the CLI.

**For teams with a central build service**, the following setup replaces the standard `hachime init` workflow. Both use the same workflow path in the source repository. Install only one.

1. `apps/server/.github/workflows/release-project.yml` is a nested reference file. GitHub does not discover it automatically. Review and adapt it in an isolated test repository before installing it as `.github/workflows/release-project.yml` on the protected `main` of your central repository. Keep the `workflow_dispatch` inputs `project` and `source_sha`. Replace the example owner `acme-labs`, central repository `acme-labs/mofu-api`, repository checks, run URLs, API URL and all three release Action references. Pin the Action to `yuxino/Hachime/packages/cli@<reviewed full commit SHA>`.
2. Set `MOFU_GITHUB_OWNER` and `MOFU_CENTRAL_RELEASE_REPO` (lowercase `owner/repository` under the same owner) on the gateway. Its `MOFU_BOOTSTRAP_GITHUB_TOKEN` reads source repository details and build configuration, dispatches the central workflow and checks run status. Use a separate read-only source checkout credential for the identically named Actions secret in the central repository. Store the Release Token there as `MOFU_RELEASE_TOKEN`. Keep both GitHub credentials and the Release Token out of the source repository.
3. Register the source repository name as a project in Hachime. Use a non-fork source repository with a protected default branch named `main`. Commit `.mofu-build.json` at its root. The gateway checks the file at the exact source commit and the reference workflow validates the contents. For example, an npm project can use the following file.

```json
{"schemaVersion":1,"template":"react-ts","nodeVersion":22,"packageManager":"npm","artifactDir":"dist"}
```

The reference workflow accepts `react-ts`, `vue-ts` or `slidev`, uses Node.js 22 and expects `dist/`. Select `npm`, `pnpm` or `yarn` and keep exactly one matching lockfile at the repository root.

4. Copy `apps/server/scripts/templates/hachime-release.yml` to `.github/workflows/hachime-release.yml` in the source repository. Set trusted Actions variables `HACHIME_ADMIN_ORIGIN` (HTTPS admin origin, no trailing slash) and `HACHIME_CENTRAL_REPOSITORY` (matching the central repository configured on the gateway). The default audience is the admin origin plus `/github-release`. For a custom audience set `HACHIME_GITHUB_RELEASE_AUDIENCE` to match `MOFU_GITHUB_RELEASE_OIDC_AUDIENCE` on the gateway. Verify the full source SHA, reservation and final output on a test run. Check the central run after any timeout before retrying.

## Boundaries

Hachime hosts static files. It does not run an application backend, server-side rendering or Server Actions on behalf of a site, and its passcode cookie does not authorize APIs belonging to another service.

The passcode gate applies to requests served through Hachime. Artifact objects may still be readable through an origin URL, public bucket or CDN that bypasses the gateway. Likewise, scripts and HTML served by Hachime execute with normal browser privileges on the operator's pages. See [Security](../SECURITY.md) before exposing sensitive content or installing third-party scripts.

For the deployment procedure, see [Deployment](deployment.md). For common operations, see the [User guide](usage.md).
