# 架构说明

**简体中文** · [English](architecture.md)

Hachime 是一个同时提供静态站点网关和管理控制面的 Node.js 单进程应用，构建后的 Web 控制台也由这个进程提供。控制台、[命令行](../packages/cli/README.md)和组合 GitHub Action 通过 API 管理发布。上传到远端存储时，客户端可以使用短时签名地址直传文件。数据库写入由服务端完成。

## 组成

| 组件 | 职责 |
| --- | --- |
| `apps/server` | Express HTTP 服务、`/api/v1` REST API、项目域名上的发布网关、首次启动 API、HTML 改写和访问统计采集。 |
| `apps/console` | React 控制台和初始化向导，构建为静态资源，由服务端在配置的管理域名上提供。 |
| `packages/cli` | `hachime` 命令行，负责发布、项目查询、回滚、口令策略和项目清理，同时提供分步预留/构建/发布的组合 Action。 |
| `deploy/` | SQLite 或 MySQL 的 Docker Compose 示例和反向代理模板。 |

```mermaid
flowchart LR
    visitor[访客浏览器] --> proxy[HTTPS 反向代理]
    operator[Web 控制台] --> proxy
    cli[CLI 或 CI] --> proxy
    proxy --> server[Hachime 进程]
    server --> db[(SQLite 或 MySQL 8)]
    server --> local[(本地磁盘)]
    server --> bucket[(远端存储桶)]
    operator -. 签名直传 .-> bucket
    cli -. 签名直传 .-> bucket
```

反向代理由部署者提供，负责终止 TLS 并保留原始主机名。本机体验可直接使用 HTTP。

## 请求链路

1. **定位站点。** 对项目请求，网关根据 `Host` 请求头、发布根域名或已启用的自定义域名绑定，确定项目和可选的版本号。
2. **选择版本。** 项目主域名通常提供线上版本，灰度规则可将部分流量导向候选。`pv-` 预览域名需要先验证对应的访问授权，随后固定到具体构建。独立环境需要独立的环境授权。
3. **检查访问策略。** `offline` 项目返回 `503`。`passcode` 项目在浏览器没有有效签名 Cookie 时返回 `401` 和门禁页。`public` 只跳过口令检查。已启用的[组织登录和群组规则](access.zh-CN.md)仍需满足。
4. **读取并改写 HTML。** 服务端取得所选 HTML，按项目配置的注入位置写入已启用的共享脚本，并在统计开启时注入采集器。静态资源本身不经过 HTML 改写。
5. **返回响应。** 网关按版本设置缓存。入口 HTML 不作长期缓存，内容不可变的版本资源可长期缓存。

管理 API 和托管站点请求走不同的鉴权链路。管理 API 要求携带管理密钥或发布密钥的 Bearer 令牌，并根据配置的管理来源执行 CORS。接口级边界见[服务端 API 鉴权说明](../apps/server/docs/api-authentication.md)。

## 从上传到回滚

1. **预留。** 客户端使用发布密钥请求 `POST /api/v1/releases/builds/reserve`，网关分配版本号并记录当时的发布策略。
2. **上传。** 客户端分批申请上传地址，传输文件和 `meta.json`。文件上传成功后还要确认版本。
3. **确认。** 客户端对已预留的构建执行 finalize。若丢失响应，重试同一版本的确认。自动模式会切换线上版本，候选模式保留现有线上版本。
4. **回滚。** 执行 `hachime rollback demo-site` 时，CLI 将观察到的线上构建 ID 传给 `POST /api/v1/releases/projects/demo-site/builds/rollback-previous`。服务端在项目锁内核对 ID，按最近激活时间选择其他曾经上线的版本。若线上版本已变、没有历史上线记录或时间戳并列，则中止操作。需要激活从未上线的候选时，必须明确指定目标版本。

控制台根据 `activatedAt` 区分未上线候选和切换下来的旧版，两者的状态都可能是 `uploaded`。全量切换会结束当前灰度。版本切换只更新元数据，不改写文件。

## 版本与域名模型

- 项目由小写标识寻址。每次构建预留递增的版本号和一个存储前缀，上传结束后通过 finalize 请求收尾。
- 普通构建（`immediate`）在完成后上线。暂存构建（`stage`）保留为候选版本，等待激活或推广。切换线上版本只改变当前版本记录，不改写已有产物文件。
- 以 `example.com` 为根域名时，项目地址为 `demo-site.example.com`。版本预览使用 `pv-` 加 24 位随机十六进制标识。升级前已存在的兼容地址仍遵守原项目访问策略，详见[预览权限](previews.zh-CN.md)。
- 自定义域名绑定把外部主机名映射到项目。该域名要由反向代理转发并保留原始 `Host`。
- 网关根据可信代理判断转发协议和访客地址。默认信任回环地址，额外的代理 IP 填入 `HACHIME_TRUSTED_PROXY_IPS`，用逗号分隔，不支持 CIDR 网段。见[代理配置](deployment.zh-CN.md#https-与泛域名)。
- 项目设置控制运行时的路由模式（`history`、`hash`、`static`）、入口文件、资源前缀和访问策略。修改后下一次网关请求即生效，不需要重新构建产物。

## 数据与存储

默认情况下，`MOFU_DATA_DIR` 下保存实例配置、数据库和文件。

| 内容 | 用途 |
| --- | --- |
| `instance-config.json` | 初始化时写入的实例配置，包含控制面密钥、存储和数据库连接等信息，属于敏感文件。 |
| `hachime.sqlite` | 选择 SQLite 时的数据库。选择 MySQL 8 时，项目、构建、域名绑定、运行配置、脚本及统计表都保存在远端数据库。 |
| `releases/` | 本地存储的站点产物。使用远端驱动时产物在存储桶中。 |
| 任务和分类数据文件 | 本地保存的 CI 任务跟踪和脚本分类数据。 |

存储层支持 `local`、`aliyun-oss`、`tencent-cos`、`cloudflare-r2` 和 `s3`。默认由服务端签发短时上传地址并保管存储凭据。本地存储经服务端上传，远端存储支持浏览器或构建机直传。备份时要把实例配置、数据库和本地产物作为一致的整体。更完整的运维说明见[部署文档](deployment.zh-CN.md)。

## 扩展点

- **共享脚本。** 脚本库保存内容、参数定义、默认位置和默认启停状态。项目覆盖设置会在返回 HTML 时生效。
- **访问统计。** 可选的第一方同源采集运行在网关里，数据存入 MySQL 8。默认关闭，必须先显式迁移统计表，详见[统计实现说明](../apps/server/docs/analytics.md)。
- **自定义门禁页。** 部署名为 `auth` 的项目后，受保护站点的 `401` 响应会使用该项目 HTML，并注入验证所需元数据。页面通过服务端 API 提交共享口令。
- **可选 GitHub 集成。** 设置 `MOFU_GITHUB_OWNER` 后启用额外的 bootstrap 和中央发布工作流集成。未设置时关闭，与直接使用 CLI 发布是两回事。

## 边界

Hachime 托管静态文件，不会替站点运行后端、服务端渲染或 Server Actions，项目口令会话也不会自动授权其他独立服务的 API。

口令门禁只保护经过 Hachime 的请求。对象存储桶、CDN 或回源地址可能仍然可以直接访问产物文件。共享脚本和托管 HTML 同样运行在访客浏览器中，因此只应启用可信内容。对外暴露敏感内容或安装第三方脚本前请先阅读[安全说明](../SECURITY.zh-CN.md)。

运行部署见[部署说明](deployment.zh-CN.md)，日常操作见[使用指南](usage.zh-CN.md)。
