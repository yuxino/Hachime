# 部署

**简体中文** · [English](deployment.md)

Hachime 是一个单进程应用，可以从源码用 Node.js 启动，也可以运行 Docker 镜像。第一次部署建议先用 SQLite 和本地磁盘跑通，再按需接入 MySQL、对象存储和反向代理。上传产物、版本回滚及日常操作见[使用指南](usage.zh-CN.md)。

## 运行要求

- **服务端**：Node.js 22.12 或更高版本。SQLite 使用 `better-sqlite3`，在 Linux 上源码安装前需要 `python3`、`make` 和 `g++`。Docker 镜像已包含这些依赖。
- **CLI**：Node.js 20 或更高版本，只用于本机或 CI 发布，不需要运行在服务器上。
- **持久化目录**：保存实例配置、数据库（SQLite）和本地版本文件。目录含密钥，应限制访问权限并纳入备份。
- **网络**：Hachime 默认监听 `2003` 端口。对外提供站点时，在它前面放置负责 TLS 的反向代理，不要直接公开管理端口。

当前按单实例部署设计。不要用同一数据目录或同一 SQLite 文件同时启动多个副本。确实需要横向扩容时，至少应把数据库和版本存储外置，并评估任务记录、脚本分类等本地状态以及缺少共享限流的组件。

## 数据与持久化

| 启动方式 | 默认数据位置 | 备份内容 |
| --- | --- | --- |
| 仓库根目录 `npm start` | 仓库下的 `data/` | 整个目录 |
| `deploy/` 下的 Docker Compose | 命名卷 `hachime-data`，容器内为 `/data` | 命名卷中的整个目录 |
| 直接运行编译后的服务 | 未设置时为 `~/hachime-data`（存在旧的 `~/mofu-data` 时兼容使用） | 建议始终显式设置 `MOFU_DATA_DIR` |

数据目录中包含引导写入的 `instance-config.json`、SQLite 数据库 `hachime.sqlite`（或 MySQL 连接配置）、本地存储的站点产物，以及任务和脚本分类数据。使用 SQLite 时，停止写入后再复制文件；不要在服务运行时只复制数据库文件而遗漏配置。使用对象存储时，站点产物在远端，备份数据目录仍不能替代对象存储备份。

从源码启动时，`npm start` 会自动把工作目录指向 `apps/server`，并设置默认数据目录和端口；直接运行编译后的 `apps/server/dist/app.js` 不会自动应用这些默认值，必须自行提供必要环境变量。

## 使用 Node.js 运行

```bash
git clone https://github.com/yuxino/Hachime.git
cd Hachime
npm install
npm run build
npm start
```

首次访问 `http://localhost:2003`，输入日志中的一次性 Setup Token 完成引导。之后用相同的用户和数据目录重启，数据位于仓库的 `data/`。端口和路径可以通过环境变量覆盖，例如：

```bash
PORT=8080 MOFU_DATA_DIR=/var/lib/hachime npm start
```

准备通过正式域名访问时，先配置 HTTPS 反向代理和 `MOFU_ADMIN_ORIGIN=https://hachime.example.com`，再通过该域名完成引导或重启。控制台只认匹配的管理域名等受信主机；在 `localhost` 完成初始化后再换域名的部署需要更新 `MOFU_ADMIN_ORIGIN`，否则域名根路径可能被当成托管站点请求。该值必须只包含 `http/https` 的来源，不能带路径、参数或凭证。

服务进程本身不读取 `.env` 文件。请用 systemd 的 `Environment=`/`EnvironmentFile=`、容器 `environment` 或 shell 导出来设置环境变量。可以把 [`.env.example`](../.env.example) 当作变量参考，但不要把含有真实密钥的文件提交到 Git。

## 使用 Docker Compose

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d --build
docker compose logs -f hachime
```

打开 `http://localhost:2003`，填入一次性 Setup Token 完成初始化。配置和本地版本文件保存在命名卷 `hachime-data`。`docker compose down` 会停止并移除容器但保留卷；不要使用 `down -v`，那会删除数据。

仓库中的 Compose 配置把 `2003` 映射到了主机所有地址。仅在本机通过反向代理访问时，建议改为只绑定回环地址，例如 `ports: ["127.0.0.1:2003:2003"]`，并限制主机防火墙。修改 Compose 后可执行 `docker compose up -d` 应用。

## MySQL 8

可以在首次引导时选择现有 MySQL 8 服务，填入地址、端口、数据库名、用户和密码；数据库需要提前创建，账号需要对目标数据库有足够权限。使用 SQLite 时不需要外部数据库；使用 MySQL 才能开启访问统计等功能。

仓库还提供了自带 MySQL 的 Compose 配置。启动前请设置两个密码变量，不要使用文件中的默认值：

```bash
cd deploy
export MOFU_MYSQL_PASSWORD='<应用数据库密码>'
export MOFU_MYSQL_ROOT_PASSWORD='<root 密码>'
docker compose -f docker-compose.mysql.yml up -d --build
```

在引导页选择 **MySQL 8**，主机填 `mysql`，端口填 `3306`，数据库名和用户名都填 `hachime`，密码填写 `MOFU_MYSQL_PASSWORD` 的值。MySQL 数据保存在单独的 `hachime-mysql` 卷中，备份时不能只备份 Hachime 的 `hachime-data`。Compose 的默认应用数据库密码仅适合首次实验；如果数据库卷已经初始化，修改 Compose 变量不会自动修改数据库里的账号密码。

访问统计需要额外的统计表，不会因为选了 MySQL 就自动开启。迁移步骤见使用指南的[访问统计](usage.zh-CN.md#访问统计)。

## 对象存储

首次引导可选择本地磁盘或以下对象存储：阿里云 OSS、腾讯云 COS、Cloudflare R2 和 S3 兼容服务（如 MinIO、AWS S3、Backblaze B2）。

- **阿里云 OSS**：填写区域（例如 `oss-cn-hangzhou`）、桶、AccessKey ID/Secret；没有特殊需求时可留空 endpoint。
- **腾讯云 COS**：填写区域（例如 `ap-guangzhou`）、桶和访问凭据。
- **Cloudflare R2**：区域填 `auto`，endpoint 使用账号对应的 R2 S3 API 地址。
- **S3 兼容**：填写服务商的 S3 endpoint、区域、桶和访问凭据。

还要提供浏览器或网关可以访问的**公开基础地址**（`publicBaseUrl` / `RELEASE_PUBLIC_BASE_URL`），以及可读写的存储桶。存储的凭据只保存在服务端；只授予该账号目标桶所需的读写权限，不要复用根账号密钥。公开基础地址应指向实际提供产物的域名；若配合 CDN，访问控制、刷新缓存和证书都由该 CDN 独立处理。

引导会把所选项写入实例配置。迁移存储时先备份数据和旧产物，再修改配置或环境变量并重启；外部桶中的旧文件不会随实例配置一起迁移。

## HTTPS 与泛域名

假设实例位于 `hachime.example.com`，发布根域名为 `example.com`。建议的 DNS 和代理关系如下：

| 主机名 | 用途 |
| --- | --- |
| `hachime.example.com` | 控制台和 API，设置 `MOFU_ADMIN_ORIGIN=https://hachime.example.com` |
| `*.example.com` | 项目主域名及版本预览，如 `demo-site.example.com`、`demo-site-v3.example.com` |
| 自定义域名 | 项目绑定后同样解析到代理 |

把上述记录解析到反向代理主机；代理负责证书并把流量转发到 `127.0.0.1:2003`。泛域名证书通常需要 DNS-01 验证；Caddy 的自动 HTTPS 只有在配置了相应 DNS 插件后才能为 `*.example.com` 自动签发。也可以使用云厂商证书或 `acme.sh` 签发后交给 Nginx。若使用专门的发布根域（如 `apps.example.com`），把代理主机名和证书覆盖范围相应改为 `*.apps.example.com`。

代理需要满足：

- 透传或保留原始 `Host`，Hachime 根据它识别控制台、项目和版本；不要统一改写为 `localhost`。
- 传递 `X-Forwarded-For`、`X-Forwarded-Proto` 等标准转发头。Hachime 只信任来自回环地址的代理转发信息。
- 为管理 API、控制台和受保护站点关闭共享缓存；不要把服务端 `401`/`503` 页面缓存为公开内容。
- 自定义域名也要保留原始 `Host`，并加入代理监听和证书 SAN。
- 只有受信任的反向代理能访问 Hachime 端口，否则客户端可以绕过代理伪造转发信息。

可从仓库中的 [Caddy 示例](../deploy/Caddyfile.example) 和 [Nginx 示例](../deploy/nginx.example.conf) 开始修改。两者都以根域 `example.com` 为占位，示例不会自动替换域名、证书路径或配置你的真实 DNS；启用之前逐项替换并验证项目域名、预览域名和自定义域名。

## 配置参考

下面的名称是当前服务端实际读取的变量。服务端和本仓库的示例使用 `MOFU_*` 名称；部分核心设置接受 `HACHIME_*` 作为回退别名，两者同时存在时 `MOFU_*` 优先，但 `npm start` 和持久化配置并非对每个字段都识别别名。因此服务端请统一使用 `MOFU_*`；**CLI 相反，优先读取 `HACHIME_*`**。通常只需要用首次引导完成设置，只有覆盖持久化配置或自动化部署时才需要环境变量。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `2003` | 服务监听端口。 |
| `MOFU_DATA_DIR` | 见“数据与持久化” | 持久化数据目录。 |
| `MOFU_ADMIN_ORIGIN` | 启动时的推导值 | 控制台公开来源，例如 `https://hachime.example.com`。用于识别控制台请求和允许的后台跨域来源。 |
| `MOFU_SETUP_ENABLED` | `true` | 未初始化且未设置两枚令牌时启用引导页。初始化成功后引导不会重复可用。 |
| `MOFU_SETUP_TOKEN` | 随机生成并打印 | 可选的固定一次性 Setup Token；留空则首次启动生成并输出到日志。 |
| `MOFU_ADMIN_TOKEN` | 引导中生成或自定义 | 管理员密钥，至少 10 个字符。用于项目、域名、访问策略和统计管理。 |
| `MOFU_RELEASE_TOKEN` | 引导中生成或自定义 | 发布密钥，至少 32 个字符，只用于预留、上传和完成构建。两枚令牌必须不同。 |
| `MOFU_ROOT_DOMAIN` | 空 | 可选发布根域名，例如 `example.com`。引导中设置的值会持久化。 |
| `MOFU_DB_TYPE` | 由引导保存 | `sqlite` 或 `mysql`，首次引导默认 SQLite。选择 MySQL 时还需要 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`。 |
| `MOFU_STORAGE_DRIVER` | 由引导保存 | `local`、`aliyun-oss`、`tencent-cos`、`cloudflare-r2` 或 `s3`，首次引导默认本地磁盘。非本地存储还需要 `OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`RELEASE_PUBLIC_BASE_URL`，按服务商可选 `OSS_ENDPOINT`。 |
| `AUTH_GATE_ENABLED` | 引导中按是否设置口令决定 | 启用项目口令验证。开启时需要 `AUTH_GATE_PASSWORD` 和至少 32 个字符的随机 `AUTH_GATE_COOKIE_SECRET`。 |
| `ANALYTICS_ENABLED` | `false` | 开启访问统计，仅 MySQL 8 支持。开启前先完成统计迁移。 |
| `ANALYTICS_GEO_PROVIDER` | 空 | 可选的 IP 地区来源：`ipinfo` 或 `ipwhois`。`ipinfo` 需要 `IPINFO_TOKEN`；`ANALYTICS_GEO_DAILY_LIMIT` 默认 `800`。 |
| `MOFU_CONSOLE_DIST_DIR` | 自动查找 | 已构建控制台静态资源目录，通常只有自定义部署需要设置。 |

`.env.example` 还列出了可选的 GitHub 集成等高级变量。不要把示例占位文本当成真实密钥。修改环境变量后要重启服务；通过引导保存的配置和环境变量同时存在时，已提供的环境值优先。

## 健康检查与日志

```bash
curl -fsS http://127.0.0.1:2003/livez   # 进程存活
curl -fsS http://127.0.0.1:2003/readyz  # 实例可用时检查数据库连接
docker compose logs -f hachime          # Docker 日志
```

`/readyz` 在数据库断开或统计表与 `ANALYTICS_ENABLED=true` 不匹配时返回 `503`。它检查数据库可用性和结构，不会替你验证 DNS、证书或反向代理。Docker 镜像已经配置了基于 `/readyz` 的健康检查。

## 备份、恢复与升级

1. **升级前备份。** 停止服务或让数据库进入一致快照，再备份数据目录；使用 MySQL 时用 `mysqldump`（或等价方案）导出数据库，并同时备份对象存储中的产物和本机 TLS/代理配置。确认备份不含公开可读权限。
2. **源码部署升级**：拉取新代码后执行 `npm install && npm run build`，再重启进程。如果版本说明要求显式数据迁移，先完成迁移和备份检查。
3. **Docker 升级**：拉取新代码，执行 `docker compose build --pull && docker compose up -d`。新增环境变量要写入 Compose 配置；统计变更仍要先执行迁移，再开启开关和重启。
4. **恢复**：停止服务，恢复匹配的数据库快照和数据目录，再以原来的路径及权限启动。若数据库和文件来自不同时间点，版本记录可能与对象不一致；尽量成对恢复数据库、本地产物和对象存储备份。

涉及统计表时，先在 `apps/server` 中执行 `npm run migrate:analytics`，再用 `npm run migrate:analytics:check` 验证；迁移只读预览可以使用 `node dist/scripts/migrate-analytics.js`。不要在已有同名且结构不兼容的统计表上强行启用。
