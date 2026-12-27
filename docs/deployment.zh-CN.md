# 部署

**简体中文** · [English](deployment.md)

在同一个实例里，控制台负责管理项目，网关负责把请求交给对应版本。选好持久化位置后，再决定启动方式。

| 需求 | 从这里开始 |
| --- | --- |
| 在本机体验或开发 | [源码运行](#使用-nodejs-运行)，默认 SQLite 和本地磁盘 |
| 在服务器上运行单容器 | [Docker Compose](#使用-docker-compose) 和 [HTTPS 与泛域名](#https-与泛域名) |
| 要采集访问统计 | 初始化时选 [MySQL 8](#mysql-8)，再[迁移统计表](usage.zh-CN.md#访问统计) |
| 已有实例 | [升级和恢复](#备份恢复与升级)，保留原数据目录和卷 |

发布站点与回滚见[使用指南](usage.zh-CN.md)。

下方 Node.js 和 Docker 命令使用 `v0.2.10`。若 [GitHub Releases](https://github.com/yuxino/Hachime/releases) 尚未列出该版本，请换成最新正式版标签。

## 运行要求

- **源码构建**需要 Node.js 22.12 或更高版本。若安装 `better-sqlite3` 时需要本地编译，Linux 上请准备 `python3`、`make` 和 `g++`。使用 Docker 时镜像在构建阶段安装这些依赖。
- **独立 CLI** 需要 Node.js 20 或更高版本，可以在开发机或 CI 上运行。
- **持久化目录**保存实例配置、数据库（SQLite）和本地版本文件。目录含密钥，应限制访问权限并纳入备份。
- **网关**默认监听 `2003` 端口。对外提供站点时，在它前面放置负责 TLS 的反向代理，不要直接公开管理端口。

当前按单实例部署设计。不要用同一数据目录或同一 SQLite 文件同时启动多个副本。确实需要横向扩容时，至少应把数据库和版本存储外置，并评估任务记录、脚本分类等本地状态以及缺少共享限流的组件。

## 数据与持久化

| 启动方式 | 默认数据位置 | 备份内容 |
| --- | --- | --- |
| 仓库根目录 `npm start` | 仓库下的 `data/` | 整个目录 |
| `deploy/` 下的 Docker Compose | Compose 卷 `hachime-data`，挂载到 `/data` | 命名卷中的整个目录 |
| 直接运行编译后的服务 | 未设置时为 `~/hachime-data`（仅旧目录 `~/mofu-data` 存在时沿用旧目录） | 建议始终显式设置 `MOFU_DATA_DIR` |

数据目录中包含引导写入的 `instance-config.json`、SQLite 数据库 `hachime.sqlite`（或 MySQL 连接配置）、本地存储的站点产物，以及任务和脚本分类数据。使用 SQLite 时，停止写入后再复制文件。不要在服务运行时只复制数据库文件而遗漏配置。使用对象存储时，站点产物在远端，备份数据目录仍不能替代对象存储备份。

从仓库根目录执行 `npm start` 时，启动器把服务进程的工作目录设为 `apps/server`。自定义数据路径请使用绝对路径，避免切换工作目录后实例看似丢失。若设置了 `MOFU_INSTANCE_CONFIG_PATH`、`MOFU_SQLITE_PATH`、`MOFU_LOCAL_STORAGE_DIR`、`CI_TASK_STORE_PATH` 或 `SCRIPT_CATEGORY_STORE_PATH`，备份还要覆盖这些路径。升级旧实例时，同一数据目录内若只有 `mofu.sqlite`，网关会继续使用它。

## 使用 Node.js 运行

```bash
git clone --depth 1 --branch v0.2.10 https://github.com/yuxino/Hachime.git &&
cd Hachime &&
npm ci &&
npm run build &&
PORT=2003 HACHIME_BIND_HOST=127.0.0.1 npm start
```

在 Bash 或 zsh 的私密终端运行。此命令将服务限制在本机 IPv4 回环地址。旧版本可能不识别 `HACHIME_BIND_HOST`，启动前请核对版本和防火墙。未设置时保留原有的全接口监听方式。已有实例或端口被占用时先停止安装，核实数据目录和运行中的服务。

首次访问 `http://localhost:2003`，输入日志中的一次性 Setup Token 完成引导。正式部署建议在**第一次启动之前**就固定目录并授予运行用户读写权限。例如，以下命令可替换上面的 `npm start`。

```bash
HACHIME_BIND_HOST=127.0.0.1 PORT=8080 MOFU_DATA_DIR=/var/lib/hachime npm start
```

如果使用正式域名，先配置代理和 `MOFU_ADMIN_ORIGIN=https://hachime.example.com`，通过该域名完成引导。来源只包含协议、主机和可选端口，不含路径。**从本机地址迁移到域名时**，同时核对管理来源、发布根域名和产物基础地址。使用本地存储时，原先保存的 `http://localhost:2003/__local-releases` 可能需要通过 `RELEASE_PUBLIC_BASE_URL` 覆盖。旧版本可能仍引用旧地址，切换前检查版本预览、脚本和样式请求。

服务进程本身不读取 `.env` 文件。请用 systemd 的 `Environment=`/`EnvironmentFile=`、容器 `environment` 或 shell 导出来设置环境变量。可以把 [`.env.example`](../.env.example) 当作变量参考，但不要把含有真实密钥的文件提交到 Git。

![初始化向导默认使用 SQLite 和本地磁盘](images/setup-wizard.png)

## 使用 Docker Compose

```bash
git clone --depth 1 --branch v0.2.10 https://github.com/yuxino/Hachime.git &&
cd Hachime/deploy &&
export HACHIME_PUBLISHED_PORT=127.0.0.1:2003 &&
docker compose up -d --build &&
docker compose logs -f hachime
```

打开 `http://localhost:2003`，填入一次性 Setup Token 完成初始化。配置和本地版本文件保存在 `hachime-data`。实际卷名通常带 Compose 项目前缀。升级时保持相同的项目名和卷挂载，可用 `docker inspect hachime --format '{{json .Mounts}}'` 核对。`docker compose down` 保留卷，`down -v` 会删除卷内数据。

两个 Compose 配置都支持 `HACHIME_PUBLISHED_PORT`。上面的导出仅在当前终端生效。请将 `HACHIME_PUBLISHED_PORT=127.0.0.1:2003` 写入 `deploy/.env` 并保留原有设置，避免换终端或升级时重新开放端口。未设置的实例仍沿用 `2003:2003`，会向所有网络接口发布端口。用 `docker compose port hachime 2003` 核对，预期为 `127.0.0.1:2003`。保密启动日志，按 Ctrl+C 退出日志查看。

## MySQL 8

使用现有 MySQL 8 时，先创建独立的空数据库，并在该库执行 [mysql-init.sql](../deploy/mysql-init.sql)。脚本会创建发布、域名、运行设置、环境、脚本、灰度和预览授权所需的核心表。已有数据库请先检查现有表和升级说明，不要重新执行空库初始化脚本。首次引导会先验证数据库连接和表结构，验证失败可以更正后重试。

如果需要随应用启动一个 MySQL 服务，在工程根目录运行下列命令。启动前必须通过密钥管理工具或私有环境配置提供 `MOFU_MYSQL_PASSWORD` 与 `MOFU_MYSQL_ROOT_PASSWORD`，避免将真实密码放入命令历史。

```bash
cd deploy &&
export HACHIME_PUBLISHED_PORT=127.0.0.1:2003 &&
docker compose -f docker-compose.mysql.yml up -d --build
```

MySQL 容器会在新数据卷首次启动时自动执行建表脚本。已有卷不会重跑脚本。若先前的部署只创建了空库，确认目标库为空后，可手动导入脚本。请保留现有数据卷。

在引导页选择 **MySQL 8**，主机填 `mysql`，端口填 `3306`，数据库名和用户名都填 `hachime`，密码填写 `MOFU_MYSQL_PASSWORD` 的值。MySQL 数据保存在单独的 `hachime-mysql` 卷中，备份时不能只备份 Hachime 的 `hachime-data`。数据库卷初始化后，修改 Compose 变量不会自动更新数据库账号密码。此后执行升级、重启、查看日志等命令都要使用同一个 `-f docker-compose.mysql.yml`。更改启动文件不会把原来的 SQLite 数据迁移到 MySQL。

访问统计需要额外的统计表，不会因为选了 MySQL 就自动开启。迁移步骤见使用指南的[访问统计](usage.zh-CN.md#访问统计)。

## 对象存储

首次引导可选择本地磁盘或远端对象存储，包括阿里云 OSS、腾讯云 COS、Cloudflare R2 和 S3 兼容服务（如 MinIO、AWS S3、Backblaze B2）。

- **阿里云 OSS** 填写区域（例如 `oss-cn-hangzhou`）、桶、AccessKey ID/Secret。没有特殊需求时可留空 endpoint。
- **腾讯云 COS** 填写区域（例如 `ap-guangzhou`）、桶和访问凭据。
- **Cloudflare R2** 区域填 `auto`，endpoint 使用账号对应的 R2 S3 API 地址。
- **S3 兼容** 填写服务商的 S3 endpoint、区域、桶和访问凭据。

还要提供浏览器或网关可以访问的**公开基础地址**（`publicBaseUrl` / `RELEASE_PUBLIC_BASE_URL`），以及可读写的存储桶。存储的凭据只保存在服务端。只授予该账号目标桶所需的读写权限，不要复用根账号密钥。公开基础地址应指向实际提供产物的域名。若配合 CDN，访问控制、刷新缓存和证书都由该 CDN 独立处理。

**从旧网关升级云存储实例。** 暂停发布和签发，等所有旧上传链接过期（默认 15 分钟），确认没有仍在传输的请求，再启动新网关。避免新旧网关同时写同一个桶。已签发的旧链接仍能写入原位置，升级无法撤销它们。

新签名只写临时目录 `fe-upload/<预览标识>/`。服务端按对象标识有条件地复制到 `fe-build/`，再次核对文件后才切换流量。请在测试桶验证列举、读取、写入、有条件复制和删除权限。限制临时目录的公开访问，只对该目录设置足够长的过期清理规则，以处理迟到的上传和清理失败。复制会增加请求数和短时存储用量。持有桶写权限的旧式直传工具仍可修改文件，建议改用网关签发的上传链接。门禁只保护经过网关的请求，私密项目还要禁止绕过网关直接读取存储桶或 CDN。

从浏览器上传时，请在存储桶的 CORS 规则中允许控制台的准确来源、`PUT` 方法和签名要求的请求头（如 `Content-Type` 和 `Cache-Control`）。只给控制台配置需要的权限。若无法修改桶的 CORS，可在本地使用 CLI 发布。

引导会把所选项写入实例配置。迁移存储时先备份数据和旧产物，再修改配置或环境变量并重启。外部桶中的旧文件不会随实例配置一起迁移。

## HTTPS 与泛域名

假设实例位于 `hachime.example.com`，发布根域名为 `example.com`。DNS 和代理应覆盖下列主机名。

| 主机名 | 用途 |
| --- | --- |
| `hachime.example.com` | 控制台和 API，设置 `MOFU_ADMIN_ORIGIN=https://hachime.example.com` |
| `*.example.com` | 生产项目、环境项目和 `pv-` 开头的[私密预览](previews.zh-CN.md)域名 |
| 自定义域名 | 项目绑定后同样解析到代理 |

把上述记录解析到反向代理主机。代理负责证书并把流量转发到 `127.0.0.1:2003`。泛域名证书通常需要 DNS-01 验证。Caddy 的自动 HTTPS 只有在配置了相应 DNS 插件后才能为 `*.example.com` 自动签发。也可以使用云厂商证书或 `acme.sh` 签发后交给 Nginx。若使用专门的发布根域（如 `apps.example.com`），把代理主机名和证书覆盖范围相应改为 `*.apps.example.com`。

代理配置请逐项核对。

- 透传或保留原始 `Host`，Hachime 根据它识别控制台、项目和版本。不要统一改写为 `localhost`。
- 边缘代理要清理客户端伪造的转发头，正确传递 `X-Forwarded-Proto` 和 `X-Forwarded-For`。Hachime 默认信任回环地址上的代理。
- 禁止共享缓存私有页面、资源、管理接口和控制台，也不要缓存授权相关的 `401`、`404`、`503` 响应。转发 `/__hachime/access` 时保留 POST 请求体、Origin 和 Cookie。
- 自定义域名也要保留原始 `Host`，并加入代理监听和证书 SAN。
- 只有受信任的反向代理能访问 Hachime 端口，否则客户端可以绕过代理伪造转发信息。

**Docker 和非本机代理。** 如果 Hachime 看到的上游是网桥或内网地址，在服务端配置 `HACHIME_TRUSTED_PROXY_IPS`，仅填可信代理实际连接到网关的 IP。例如 `HACHIME_TRUSTED_PROXY_IPS=172.19.0.2,172.19.0.3` 表示两台代理。请替换为实际地址，多项用逗号分隔，不支持 CIDR 网段。Compose 用户可写入 `services.hachime.environment`，修改后重启进程或重新创建容器。如果网关不信任代理，它可能把外部 HTTPS 识别为 HTTP，导致私密预览返回 `404`。先核对原始主机名和协议再检查授权。

可从仓库中的 [Caddy 示例](../deploy/Caddyfile.example) 和 [Nginx 示例](../deploy/nginx.example.conf) 开始修改。两者都以根域 `example.com` 为占位，示例不会自动替换域名、证书路径或配置你的真实 DNS。启用之前逐项替换并验证项目域名、预览域名和自定义域名。

## 配置参考

下表沿用服务端的 `MOFU_*` 名称。启动和首次引导也接受 `HACHIME_DATA_DIR`、`HACHIME_SETUP_ENABLED`、`HACHIME_SETUP_TOKEN`、`HACHIME_INSTANCE_CONFIG_PATH` 和 `HACHIME_CONSOLE_DIST_DIR`。同名变量同时设置时，服务端优先使用 `MOFU_*`，CLI 优先使用 `HACHIME_*`。实例配置文件损坏时，请从备份恢复，避免覆盖原有密钥。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `2003` | 服务监听端口。 |
| `MOFU_DATA_DIR` | 见“数据与持久化” | 持久化数据目录。 |
| `MOFU_ADMIN_ORIGIN` | 启动时的推导值 | 控制台公开来源，例如 `https://hachime.example.com`。用于识别控制台请求和允许的后台跨域来源。 |
| `HACHIME_OIDC_CONFIG` | 未设置 | 仅限服务端的 JSON，包含身份提供方、端点、客户端标识和项目来源。详见[项目门禁与单点登录](access.zh-CN.md)。 |
| `HACHIME_OIDC_CLIENT_SECRET` | 未设置 | 单独保存的服务端凭据。两项 OIDC 配置需要同时提供，配置无效会中止启动。 |
| `HACHIME_TRUSTED_PROXY_IPS` | 仅回环地址 | 额外信任的代理 IP，多个地址用逗号分隔，不支持 CIDR。 |
| `MOFU_SETUP_ENABLED` | `true` | 未初始化且未设置两枚令牌时启用引导页。初始化成功后引导不会重复可用。 |
| `MOFU_SETUP_TOKEN` | 随机生成并打印 | 可选的固定一次性 Setup Token。留空则首次启动生成并输出到日志。 |
| `MOFU_ADMIN_TOKEN` | 引导中生成或自定义 | 管理员密钥，至少 10 个可打印 ASCII 字符，不能含空格。用于项目、域名、访问策略和统计管理。 |
| `MOFU_RELEASE_TOKEN` | 引导中生成或自定义 | 发布密钥，至少 32 个可打印 ASCII 字符，不能含空格，用于预留、上传和完成构建。两枚令牌必须不同。 |
| `MOFU_ROOT_DOMAIN` | 空 | 只填域名，如 `example.com`，省去协议、端口和 `*.`。本机 HTTP 引导留空时会使用 `*.localhost`。 |
| `MOFU_DB_TYPE` | 由引导保存 | `sqlite` 或 `mysql`，首次引导默认 SQLite。选择 MySQL 时还需要 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`。 |
| `MOFU_STORAGE_DRIVER` | 由引导保存 | `local`、`aliyun-oss`、`tencent-cos`、`cloudflare-r2` 或 `s3`，首次引导默认本地磁盘。非本地存储还需要 `OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`RELEASE_PUBLIC_BASE_URL`，按服务商可选 `OSS_ENDPOINT`。 |
| `AUTH_GATE_ENABLED` | 引导中按是否设置口令决定 | 启用项目口令验证。开启时需要 `AUTH_GATE_PASSWORD` 和至少 32 个字符的随机 `AUTH_GATE_COOKIE_SECRET`。 |
| `ANALYTICS_ENABLED` | `false` | 开启访问统计，仅 MySQL 8 支持。开启前先完成统计迁移。 |
| `ANALYTICS_GEO_PROVIDER` | 空 | 可选的 IP 地区来源包括 `ipinfo` 或 `ipwhois`。`ipinfo` 需要 `IPINFO_TOKEN`。`ANALYTICS_GEO_DAILY_LIMIT` 默认 `800`。 |
| `MOFU_CONSOLE_DIST_DIR` | 自动查找 | 已构建控制台静态资源目录，通常只有自定义部署需要设置。 |

`.env.example` 还列出了可选的 GitHub 集成等高级变量。不要把示例占位文本当成真实密钥。修改环境变量后要重启服务。通过引导保存的配置和环境变量同时存在时，已提供的环境值优先。

## 健康检查与日志

```bash
curl -fsS http://127.0.0.1:2003/livez
curl -fsS http://127.0.0.1:2003/api/v1/setup/status
curl -fsS http://127.0.0.1:2003/readyz
```

- `/livez` 检查进程是否响应。Docker 部署可在 `deploy/` 下用 `docker compose logs --tail=100 hachime` 查看日志，分享前请移除密钥。
- 初始化完成后，`/api/v1/setup/status` 应返回 `data.initialized=true` 和 `data.setupRequired=false`。升级后如果再次要求初始化，请停止操作并检查原目录、配置路径和卷挂载。
- 如果首次提交引导后连接中断，先核对初始化状态。若已完成，用保存的管理员密钥登录。未收到密钥时，请服务器管理员在本机检查实例配置文件。不要删除数据目录重新初始化。
- Docker 健康检查使用 `/readyz`。初始化前会返回 HTTP 200，内容为 `status=setup_required`、`database=unconfigured`。初始化后应返回 HTTP 200 和 `status=ok`、`database=connected`。数据库连接失败时返回 HTTP 503。还需单独验证域名、HTTPS 和站点资源。

## 备份、恢复与升级

从 v0.2.9 升级到 v0.2.10 无需迁移数据库。请配套更新网关、控制台和 CLI，并检查反向代理是否转发 `Range` 请求头、保留 `Content-Range` 响应头，以便[播放 WebM 音视频并拖动进度条](usage.zh-CN.md#webm-音视频)。

控制台通过两个独立接口分别读取[脚本生效范围摘要](scripts.zh-CN.md#设置生效范围)和所选项目或环境中单个脚本的参数值。若旧网关缺少相应接口，控制台会停止该项读取并提示配套更新，不会改用旧接口读取全部参数值。

v0.2.9 更新了控制台。切换上传目录时，自动建议的项目标识会跟随目录变化，手动填写的标识保持不变。取消构建后，页面恢复滚动，键盘焦点回到入口。与 v0.2.8 相比，网关代码和数据库结构均未变化。

v0.2.8 修复了 CLI 重试发布时对访问选项的处理。与 v0.2.7 相比，网关代码和数据库结构均未变化。若有未确认的发布，升级前请查看 [CLI 恢复说明](../packages/cli/README.md#连接中断)。

从 v0.2.6 升级到 v0.2.7 无需新增表或字段。[手机调试](previews.zh-CN.md#手机调试)复用预览授权表和现有泛域名，保留 `/__hachime/debug/` 路径。代理需保留原始 Host、协议和 Cookie，转发 HEAD 请求并遵守 `private, no-store`。回退前先撤销调试，再按原配置切回旧网关和控制台。未过期且未撤销的记录在重新升级后可能恢复可用。

**项目回滚**只切换某个站点的版本。[切换站点版本](usage.zh-CN.md#切换回滚与删除)无需升级网关。下列步骤针对 Hachime 实例本身。

1. **记录现状。** 记录当前代码提交或镜像、Compose 项目名、配置路径、环境变量来源和数据路径。选一个项目记下线上地址和验收构建，避免记录分享凭据。
2. **建立一致备份。** 暂停发布并停止应用进程。复制整个数据目录及自定义路径。MySQL 实例还要导出数据库，对象存储需要单独备份产物。备份中含密钥，限制读取权限并在隔离环境验证可恢复。
3. **准备新版本。** 构建匹配的版本，按下文完成预览和环境迁移。启用统计的实例还需检查[统计表迁移](usage.zh-CN.md#访问统计)。
4. **切换与验收。** 用原环境和数据路径启动，核对三个健康检查、项目列表、版本记录和线上站点。通过控制台打开一次新预览，在独立浏览器会话中访问不含授权信息的预览地址，应返回 `404`。核验后再恢复写入。
5. **必要时恢复。** 停止新服务并保留当前状态，配套恢复应用、配置、数据库和产物。不要把私有流量切回缺少授权检查的旧网关。

源码部署在新版本工程根目录构建。`npm run test:smoke` 使用一次性实例，与现有项目数据隔离。

```bash
npm ci
npm run build
npm run test:smoke
```

SQLite 在启动时自动同步核心表并检查预览标识。SQLite Compose 用户在原 `deploy/` 目录使用原数据卷执行以下命令。

```bash
docker compose -f docker-compose.yml build --pull hachime
docker compose -f docker-compose.yml up -d hachime
```

### 升级已有的 MySQL 8 数据库

**先停写并备份。** 使用本次构建的网关，停止所有网关实例和 CI 发布任务，保留 MySQL 运行。下面的 Node.js 与 Compose 两种方式任选一种。使用当前版本初始化的新数据库已包含这些核心表。

四项迁移依次补齐随机预览标识、增加环境关联表和预览授权表，并添加项目门禁外观字段。现有构建会保留，不会按项目名后缀自动关联环境。第一项还会标记兼容旧地址的历史构建，分享前请检查[历史预览权限](previews.zh-CN.md)。

**Node.js 部署。** 完成源码构建后，在仓库根目录安全配置原实例的 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD` 和 `DB_NAME`，先预演。

```bash
cd apps/server &&
node dist/scripts/migrate-preview-id.js &&
node dist/scripts/migrate-project-environment.js &&
node dist/scripts/migrate-preview-grant.js &&
node dist/scripts/migrate-gate-brand.js
```

确认预演结果后，留在 `apps/server` 中依次执行并检查。

```bash
npm run migrate:preview-id && npm run migrate:preview-id:check &&
npm run migrate:project-environment && npm run migrate:project-environment:check &&
npm run migrate:preview-grant && npm run migrate:preview-grant:check &&
npm run migrate:gate-brand && npm run migrate:gate-brand:check
```

**MySQL Compose 部署。** 在原 `deploy/` 目录中保留 Compose 项目名和两枚 MySQL 密码变量，通过安全配置导出 `DB_PASSWORD`，使用现有数据库应用密码。先构建新镜像。

```bash
docker compose -f docker-compose.mysql.yml build --pull hachime
```

使用一次性容器预演。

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

核对四项预演结果后依次执行并检查。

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

任意命令失败，请先排查原因，暂缓启动。四项检查全部通过后，Compose 用户运行 `docker compose -f docker-compose.mysql.yml up -d hachime`，Node.js 用户重新启动服务。按上文步骤验收。
