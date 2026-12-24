# Architecture

**English** · [简体中文](architecture.zh-CN.md)

Hachime is a single Node.js process that combines a static-site gateway with a control plane. The same process also serves the built web console. The [CLI](../packages/cli/README.md) and its composite GitHub Action talk to the control plane; they do not read a database or write to object storage directly.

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
    server --> store[(Local disk or object storage)]
```

The reverse proxy is an operator-supplied component, not part of the Node.js process. It terminates TLS and preserves the hostname used by the gateway.

## Request path

1. **Resolve the site.** For a project request, the gateway maps the `Host` header to a project and optional version using the configured release root domain or an enabled custom-domain binding.
2. **Choose a release.** A stable project host normally serves the active version. An explicit version host such as `demo-site-v3.example.com` selects that version. Conditional rollout can choose the candidate release for requests matching its rules.
3. **Apply the access policy.** `offline` projects receive `503`. Protected (`passcode`) projects receive `401` plus the gate page until the browser presents a valid signed cookie. `public` projects skip this check.
4. **Read and transform HTML.** The server retrieves the selected HTML, applies the project's enabled scripts at their configured positions and, when enabled, injects the analytics collector. Assets are fetched or served without HTML rewriting.
5. **Return the response.** The server applies release-aware cache headers. Stable HTML is not cached indefinitely, while versioned assets can be cached as immutable.

The control-plane API is separate from the hosted-site request path. Its endpoints authenticate with a Bearer Admin Token or Release Token and apply CORS using the configured management origin. See [`apps/server/docs/api-authentication.md`](../apps/server/docs/api-authentication.md) for endpoint-level details.

## Release and domain model

- A project is addressed by a lowercase slug. A build record reserves a monotonically increasing version and an object-storage prefix.
- Uploads finish through a finalize call. A regular build (`immediate`) becomes active when finalized. A staged build remains uploaded as a candidate until activation or promotion. Activating a version changes which record is current; it does not rewrite artifact files.
- With a release root domain `example.com`, a project is reachable at `demo-site.example.com` and a version at `demo-site-v3.example.com`.
- A custom-domain binding maps an external hostname to a project. The reverse proxy must route that hostname and preserve its `Host` header.
- Project settings control runtime routing (`history`, `hash` or `static`), entry file, asset prefixes and access policy. They are applied on the next gateway request without rebuilding artifacts.

## Data and storage

Persistent application state lives under `MOFU_DATA_DIR`:

| Item | Purpose |
| --- | --- |
| `instance-config.json` | Settings written by setup, including control-plane tokens, storage and database configuration. It contains secrets. |
| `hachime.sqlite` | SQLite database when selected. MySQL 8 stores projects, builds, bindings, runtime settings, scripts and analytics tables remotely. |
| `releases/` | Local artifact storage. Remote drivers use a bucket or container instead. |
| Task and category files | Local records for CI task tracking and script categories. |

The storage abstraction supports `local`, `aliyun-oss`, `tencent-cos`, `cloudflare-r2` and `s3`. The server issues short-lived upload instructions to the CLI and keeps storage credentials server-side. Local uploads pass through the server; remote providers can upload directly from the build machine. The instance configuration, database and local files must stay together for a consistent backup.

## Extension points

- **Shared scripts.** A script-library entry stores content, declared variables, a default position and enabled state. Project-specific settings override them and are applied when HTML is served.
- **Analytics.** Optional same-origin collection runs in the gateway and stores reports in MySQL 8. It is disabled by default and requires explicit schema migration. See [`apps/server/docs/analytics.md`](../apps/server/docs/analytics.md).
- **Custom gate page.** A deployed project named `auth` supplies the HTML returned with `401` responses for protected sites. Hachime injects metadata and the page verifies the shared passcode through the server API.
- **Optional GitHub integration.** Setting `MOFU_GITHUB_OWNER` enables additional bootstrap and central release workflow integration. It is off when unset and is separate from publishing with the CLI.

## Boundaries

Hachime hosts static files. It does not run an application backend, server-side rendering or Server Actions on behalf of a site, and its passcode cookie does not authorize APIs belonging to another service.

The passcode gate applies to requests served through Hachime. Artifact objects may still be readable through an origin URL, public bucket or CDN that bypasses the gateway. Likewise, scripts and HTML served by Hachime execute with normal browser privileges on the operator's pages. See [Security](../SECURITY.md) before exposing sensitive content or installing third-party scripts.

For the deployment procedure, see [Deployment](deployment.md). For common operations, see the [User guide](usage.md).
