# 服务端 API 鉴权与独立后端接入

## 现有 API 的边界

- `/api/v1/admin/*`、项目/脚本管理、CI 查询、统计读取和其他非公开 API：每次由 Express 验证 `Authorization: Bearer <MOFU_ADMIN_TOKEN>`。
- `/api/v1/releases/builds/*`、`/api/v1/ci/live-logs`：仅接受 `MOFU_RELEASE_TOKEN`。管理员令牌与发布令牌不能互换。
- 缺失/错误凭据返回 `401`；已识别但作用域不符返回 `403`。错误体统一为 `{ code, message, data: null }`。查询参数、Cookie、代理头不能代替管理员 Bearer。
- `MOFU_ADMIN_AUTH_ENABLED=false` 仅供非生产开发；生产启动拒绝该配置。管理员令牌是可撤销的静态服务凭据，没有伪造的“自动过期”语义；需更换时由密钥管理员操作。
- 项目设置 `accessPolicy: passcode` 后，项目 runtime JSON、入口页面、版本域名和所有经 mofu 读取的资源（包括 JSON、JS）都会先验证签名 Cookie。失败不得访问项目源站；成功和失败都不允许共享缓存。
- `AUTH_GATE_ENABLED=false` 关闭登录/会话验证，并不会将现有 `passcode` 项目改为公开。受保护项目继续拒绝业务读取；确实需要公开的项目应显式改为 `public`。
- 仅指定 HTTP 方法开放健康检查、口令登录、项目会话检查、项目 runtime/index 以及统计采集；其中 runtime/index 仍由项目策略校验。root 挂载兼容托管页面，但管理/统计及会话验证的 root 别名被拒绝。

管理员认证和项目口令认证是两个独立作用域；项目 Cookie 不能取得后台管理权限。口令是共享项目访问资格，不是用户账号、项目成员角色或对象所有权。需要多用户权限的业务仍必须增加自己的授权规则。

## 项目会话接口

`POST /api/v1/auth/verify` 接收 `{ "password": "…", "redirect": "/target" }`，成功设置现有 `access_token` HttpOnly/Secure/SameSite=Lax Cookie。过期、签名篡改、空密钥和重复同名 Cookie 均会被拒绝。签名由服务端检查到期时间，不能通过前端登录标记绕过。

`GET /api/v1/auth/session` 只验证请求 Cookie：

- `200`：`{ "code": 0, "message": "项目会话有效", "data": { "authenticated": true } }`
- `401`：会话缺失/错误/过期，`data: null`。
- `403`：鉴权功能关闭，`data: null`。
- 不返回令牌、密钥或任何业务数据；响应 `Cache-Control: private, no-store, max-age=0`。

浏览器按现有 Cookie 发请求（跨域时需 `credentials: 'include'`）。前端 `401` 应清除登录状态和业务缓存并回登录；`403` 应呈现无权限，不能自动重试业务读取。Cookie 范围只采用显式 `RELEASE_ROOT_DOMAIN`；自定义域名使用 host-only Cookie，需在该域重新验证，不推测 `co.uk` 等公共后缀。

## 独立后端必须实际接入

mofu 当前托管静态产物，无法自动拦截另一个 Express/FastAPI/Next.js 服务的 API、SSR 或 Server Action。浏览器先访问 `/auth/session` 也不能保护独立后端：必须由后端或它前面的可信反向代理，每次在业务处理之前验证。

下面是 Nginx `auth_request` 接入示例（需 Nginx 编译包含该模块）。将地址改为部署内网的 mofu-api 和业务服务地址；两个 upstream 均不能另开公网绕过入口：

```nginx
# 同一 server 内，内部校验子请求不能被外部直接调用。
location = /_mofu_session {
    internal;
    proxy_pass http://127.0.0.1:2003/api/v1/auth/session;
    proxy_pass_request_body off;
    proxy_method GET;
    proxy_set_header Content-Length "";
    proxy_set_header Cookie $http_cookie;
    proxy_set_header Origin "";
    proxy_set_header Host $host;
    proxy_connect_timeout 2s;
    proxy_read_timeout 3s;
    proxy_cache off;
}

location /api/ {
    auth_request /_mofu_session;
    proxy_pass http://127.0.0.1:3001;
    proxy_cache off;
    add_header Cache-Control "private, no-store" always;
}
```

仅校验子请求返回 2xx 时 Nginx 才进入业务服务；401/403 直接拒绝，超时/5xx 也拒绝。确保业务服务的 `/api/`、其他代理别名、WebSocket 握手、SSR 和内部直连没有绕过这个入口。Cookie 登录的写请求仍需要业务端自己的 CSRF/Origin 校验和业务授权，CORS 本身不等于认证。

如果用应用中间件而不是 Nginx，可采用以下服务端模式；固定验证 URL 只来自服务端配置，不能来自客户端参数：

```ts
async function requireHachimeSession(req, res, next) {
  try {
    const response = await fetch(process.env.MOFU_SESSION_VERIFY_URL, {
      headers: { Cookie: req.headers.cookie || '' },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });
    if (response.status !== 200) {
      const status = response.status === 403 ? 403 : response.status === 401 ? 401 : 503;
      return res.status(status).json({ code: status, message: '访问未授权或验证不可用', data: null });
    }
    const payload = await response.json();
    if (payload.code !== 0 || payload.data?.authenticated !== true) {
      return res.status(503).json({ code: 503, message: '会话验证不可用', data: null });
    }
    res.setHeader('Cache-Control', 'private, no-store');
    next(); // 此后才可以读取业务数据。
  } catch {
    res.status(503).json({ code: 503, message: '会话验证不可用', data: null });
  }
}
app.use('/api', requireHachimeSession, businessRouter);
```

`MOFU_SESSION_VERIFY_URL` 是独立后端示例的配置，不是 mofu-api 新增必填变量。使用可信内网或 HTTPS URL；不要记录转发的 Cookie。共享口令仅证明持有会话，不能根据客户端传入的 `project`、Host、Origin 或代理头自行提升业务权限。

## CORS、源站和上线配置

后台跨域仅允许精确 `MOFU_ADMIN_ORIGIN`；项目公共端点支持实际同源、配置根域的 HTTPS 域名和数据库中已启用的绑定域名。不会从请求 Host 推测可信后缀；非法来源返回 403，预检只返回跨域许可，不授予 API 访问权。代理需覆盖而非拼接可信转发头；仅 loopback 代理受 Express 信任。非标准端口的跨域自定义域应通过同源代理接入。

复用 `MOFU_ADMIN_TOKEN`、`MOFU_RELEASE_TOKEN`、`AUTH_GATE_PASSWORD`、`AUTH_GATE_COOKIE_SECRET`、`RELEASE_ROOT_DOMAIN`、`MOFU_ADMIN_ORIGIN`，不需要鉴权数据库迁移，不新增或轮换任何现有密钥。生产必须设置 `NODE_ENV=production`、保留管理员鉴权并通过 HTTPS 提供 Cookie。

**静态 CDN/OSS 的公开 URL 不经过 mofu。** 已发布到公开 bucket/CDN 的内容不能靠 mofu Cookie 变成私密，旧缓存也不会自动撤回。敏感业务数据必须留在实际鉴权的后端；若连静态产物也需要保密，另行实施私有源站、可信回源/签名访问与旧缓存清理。此次代码保护的是经过 mofu 的请求，没有声称已改变 CDN ACL 或替任何独立服务完成部署。

## GitHub release identity availability

The source workflow remains authenticated with GitHub's RS256 signature, fixed issuer/audience, repository, main ref and workflow claims. A missing signing key or invalid token remains HTTP 401. If the trusted public-key resolver cannot reach GitHub or load its key set, the endpoint returns HTTP 503 with `Retry-After: 30`; it does not dispatch a build or reveal token, claim or transport details. This is not permission to retry an uncertain build dispatch.

The release host must reach both `token.actions.githubusercontent.com` (signing keys) and `api.github.com` (repository validation and dispatch) over verified HTTPS. Diagnose these dependencies from the release host, not only from a developer machine. On 2026-11-04, the existing proxy returned fake-IP DNS records while all tested relay routes failed; direct health probes succeeded. Two exact-host DIRECT rules were added to the host's persistent proxy mixin and running configuration, ahead of general GitHub proxy rules. Other routes and TLS/signature checks remain unchanged. Keep these rules when regenerating proxy configuration; do not pin GitHub IP addresses or copy public keys into source as a workaround.
