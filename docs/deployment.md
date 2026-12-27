# Deployment

[简体中文](deployment.zh-CN.md) · **English**

A single process serves the management console and routes site traffic. Choose a durable location for instance data before starting.

| Goal | Start here |
| --- | --- |
| Develop or try Hachime locally | [Run from source](#run-with-nodejs) with SQLite and local files |
| Run one container on a server | [Docker Compose](#run-with-docker-compose) and [HTTPS](#https-and-wildcard-domains) |
| Collect visit analytics | Choose [MySQL 8](#mysql-8) during setup, then [migrate the analytics tables](usage.md#visit-analytics) |
| Keep an existing instance | [Upgrade or restore](#backup-restore-and-upgrades) using the original volume and paths |

See the [user guide](usage.md) to publish or roll back a site.

The Node.js and Docker examples use `v0.2.10`. If it is not yet listed in [GitHub Releases](https://github.com/yuxino/Hachime/releases), substitute the latest published tag.

## Requirements

- **Source builds** require Node.js 22.12 or later. When building `better-sqlite3` locally on Linux, install `python3`, `make` and `g++`. Docker handles these dependencies in the build stage.
- The **standalone CLI** requires Node.js 20 or later on a development machine or CI runner.
- **Persistent storage** keeps instance configuration, the SQLite database and local artifacts. Treat it as private and include it in backups.
- **Hachime** listens on port `2003` by default. Put a TLS-terminating reverse proxy in front of public sites. Do not expose the management port directly.

The current deployment model is a single instance. Do not start multiple copies against the same data directory or SQLite file. If you need horizontal scaling, move the database and artifacts to external services first, and account for local task and script-category state and components whose rate limits are not shared across processes.

## Data and persistence

| Startup method | Default data location | What to back up |
| --- | --- | --- |
| `npm start` from the repository root | `data/` in the repository | The whole directory |
| Docker Compose under `deploy/` | Compose volume `hachime-data`, mounted at `/data` | The whole volume |
| Compiled server started directly | `~/hachime-data` when unset (uses `~/mofu-data` if only the legacy directory exists) | Set `MOFU_DATA_DIR` explicitly instead of relying on the default |

The directory contains `instance-config.json` from setup, the SQLite database `hachime.sqlite` (or MySQL connection settings), locally stored artifacts and task/category data. With SQLite, stop writes and copy the directory consistently. Copying only a live database file can miss related configuration. With object storage, artifacts live remotely, but its backups still do not replace backing up the instance data directory.

The root launcher runs the server from `apps/server`. Use absolute paths for custom storage locations. If you set `MOFU_INSTANCE_CONFIG_PATH`, `MOFU_SQLITE_PATH`, `MOFU_LOCAL_STORAGE_DIR`, `CI_TASK_STORE_PATH` or `SCRIPT_CATEGORY_STORE_PATH`, include these locations in the backup. Older installations with only `mofu.sqlite` in the data directory continue using that file.

## Run with Node.js

```bash
git clone --depth 1 --branch v0.2.10 https://github.com/yuxino/Hachime.git &&
cd Hachime &&
npm ci &&
npm run build &&
PORT=2003 HACHIME_BIND_HOST=127.0.0.1 npm start
```

Run this in a private Bash or zsh terminal. This command binds to IPv4 loopback. Older builds may ignore `HACHIME_BIND_HOST`, so check the version and firewall first. Leaving it unset keeps the original all-interface behavior. If the port is taken or another instance exists, stop and check its service and data directory.

Open `http://localhost:2003` and complete setup with the one-time Setup Token from the log. For production, give the service user read and write access to a stable directory **before the first start**. The command below can replace `npm start` above.

```bash
HACHIME_BIND_HOST=127.0.0.1 PORT=8080 MOFU_DATA_DIR=/var/lib/hachime npm start
```

For a public hostname, configure the reverse proxy and `MOFU_ADMIN_ORIGIN=https://hachime.example.com` first. Complete setup through that hostname. Use the scheme, host and optional port only. **When moving from localhost to a public hostname**, check the management origin, release root domain and artifact base URL together. For local disk, override a previously saved `http://localhost:2003/__local-releases` with `RELEASE_PUBLIC_BASE_URL` as needed. Older releases may still refer to the previous host. Test previews, scripts and stylesheets before switching traffic.

The server does not load a `.env` file automatically. Use systemd `Environment=`/`EnvironmentFile=`, container `environment`, or exported shell variables. [`.env.example`](../.env.example) is a reference. Never commit a copy containing real secrets.

![First-time setup with SQLite and local storage selected](images/setup-wizard.png)

## Run with Docker Compose

```bash
git clone --depth 1 --branch v0.2.10 https://github.com/yuxino/Hachime.git &&
cd Hachime/deploy &&
export HACHIME_PUBLISHED_PORT=127.0.0.1:2003 &&
docker compose up -d --build &&
docker compose logs -f hachime
```

Open `http://localhost:2003` and enter the one-time Setup Token. Compose stores configuration and local releases in `hachime-data`, usually prefixed with the Compose project name. Keep that name and the original mount on upgrade. Check mounts with `docker inspect hachime --format '{{json .Mounts}}'`. `docker compose down` preserves volumes. Adding `-v` removes the data.

Both Compose files support `HACHIME_PUBLISHED_PORT`. The export above lasts for the current shell only. Save `HACHIME_PUBLISHED_PORT=127.0.0.1:2003` in `deploy/.env`, preserving other settings, to keep the port local in future sessions and upgrades. The unset default remains `2003:2003` on all interfaces. Check that `docker compose port hachime 2003` reports `127.0.0.1:2003`. Keep logs private and press Ctrl+C to stop following them.

## MySQL 8

For an external MySQL 8 server, create a dedicated empty database and import [mysql-init.sql](../deploy/mysql-init.sql) into it. This creates the core tables for releases, domains, runtime settings, environments, scripts, rollout policies and preview grants. For an existing instance, check its schema and upgrade instructions before migrating. Reserve the initialization script for empty databases. Setup validates the connection and schema before saving the configuration, so you can correct a failed attempt and retry.

To start MySQL alongside Hachime, run the following from the repository root. Compose requires `MOFU_MYSQL_PASSWORD` and `MOFU_MYSQL_ROOT_PASSWORD`. Export both through your secret manager or private environment configuration to keep values out of shell history.

```bash
cd deploy &&
export HACHIME_PUBLISHED_PORT=127.0.0.1:2003 &&
docker compose -f docker-compose.mysql.yml up -d --build
```

The MySQL container imports the schema on the first start of a new volume. If an older deployment left an empty database, confirm it is empty before importing the file manually. Keep existing volumes intact.

In the setup wizard choose **MySQL 8**, host `mysql`, port `3306`, database `hachime`, user `hachime`, and the password from `MOFU_MYSQL_PASSWORD`. MySQL data lives in the separate `hachime-mysql` volume. Backing up only `hachime-data` is not enough. Changing the variables later does not update credentials in an existing database volume. Keep using `-f docker-compose.mysql.yml` for upgrades, restarts and logs. Switching Compose files does not migrate data from SQLite.

Analytics needs additional tables and is not enabled merely by choosing MySQL. Follow [Visit analytics](usage.md#visit-analytics) to migrate and enable it.

## Object storage

Setup supports Local Disk, Aliyun OSS, Tencent COS, Cloudflare R2 and S3-compatible services such as MinIO, AWS S3 and Backblaze B2.

- **Aliyun OSS** requires a region such as `oss-cn-hangzhou`, bucket and AccessKey ID/Secret. `endpoint` can usually be omitted.
- **Tencent COS** requires a region such as `ap-guangzhou`, bucket and credentials.
- For **Cloudflare R2**, use region `auto` and the account's S3 API endpoint.
- For **S3-compatible storage**, provide the provider's S3 endpoint, region, bucket and credentials.

Each driver also needs a public base URL reachable by clients or the gateway (`publicBaseUrl` / `RELEASE_PUBLIC_BASE_URL`) and a bucket that the server can read and write. Storage credentials stay on the server. Grant only the access needed for that bucket, not root-account credentials. Point the public base URL at the service that actually serves artifacts. If you use a CDN, configure its access policy, cache invalidation and certificates separately.

**Upgrading an object storage instance.** Pause deployments and stop issuing upload URLs. Wait until all old links expire (15 minutes by default) and all in-flight transfers finish before starting the new gateway. Keep the old and new gateways from writing to the same bucket at the same time. Upgrading cannot revoke existing links that write directly to release files.

New signed uploads go to `fe-upload/<preview-id>/`. The server conditionally copies the listed objects to `fe-build/` and checks the result before switching traffic. Verify list, read, write, conditional copy and delete operations in a test bucket. Keep the temporary prefix private. Set a lifecycle rule on that prefix alone, allowing enough time for retries and expiring late uploads and leftover files. Expect extra storage requests and temporary duplicate objects. Legacy uploaders with independent bucket credentials can still edit files directly. Prefer gateway-issued upload links. For private sites, also prevent direct access to the bucket and CDN. The gate covers requests that reach the gateway.

For browser uploads, allow the exact console origin, the `PUT` method and the signed request headers such as `Content-Type` and `Cache-Control` in your bucket CORS rules. The CLI can also upload from a machine with access to the storage endpoint.

The wizard saves the selected provider in instance configuration. Before changing storage, back up both metadata and old artifacts. Switching configuration or environment variables does not move existing files in an external bucket.

## HTTPS and wildcard domains

Suppose the console is at `hachime.example.com` and the release root domain is `example.com`.

| Hostname | Purpose |
| --- | --- |
| `hachime.example.com` | Console and API. Set `MOFU_ADMIN_ORIGIN=https://hachime.example.com` |
| `*.example.com` | Production and environment domains, plus `pv-` hosts for [private previews](previews.md) |
| Custom domain | Resolve to the same proxy after adding a project domain binding |

Point these names at the reverse proxy and forward them to `127.0.0.1:2003`. Wildcard certificates normally require DNS-01 validation. Caddy's automatic HTTPS needs the appropriate DNS provider plugin to issue a certificate for `*.example.com`. Alternatively issue one with your cloud provider or `acme.sh` and configure Nginx. If you use a dedicated release root such as `apps.example.com`, adjust the proxy names and certificate scope to include `*.apps.example.com`.

Check each proxy rule before switching traffic.

- Preserve the original `Host` header. Hachime identifies the console, project and version from it. Do not rewrite every request to `localhost`.
- Forward the real scheme in `X-Forwarded-Proto` and maintain `X-Forwarded-For`. Strip client-supplied forwarding headers at the trusted edge. Hachime trusts loopback proxies by default.
- Disable shared caching for private pages, assets, API responses and the console. Never cache `401`, `404` or `503` gate responses. Preserve POST bodies and the Origin and Cookie headers on `/__hachime/access`.
- Keep the original `Host` for custom domains too, and include them in proxy listeners and certificate SANs.
- Ensure only a trusted proxy can reach Hachime's port, so clients cannot bypass the proxy and forge forwarding headers.

**Docker and remote proxies.** If Hachime sees the proxy on a bridge or a private network, add only its actual peer IPs to `HACHIME_TRUSTED_PROXY_IPS`. For example, `HACHIME_TRUSTED_PROXY_IPS=172.19.0.2,172.19.0.3` lists two specific proxies. Replace the example with your addresses. Use commas, never CIDR blocks. Set it on the server process or under `services.hachime.environment` in Compose. Restart or recreate the service after a change. An untrusted proxy can make the gateway see HTTP and reject a private HTTPS preview with `404`. Confirm the original host and protocol before debugging credentials.

Start from the [Caddy example](../deploy/Caddyfile.example) and [Nginx example](../deploy/nginx.example.conf). Both use `example.com` as a placeholder. They do not modify real DNS or replace certificate paths for you. Adapt them and verify console, project, preview and custom-domain access before going live.

## Configuration reference

The table uses the server's `MOFU_*` names. The launcher and setup also accept `HACHIME_DATA_DIR`, `HACHIME_SETUP_ENABLED`, `HACHIME_SETUP_TOKEN`, `HACHIME_INSTANCE_CONFIG_PATH` and `HACHIME_CONSOLE_DIST_DIR`. The server prefers `MOFU_*` when both forms are set. The CLI prefers `HACHIME_*`. Restore a damaged instance configuration from a backup to preserve existing credentials.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `2003` | Server listening port. |
| `MOFU_DATA_DIR` | See “Data and persistence” | Persistent data directory. |
| `MOFU_ADMIN_ORIGIN` | Derived at startup | Public console origin, for example `https://hachime.example.com`. Used to recognize console requests and allow management origins. |
| `HACHIME_OIDC_CONFIG` | Unset | Server-only JSON with the issuer, endpoints, client ID and project origins. See [Project gates and SSO](access.md). |
| `HACHIME_OIDC_CLIENT_SECRET` | Unset | Separate server-side credential. Configure both OIDC settings together. Invalid settings stop startup. |
| `HACHIME_TRUSTED_PROXY_IPS` | Loopback only | Additional trusted proxy IPs, separated by commas. No CIDR ranges. |
| `MOFU_SETUP_ENABLED` | `true` | Enables setup while the instance has no saved configuration and no token pair. Once initialized, setup is permanently locked. |
| `MOFU_SETUP_TOKEN` | Generated and printed | Optional fixed one-time Setup Token. Leave unset to generate one and print it on first start. |
| `MOFU_ADMIN_TOKEN` | Generated or chosen during setup | At least 10 printable ASCII characters without spaces. Manages projects, domains, access policies and analytics. |
| `MOFU_RELEASE_TOKEN` | Generated or chosen during setup | At least 32 printable ASCII characters without spaces. Restricted to reserving, uploading and finalizing builds. It must differ from the Admin Token. |
| `MOFU_ROOT_DOMAIN` | Empty | Enter a domain such as `example.com` without a scheme, port or `*.`. A blank value on local HTTP setup enables `*.localhost`. |
| `MOFU_DB_TYPE` | `sqlite` or `mysql` | Database driver. MySQL also uses `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. |
| `MOFU_STORAGE_DRIVER` | Saved choice, normally `local` | `local`, `aliyun-oss`, `tencent-cos`, `cloudflare-r2` or `s3`. Remote drivers use `OSS_REGION`, `OSS_BUCKET`, `OSS_ACCESS_KEY_ID`, `OSS_ACCESS_KEY_SECRET`, `RELEASE_PUBLIC_BASE_URL` and optionally `OSS_ENDPOINT`. |
| `AUTH_GATE_ENABLED` | Based on whether setup has a passcode | Enables passcode verification. Requires `AUTH_GATE_PASSWORD` and a random `AUTH_GATE_COOKIE_SECRET` of at least 32 characters. |
| `ANALYTICS_ENABLED` | `false` | Enables visit analytics on MySQL 8 only. Migrate the analytics schema first. |
| `ANALYTICS_GEO_PROVIDER` | Empty | Choose `ipinfo` or `ipwhois` for IP geography. `ipinfo` requires `IPINFO_TOKEN`. `ANALYTICS_GEO_DAILY_LIMIT` defaults to `800`. |
| `MOFU_CONSOLE_DIST_DIR` | Auto-detected | Built console asset directory, normally needed only for custom deployments. |

[`.env.example`](../.env.example) also lists optional GitHub integration and other advanced variables. Do not use its placeholder text as real secrets. Restart after changing variables. Where both environment values and settings saved by setup exist, provided environment values take precedence.

## Health checks and logs

```bash
curl -fsS http://127.0.0.1:2003/livez
curl -fsS http://127.0.0.1:2003/api/v1/setup/status
curl -fsS http://127.0.0.1:2003/readyz
```

- `/livez` checks that the process is responsive. To view container logs, run `docker compose logs --tail=100 hachime` in `deploy/`. Redact credentials before sharing logs.
- After initialization, `/api/v1/setup/status` should report `data.initialized=true` and `data.setupRequired=false`. If setup reappears after an upgrade, pause and check the original data directory, configuration file path and volume mounts.
- If the connection drops while you submit setup, check the status first. If setup succeeded, sign in with your saved admin token. If you never received it, ask the server administrator to inspect the instance configuration on the server. Keep the data directory intact.
- Docker uses `/readyz`. Before setup it returns HTTP 200 with `status=setup_required` and `database=unconfigured`. After setup, expect HTTP 200 with `status=ok` and `database=connected`. A lost database connection returns HTTP 503. Check DNS, HTTPS and the hosted files separately.

## Backup, restore and upgrades

Upgrading from v0.2.9 to v0.2.10 requires no database migration. Update the gateway, console and CLI together for [WebM playback and seeking](usage.md#webm-video-and-audio). Check that your reverse proxy forwards `Range` and preserves `Content-Range`.

The console uses separate APIs for the [script scope summary](scripts.md#set-the-scope) and the values of a selected script in one project or environment. If an older gateway lacks either API, the console stops that request and prompts you to update both components. It never falls back to loading all parameter values.

Version 0.2.9 updates the console. When you change upload folders, the suggested project ID follows the new folder unless you edited it. Canceling a build restores page scrolling and keyboard focus. The gateway and database schema are unchanged from v0.2.8.

Version 0.2.8 fixes how the CLI handles access options on retries. Gateway code and the database schema are unchanged from v0.2.7. If you have a pending confirmation, read the [CLI recovery instructions](../packages/cli/README.md#english-quick-reference) before upgrading.

The v0.2.6 to v0.2.7 upgrade adds no tables or columns. [Mobile debugging](previews.md#mobile-debugging) uses existing preview grants and wildcard DNS and reserves `/__hachime/debug/`. Preserve the original Host, scheme and cookies, forward HEAD requests and honor `private, no-store`. Revoke debug grants before reverting the console and gateway with the original configuration. Outstanding grants may still work after a subsequent upgrade until their original expiry.

To change the active version of one site, follow [site rollback](usage.md#activate-roll-back-and-remove). The steps here cover the Hachime instance itself.

1. **Record the current state.** Keep the current commit or image, Compose project name, configuration paths, environment and data paths. Record the live URL and a known build for testing. Keep share credentials out of notes.
2. **Take a consistent backup.** Pause deployments and stop the application process. Copy the entire data directory and custom paths. Export MySQL separately and back up artifacts stored in remote buckets. Restrict access to backups and verify you can restore them in isolation.
3. **Prepare the release.** Build the matching version and follow the preview migration steps below. For analytics, check the [schema migration](usage.md#visit-analytics).
4. **Switch and verify.** Start with the original environment and data paths. Check all three health endpoints, the project list and history. Confirm production still works. Open a new private preview in the console and test its bare address in a separate browser session. Expect `404` without authorization. Resume writes only after verifying the upgrade.
5. **Recover if needed.** Stop the new service and preserve its current state. Restore the matching application, configuration, database and artifacts together. Never send private traffic to a gateway that lacks these access checks.

For a source deployment, run the following in the new checkout. The smoke test uses a disposable instance.

```bash
npm ci
npm run build
npm run test:smoke
```

For SQLite, startup updates the core schema and checks preview identifiers automatically. For a SQLite Compose deployment, use the original `deploy/` directory and persistent volume.

```bash
docker compose -f docker-compose.yml build --pull hachime
docker compose -f docker-compose.yml up -d hachime
```

### Upgrade an existing MySQL 8 database

**Stop writes and back up first.** Use the matching gateway build. Keep all gateway instances and CI jobs stopped until the checks pass. Leave MySQL running. Choose either the Node.js or Compose path below. Fresh databases initialized with this release already include these core tables.

The four migrations backfill random preview IDs and prepare storage for environments, preview grants and gate appearance. They preserve existing builds and do not adopt projects based on suffixes. The first step marks eligible older builds for legacy URL compatibility. Check [legacy preview access](previews.md) before sharing.

**Node.js.** From the repository root after building, supply the existing instance’s `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` securely. Preview the changes.

```bash
cd apps/server &&
node dist/scripts/migrate-preview-id.js &&
node dist/scripts/migrate-project-environment.js &&
node dist/scripts/migrate-preview-grant.js &&
node dist/scripts/migrate-gate-brand.js
```

After reviewing the plan, stay in `apps/server` and apply each migration with its check.

```bash
npm run migrate:preview-id && npm run migrate:preview-id:check &&
npm run migrate:project-environment && npm run migrate:project-environment:check &&
npm run migrate:preview-grant && npm run migrate:preview-grant:check &&
npm run migrate:gate-brand && npm run migrate:gate-brand:check
```

**MySQL Compose.** In the original `deploy/` directory, keep the existing Compose project name and both MySQL password variables. Export `DB_PASSWORD` securely using the existing application password. Build the new image.

```bash
docker compose -f docker-compose.mysql.yml build --pull hachime
```

Preview the changes in one-off containers.

```bash
(
  for job in preview-id project-environment preview-grant gate-brand; do
    docker compose -f docker-compose.mysql.yml run --rm \
      -e DB_HOST=mysql -e DB_PORT=3306 -e DB_USER=hachime \
      -e DB_PASSWORD -e DB_NAME=hachime \
      hachime node "dist/scripts/migrate-$job.js" || exit "$?"
  done
)
```

After reviewing all four plans, apply and check each change.

```bash
(
  for job in preview-id project-environment preview-grant gate-brand; do
    docker compose -f docker-compose.mysql.yml run --rm \
      -e DB_HOST=mysql -e DB_PORT=3306 -e DB_USER=hachime \
      -e DB_PASSWORD -e DB_NAME=hachime \
      hachime sh -ec 'node "$1" --apply && node "$1" --check' \
      sh "dist/scripts/migrate-$job.js" || exit "$?"
  done
)
```

If any command fails, stop and resolve the error before restarting. After all four checks pass, run `docker compose -f docker-compose.mysql.yml up -d hachime` for Compose, or restart your Node.js process. Follow the verification steps above.
