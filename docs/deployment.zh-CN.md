# 部署

Hachime 可以用 Node.js 从源码运行，也可以用 Docker。源码方式需要 Node.js 22.12 或更高版本。SQLite 依赖 `better-sqlite3`，Linux 上请先安装 `python3`、`make` 和 `g++`。

## Node.js

在仓库根目录执行：

```bash
npm install
npm run build
npm start
```

`npm start` 会在 2003 端口同时提供控制台和 API，开启首次启动引导，并把实例数据写到 `./data`。首次启动会打印一次性 Setup Token。打开 `http://localhost:2003`，填入 Token，然后选择数据库、存储、根域名和可选口令。

之后仍从仓库根目录运行 `npm start`，即可继续使用同一数据目录。需要时可用 `PORT`、`MOFU_DATA_DIR` 或 `MOFU_CONSOLE_DIST_DIR` 覆盖默认值。

也可以在分别构建控制台和服务端后，直接启动编译后的服务：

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

打开控制台，填入一次性 Setup Token，然后选择数据库、存储、根域名和可选口令。

## MySQL 8

使用 Node.js 时，在引导页选择 MySQL 8，并填入已有 MySQL 8 服务的主机、端口、数据库和用户。

使用 Docker 时：

```bash
cd deploy
docker compose -f docker-compose.mysql.yml up -d
```

在引导页选择 MySQL 8，主机填 `mysql`，端口填 `3306`，数据库和用户都填 `hachime`。

## 对象存储

在引导页选择服务商，并填写区域、存储桶、访问密钥和公开访问地址。

- 阿里云 OSS：区域例如 `oss-cn-hangzhou`。
- 腾讯云 COS：区域例如 `ap-guangzhou`。
- Cloudflare R2：账号 endpoint，区域填 `auto`。
- S3 兼容：填写服务商 endpoint。

只授予该密钥对目标存储桶的读写权限。

## HTTPS 与泛域名

把 `hachime.example.com`、`*.example.com` 和版本预览域名指向反向代理，并把原始 `Host` 请求头转发到 2003 端口。

- Caddy：[../deploy/Caddyfile.example](../deploy/Caddyfile.example)
- Nginx：[../deploy/nginx.example.conf](../deploy/nginx.example.conf)

## 配置

全部选项见 [`.env.example`](../.env.example)。
