# 使用指南

**简体中文** · [English](usage.md)

这份指南带你完成从第一次发布到日常使用的常见操作。运行环境、备份和 HTTPS 配置请见[部署说明](deployment.zh-CN.md)；[README](../README.md) 是项目概览。

## 核心概念

| 概念 | 说明 |
| --- | --- |
| 项目 | 一个独立发布的站点，用项目名标识。名称只能包含小写字母、数字和中划线，以字母或数字开头，最长 63 个字符，例如 `demo-site`。 |
| 版本 | 每次部署产生一个不可变的版本。上传新版本不会改动旧版本的文件，切换线上版本只改变网关指向。 |
| 线上版本 | 当前由项目主域名为访客提供的版本。普通部署完成后会自动切换到这个新版本。 |
| 预览地址 | 配置根域名后，每个版本都可通过 `<project>-v<version>.<根域名>` 访问，例如 `demo-site-v3.example.com`。 |
| 访问策略 | `public` 公开、`passcode` 口令访问、`offline` 下线。策略按项目设置，不是每个版本单独设置。 |

## 发布与更新

### 登录命令行

先在服务端完成首次引导，取得发布密钥和登录命令。`hachime` CLI 需要 Node.js 20 或更高版本：

```bash
npm install -g hachime
hachime login
```

交互模式会依次询问 API 地址和令牌。也可以在一次命令中传入；管理项目、查看版本等操作还需要管理员密钥：

```bash
hachime login \
  --api https://hachime.example.com/api/v1 \
  --release-token <release-token> \
  --admin-token <admin-token>
```

配置保存在 `~/.hachime/config.json`，只应保留在自己的开发机或可信 CI 环境中。API 地址要带 `/api/v1`。也可以不登录，通过 `HACHIME_API_BASE_URL`、`HACHIME_RELEASE_TOKEN` 和 `HACHIME_ADMIN_TOKEN` 环境变量提供配置。

### 部署构建产物

进入你的前端项目，在构建完成后上传输出目录：

```bash
npm run build
hachime deploy dist --project demo-site
```

- `--project` 显式指定项目名，脚本和 CI 中推荐始终填写。省略时，CLI 会依次参考 `.hachime.json`、`GITHUB_REPOSITORY`、`package.json` 的包名和当前目录名。
- `--dir` 指定其他产物目录，也可以把目录写成位置参数，例如 `hachime deploy out --project demo-site`。不传目录时优先使用 `dist/`，否则使用包含 `index.html` 的当前目录。
- 产物目录必须包含入口 HTML（默认 `index.html`）。只有确实不需要入口检查时才使用 `--no-index-check`。
- 上传只使用发布密钥。`hachime ls`、`versions`、`rollback`、`pass`、`rm` 等管理命令需要管理员密钥。

如果构建产物里的资源地址依赖部署时才能确定的公开 URL，可以让 CLI 先预留版本、再执行构建并上传：

```bash
hachime deploy --build --project demo-site --dir dist
```

此时 CLI 执行项目的 `npm run build`，并向构建进程提供 `BUILD_VERSION`、`RELEASE_PROJECT` 和 `BUILD_PUBLIC_BASE_URL`。普通相对路径构建不需要加 `--build`。

### 切换、回滚与删除

```bash
hachime ls                         # 查看项目、线上版本和访问状态
hachime versions demo-site         # 查看最近的历史版本
hachime rollback demo-site 3       # 切换到 v3，也可以直接写 3
hachime rollback demo-site         # 不带版本号时选择最近可用的非线上版本
hachime rm demo-site               # 交互确认后删除项目及其版本文件
```

回滚只是切回已有版本，不会修改旧版本内容，也不会重新上传。上线前建议先用指定版本的预览地址检查效果。`hachime rm` 不可恢复，非交互环境必须显式加 `--force`。

控制台还提供按规则选择候选版本的条件灰度，以及按路径、域名、查询参数、Cookie、请求头、设备或 IP 网段匹配的规则。开始使用时可以只用版本切换和回滚；准备好小范围试用后，再到项目的灰度页面查看当前规则和候选版本。

## 站点路由

项目默认使用 `history` 路由，适合 History API 的单页应用：非静态资源路径会回退到入口 HTML。使用 hash 路由的项目可选 `hash`，普通多文件站点可选 `static`。入口文件默认是 `index.html`；如果资源放在 `assets/`、`static/` 等常见目录之外，需要把对应目录或前缀加入资源前缀设置，避免被当成前端路由。

这些设置位于项目的运行配置中，可在控制台调整，修改后立即生效，不需要重新上传版本。入口回退会跳过明显的资源请求路径。

## 域名与 HTTPS

在首次引导中设置根域名（例如 `example.com`）后，Hachime 会为项目生成子域名。下例沿用部署文档的约定，把控制台放在 `hachime.example.com`：

```text
demo-site.example.com      → demo-site 的线上版本
demo-site-v3.example.com   → demo-site 的 v3 预览
```

把 `hachime.example.com` 和 `*.example.com` 解析到反向代理，由代理处理 HTTPS 并把原始 `Host` 请求头转发给 Hachime。`RELEASE_ROOT_DOMAIN` 也可以由运维通过环境变量设置。Hachime 不负责申请证书或修改 DNS。

自定义域名在项目的域名设置中添加绑定，然后把域名指向同一个反向代理。每个域名都需要有效的 TLS 证书；代理必须保留请求的 `Host`，否则 Hachime 无法定位项目或版本。代理模板和部署要点见[部署说明](deployment.zh-CN.md#https-与泛域名)。

## 口令门禁

口令门禁是一份所有受保护项目共用的访问口令。先在服务端启用门禁并设置口令，然后切换项目的访问策略：

```bash
hachime pass demo-site on        # 开启口令访问
hachime pass demo-site off       # 恢复公开访问
hachime pass demo-site offline   # 下线，返回 503
```

部署时可以附加 `--pass on|off|offline`，一次完成“发布并设置访问策略”，但这也需要配置管理员密钥。策略是项目级的，新版本上线后沿用原策略。口令由服务端验证，未通过时经过 Hachime 的项目页面和资源会收到 `401`；在浏览器中完成验证后，`auth` 和 `404` 项目不受门禁影响。

门禁适合给演示站或内部预览加一层简单限制，不是用户账号系统，也不提供按用户授权。**它不会改变对象存储桶、CDN 或公开存储地址的权限。** 知道原始文件地址的访问者可以绕过网关，因此真正需要保密的数据应留在有独立鉴权的后端，或额外配置私有源站和签名访问。

### 自定义门禁页

控制台默认使用内置的简洁门禁页。要替换样式，部署一个名为 `auth` 的项目；设置了项目口令后，Hachime 会在未验证请求返回的 `401` 页面中使用 `auth` 项目的 HTML，并把以下信息作为 meta 标签注入文档的 `<head>`：

- `mofu:authGate`：固定为 `true`。
- `mofu:authRedirect`：访客原本请求的完整 URL。

自定义页需要把口令提交到**当前站点同源**的 `POST /api/v1/auth/verify`，请求体为 `{ "password": "...", "redirect": "..." }`，响应成功时 `data.granted` 为 `true`。页面要在目标域名下加载，所以自定义 HTML 应使用内联脚本、内联样式或指向 `auth` 域名绝对地址的资源。核心逻辑可以这样写：

```html
<form id="gate">
  <input id="password" type="password" autocomplete="current-password" required>
  <button type="submit">进入</button>
  <p id="message" role="status"></p>
</form>
<script>
  const form = document.getElementById('gate');
  const message = document.getElementById('message');
  const fromMeta = document.querySelector('meta[name="mofu:authRedirect"]')?.content;
  const target = fromMeta || window.location.href;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const response = await fetch('/api/v1/auth/verify', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: document.getElementById('password').value,
        redirect: target,
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.data?.granted !== true) {
      message.textContent = result?.message || '验证失败，请重试。';
      return;
    }
    window.location.replace(target);
  });
</script>
```

上面的表单只演示交互流程；正式页面应补上自己的视觉设计、键盘可访问性和防误提交状态。

## 共享脚本

在控制台「脚本」页创建脚本后，默认是关闭的。选择要启用它的项目，再按需设置注入位置和该项目的参数值：

- 注入位置有 `head-start`、`head-end`、`body-start` 和 `body-end` 四种，默认在 `head` 末尾。
- 脚本内容中可以用 `{{variable}}` 引用参数，每个项目单独填写参数值；变量名由字母、数字和下划线组成，不能以数字开头。
- 修改共享脚本内容会影响所有使用它的项目；项目的启停、注入位置和参数可以覆盖默认值，保存后立即生效。
- 脚本只注入到经 Hachime 返回的 HTML。脚本库中的第三方代码在访客浏览器里以你的站点权限运行，只应启用可信内容。

仓库中的 [`version-update.html`](../apps/server/scripts/library/version-update.html) 是一个示例：访客页面检测到线上版本改变后提示刷新。它不会自动安装；把内容加入脚本库并在需要的项目上启用即可。

## 访问统计

访问统计默认关闭，只支持 **MySQL 8**。先在 `apps/server` 目录构建，并准备与实例相同的 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME` 环境变量，然后显式执行迁移：

```bash
cd apps/server
npm run build
npm run migrate:analytics          # 创建或增量升级统计表
npm run migrate:analytics:check    # 验证表结构，不修改数据
```

只用 Docker 且源码目录在 `deploy/` 时，可以用一次性容器执行同一迁移（把 `--apply` 换成 `--check` 可验证表结构）：

```bash
docker compose -f docker-compose.mysql.yml run --rm \
  -e DB_HOST=mysql -e DB_PORT=3306 -e DB_USER=hachime \
  -e DB_PASSWORD='<database-password>' -e DB_NAME=hachime \
  hachime node dist/scripts/migrate-analytics.js --apply
```

迁移成功后，在运行 Hachime 的环境里设置 `ANALYTICS_ENABLED=true` 并重启服务。使用 Docker 时，把该变量加入 `deploy/docker-compose.yml` 的 `environment`，再重建并启动容器。开启统计后，服务启动和就绪检查会验证统计表结构。已有数据时先备份；不要只开启开关而跳过迁移。

采集脚本由服务端自动注入到符合条件的已托管 HTML，不需要重新构建站点。工作台按北京时间展示数据；统计使用项目内的匿名浏览器标识，尊重 `DNT` 与 `GPC`，不会为退出者写入标识。机器人、隐私设置、存储不可用和旧 HTML 缓存都会影响数字，因此 PV/UV 适合观察趋势，不适合作为计费或安全审计依据。完整的数据口径、保留期和地区查询配置见[统计实现说明](../apps/server/docs/analytics.md)。

## 在 CI 中发布

最直接的方式是在 CI 的构建步骤之后运行同一套 CLI。把服务端的 API 地址存为仓库变量，把发布密钥存为 Actions secret，不要写入 YAML：

```yaml
name: Deploy with Hachime

on:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm ci
      - run: npm run build
      - name: Publish to Hachime
        run: npx --yes hachime deploy dist --project demo-site
        env:
          HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}
          HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN }}
```

`HACHIME_API_BASE_URL` 应包含 `/api/v1`，例如 `https://hachime.example.com/api/v1`。CI 只需要发布密钥；管理员密钥留给人工管理命令。生产项目建议固定 CLI 版本和 Action 提交，升级前先在预览环境验证。

`hachime init` 也可以在本地项目生成先预留版本、再构建、最后上传的 GitHub Actions 模板，并为 `package.json` 补充 `release` 脚本。生成后检查工作流的服务端地址、secret 和 `uses` 路径，再提交到仓库。更多参数、环境变量和分步发布命令见 [CLI 文档](../packages/cli/README.md)。
