# Deployment

## Docker

```bash
cd deploy
docker compose up -d
docker logs mofu
```

Open the console, enter the one-time Setup Token and choose database, storage, root domain and optional passcode.

## MySQL 8

```bash
cd deploy
docker compose -f docker-compose.mysql.yml up -d
```

In the wizard choose MySQL 8, host `mysql`, port `3306`, and the database and user `mofu`.

## Object storage

Choose the provider in the wizard and enter region, bucket, access key and public base URL.

- Aliyun OSS: region such as `oss-cn-hangzhou`.
- Tencent COS: region such as `ap-guangzhou`.
- Cloudflare R2: account endpoint and `auto` region.
- S3 compatible: endpoint of the provider.

Grant the key read and write access to the bucket only.

## HTTPS and wildcard domains

Point `mofu.example.com`, `*.example.com` and version preview hosts to the reverse proxy, and forward the original `Host` header to port 2003.

- Caddy: [../deploy/Caddyfile.example](../deploy/Caddyfile.example)
- Nginx: [../deploy/nginx.example.conf](../deploy/nginx.example.conf)

## Configuration

See [`.env.example`](../.env.example) for all options.
