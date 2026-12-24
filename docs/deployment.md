# Deployment

[简体中文](deployment.zh-CN.md) · **English**

Hachime is a single-process application. You can run it from source with Node.js or in a Docker image. For a first deployment, start with SQLite and Local Disk, then add MySQL, object storage and a reverse proxy as needed. Publishing sites, rollback and day-to-day operations are covered in the [User guide](usage.md).

## Requirements

- **Server:** Node.js 22.12 or later. SQLite uses `better-sqlite3`; source installs on Linux need `python3`, `make` and `g++`. The Docker image already includes these dependencies.
- **CLI:** Node.js 20 or later. It runs on developer machines or CI runners, not on the server.
- **Persistent storage:** keeps instance configuration, the SQLite database and local artifacts. Treat it as private and include it in backups.
- **Network:** Hachime listens on port `2003` by default. Put a TLS-terminating reverse proxy in front of public sites; do not expose the management port directly.

The current deployment model is a single instance. Do not start multiple copies against the same data directory or SQLite file. If you need horizontal scaling, move the database and artifacts to external services first, and account for local task and script-category state and components whose rate limits are not shared across processes.

## Data and persistence

| Startup method | Default data location | What to back up |
| --- | --- | --- |
| `npm start` from the repository root | `data/` in the repository | The whole directory |
| Docker Compose under `deploy/` | Named volume `hachime-data`, mounted at `/data` | The whole volume |
| Compiled server started directly | `~/hachime-data` when unset (uses legacy `~/mofu-data` when present) | Set `MOFU_DATA_DIR` explicitly instead of relying on the default |

The directory contains `instance-config.json` from setup, the SQLite database `hachime.sqlite` (or MySQL connection settings), locally stored artifacts and task/category data. With SQLite, stop writes and copy the directory consistently; copying only a live database file can miss related configuration. With object storage, artifacts live remotely, but its backups still do not replace backing up the instance data directory.

When started from the repository root, `npm start` selects production defaults for port and directories and runs from `apps/server`. Starting `apps/server/dist/app.js` directly does not apply those defaults, so provide the necessary environment values yourself.

## Run with Node.js

```bash
git clone https://github.com/yuxino/Hachime.git
cd Hachime
npm install
npm run build
npm start
```

Open `http://localhost:2003` and complete setup with the one-time Setup Token from the log. Restart with the same user and data directory to keep using the instance; its data lives in `data/` by default. Override settings through the environment when needed:

```bash
PORT=8080 MOFU_DATA_DIR=/var/lib/hachime npm start
```

If you plan to use a public hostname, configure HTTPS and `MOFU_ADMIN_ORIGIN=https://hachime.example.com` before completing
setup through that hostname, or restart with it afterwards. The console is served only on trusted hosts such as the
matching management origin. **`MOFU_ADMIN_ORIGIN` must be an `http` or `https` origin with no path, query or credentials.**
Changing the hostname after setup without updating this value can make the console unavailable while the domain is treated
as a hosted site.

The server does not load a `.env` file automatically. Use systemd `Environment=`/`EnvironmentFile=`, container `environment`, or exported shell variables. [`.env.example`](../.env.example) is a reference; never commit a copy containing real secrets.

## Run with Docker Compose

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d --build
docker compose logs -f hachime
```

Open `http://localhost:2003` and enter the one-time Setup Token. Configuration and local artifacts are kept in the named volume `hachime-data`. `docker compose down` removes the container but keeps the volume. Do not use `down -v` unless you intend to delete the data.

The checked-in Compose file publishes port `2003` on every host interface. When only a local reverse proxy needs access, bind it to loopback, for example `ports: ["127.0.0.1:2003:2003"]`, and restrict access with the host firewall. Apply Compose changes with `docker compose up -d`.

## MySQL 8

During first-time setup, choose **MySQL 8** and enter the host, port, database, user and password of an existing MySQL 8 service. Create the database beforehand and give the user the permissions it needs. SQLite needs no external database; analytics currently requires MySQL.

The repository also includes a Compose setup with MySQL. Set both passwords before first startup instead of using the defaults in the file:

```bash
cd deploy
export MOFU_MYSQL_PASSWORD='<application database password>'
export MOFU_MYSQL_ROOT_PASSWORD='<root password>'
docker compose -f docker-compose.mysql.yml up -d --build
```

In the setup wizard choose **MySQL 8**, host `mysql`, port `3306`, database `hachime`, user `hachime`, and the password from `MOFU_MYSQL_PASSWORD`. MySQL data lives in the separate `hachime-mysql` volume; backing up only `hachime-data` is not enough. The Compose defaults are suitable only for a first experiment. Changing the variables later does not automatically change passwords already initialized in an existing database volume.

Analytics needs additional tables and is not enabled merely by choosing MySQL. Follow [Visit analytics](usage.md#visit-analytics) to migrate and enable it.

## Object storage

Setup supports Local Disk, Aliyun OSS, Tencent COS, Cloudflare R2 and S3-compatible services such as MinIO, AWS S3 and Backblaze B2.

- **Aliyun OSS:** provide a region such as `oss-cn-hangzhou`, bucket and AccessKey ID/Secret. `endpoint` can usually be omitted.
- **Tencent COS:** provide a region such as `ap-guangzhou`, bucket and credentials.
- **Cloudflare R2:** use region `auto` and the account's S3 API endpoint.
- **S3-compatible:** provide the provider's S3 endpoint, region, bucket and credentials.

Each driver also needs a public base URL reachable by clients or the gateway (`publicBaseUrl` / `RELEASE_PUBLIC_BASE_URL`) and a bucket that the server can read and write. Storage credentials stay on the server. Grant only the access needed for that bucket, not root-account credentials. Point the public base URL at the service that actually serves artifacts; if you use a CDN, configure its access policy, cache invalidation and certificates separately.

The wizard saves the selected provider in instance configuration. Before changing storage, back up both metadata and old artifacts. Switching configuration or environment variables does not move existing files in an external bucket.

## HTTPS and wildcard domains

Suppose the console is at `hachime.example.com` and the release root domain is `example.com`:

| Hostname | Purpose |
| --- | --- |
| `hachime.example.com` | Console and API; set `MOFU_ADMIN_ORIGIN=https://hachime.example.com` |
| `*.example.com` | Project hosts and previews, such as `demo-site.example.com` and `demo-site-v3.example.com` |
| Custom domain | Resolve to the same proxy after adding a project domain binding |

Point these names at the reverse proxy and forward them to `127.0.0.1:2003`. Wildcard certificates normally require DNS-01 validation. Caddy's automatic HTTPS needs the appropriate DNS provider plugin to issue a certificate for `*.example.com`; alternatively issue one with your cloud provider or `acme.sh` and configure Nginx. If you use a dedicated release root such as `apps.example.com`, adjust the proxy names and certificate scope to include `*.apps.example.com`.

The proxy must:

- Preserve the original `Host` header. Hachime identifies the console, project and version from it; do not rewrite every request to `localhost`.
- Forward `X-Forwarded-For`, `X-Forwarded-Proto` and related headers. Hachime trusts forwarded information only from loopback peers.
- Disable shared caching for management APIs, the console and protected sites. Never cache `401` or `503` gate responses as public content.
- Keep the original `Host` for custom domains too, and include them in proxy listeners and certificate SANs.
- Ensure only a trusted proxy can reach Hachime's port, so clients cannot bypass the proxy and forge forwarding headers.

Start from the [Caddy example](../deploy/Caddyfile.example) and [Nginx example](../deploy/nginx.example.conf). Both use `example.com` as a placeholder. They do not modify real DNS or replace certificate paths for you; adapt them and verify console, project, preview and custom-domain access before going live.

## Configuration reference

These are the names the server currently reads. The server and this repository's examples use the `MOFU_*` prefix.
Some core settings accept `HACHIME_*` as a fallback alias, and `MOFU_*` wins when both exist, but the `npm start` launcher
and persisted configuration do not recognize aliases for every field. Use `MOFU_*` consistently on the server.
**The CLI does the opposite and prefers `HACHIME_*`.** Setup normally handles configuration; environment variables are
mainly for overriding persisted settings and automating deployments.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `2003` | Server listening port. |
| `MOFU_DATA_DIR` | See “Data and persistence” | Persistent data directory. |
| `MOFU_ADMIN_ORIGIN` | Derived at startup | Public console origin, for example `https://hachime.example.com`. Used to recognize console requests and allow management origins. |
| `MOFU_SETUP_ENABLED` | `true` | Enables setup while the instance has no saved configuration and no token pair. Once initialized, setup is permanently locked. |
| `MOFU_SETUP_TOKEN` | Generated and printed | Optional fixed one-time Setup Token. Leave unset to generate one and print it on first start. |
| `MOFU_ADMIN_TOKEN` | Generated or chosen during setup | Admin Token, at least 10 characters. Manages projects, domains, access policies and analytics. |
| `MOFU_RELEASE_TOKEN` | Generated or chosen during setup | Release Token, at least 32 characters. Restricted to reserving, uploading and finalizing builds. It must differ from the Admin Token. |
| `MOFU_ROOT_DOMAIN` | Empty | Optional release root domain such as `example.com`. The value from setup is persisted. |
| `MOFU_DB_TYPE` | Saved choice: `sqlite` or `mysql` | Database driver. MySQL also uses `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. |
| `MOFU_STORAGE_DRIVER` | Saved choice, normally `local` | `local`, `aliyun-oss`, `tencent-cos`, `cloudflare-r2` or `s3`. Remote drivers use `OSS_REGION`, `OSS_BUCKET`, `OSS_ACCESS_KEY_ID`, `OSS_ACCESS_KEY_SECRET`, `RELEASE_PUBLIC_BASE_URL` and optionally `OSS_ENDPOINT`. |
| `AUTH_GATE_ENABLED` | Based on whether setup has a passcode | Enables passcode verification. Requires `AUTH_GATE_PASSWORD` and a random `AUTH_GATE_COOKIE_SECRET` of at least 32 characters. |
| `ANALYTICS_ENABLED` | `false` | Enables visit analytics on MySQL 8 only. Migrate the analytics schema first. |
| `ANALYTICS_GEO_PROVIDER` | Empty | Optional IP geography source: `ipinfo` or `ipwhois`. `ipinfo` requires `IPINFO_TOKEN`; `ANALYTICS_GEO_DAILY_LIMIT` defaults to `800`. |
| `MOFU_CONSOLE_DIST_DIR` | Auto-detected | Built console asset directory, normally needed only for custom deployments. |

[`.env.example`](../.env.example) also lists optional GitHub integration and other advanced variables. Do not use its placeholder text as real secrets. Restart after changing variables. Where both environment values and settings saved by setup exist, provided environment values take precedence.

## Health checks and logs

```bash
curl -fsS http://127.0.0.1:2003/livez   # process is alive
curl -fsS http://127.0.0.1:2003/readyz  # database connection after initialization
docker compose logs -f hachime          # Docker logs
```

`/readyz` returns `503` when the database is unavailable or when `ANALYTICS_ENABLED=true` but its schema does not match. It checks database availability and schema, not DNS, certificates or your reverse proxy. The Docker image includes a health check based on `/readyz`.

## Backup, restore and upgrades

1. **Back up before upgrading.** Stop the service or take a consistent database snapshot. With MySQL, export the database with `mysqldump` or an equivalent tool, and back up artifacts in object storage and TLS/proxy configuration too. Keep backups private.
2. **Source upgrade:** pull the new code, run `npm install && npm run build`, then restart. If release notes call for an explicit data migration, perform it before switching to the new code.
3. **Docker upgrade:** pull the new code, run `docker compose build --pull && docker compose up -d`, and add any new variables to Compose. Analytics changes still require migration before enabling the feature and restarting.
4. **Restore:** stop the service, restore a matching database snapshot and data directory, and start with the same paths and permissions. Restore databases, local artifacts and object-storage backups together where possible; mismatched timestamps can leave version records pointing at missing files.

For analytics, run `npm run migrate:analytics` from `apps/server`, then verify with `npm run migrate:analytics:check`. `node dist/scripts/migrate-analytics.js` without flags prints the planned DDL. Do not enable analytics over an existing incompatible table of the same name; back it up and resolve the schema first.
