# Deployment

Hachime can run from a source checkout with Node.js, or from Docker. Node.js 22.12 or later is required for the source path. SQLite uses `better-sqlite3`; on Linux, install `python3`, `make` and `g++` first.

## Node.js

From the repository root:

```bash
npm install
npm run build
npm start
```

`npm start` serves the console and API on port 2003, enables the first-start setup wizard, and stores instance data in `./data`. The first start prints a one-time Setup Token. Open `http://localhost:2003`, enter the token, and choose database, storage, root domain and optional passcode.

To keep using the same data directory later, run `npm start` from the repository root again. Override the defaults with `PORT`, `MOFU_DATA_DIR` or `MOFU_CONSOLE_DIST_DIR` when needed.

You can also start the compiled server directly after building the console and server:

```bash
cd apps/console && npm ci && npm run build
cd ../server && npm ci && npm run build
MOFU_SETUP_ENABLED=true MOFU_DATA_DIR=../../data MOFU_CONSOLE_DIST_DIR=../console/dist npm start
```

## Docker

```bash
cd deploy
docker compose up -d
docker logs hachime
```

Open the console, enter the one-time Setup Token and choose database, storage, root domain and optional passcode.

## MySQL 8

With Node.js, choose MySQL 8 in the setup wizard and enter the host, port, database and user of an existing MySQL 8 server.

With Docker:

```bash
cd deploy
docker compose -f docker-compose.mysql.yml up -d
```

In the wizard choose MySQL 8, host `mysql`, port `3306`, and the database and user `hachime`.

## Object storage

Choose the provider in the wizard and enter region, bucket, access key and public base URL.

- Aliyun OSS: region such as `oss-cn-hangzhou`.
- Tencent COS: region such as `ap-guangzhou`.
- Cloudflare R2: account endpoint and `auto` region.
- S3 compatible: endpoint of the provider.

Grant the key read and write access to the bucket only.

## HTTPS and wildcard domains

Point `hachime.example.com`, `*.example.com` and version preview hosts to the reverse proxy, and forward the original `Host` header to port 2003.

- Caddy: [../deploy/Caddyfile.example](../deploy/Caddyfile.example)
- Nginx: [../deploy/nginx.example.conf](../deploy/nginx.example.conf)

## Configuration

See [`.env.example`](../.env.example) for all options.
