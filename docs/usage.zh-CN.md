# 使用指南

**简体中文** · [English](usage.md)

初次使用请先按 [README](../README.zh-CN.md#快速开始) 启动实例并发布第一个站点。下文沿用项目名 `demo-site`。升级实例或配置 HTTPS 请查[部署说明](deployment.zh-CN.md)。

## 核心概念

| 概念 | 说明 |
| --- | --- |
| 项目 | 一个独立发布的站点。名称只能包含小写字母、数字和中划线，以字母或数字开头，最长 63 个字符，例如 `demo-site`。 |
| 版本 | 记录一次构建。优先用标签、短提交号和时间辨认，使用 `pv-` 随机标识区分重复构建。切换版本不会修改已上传的文件。 |
| 线上版本 | 当前由项目主域名为访客提供的版本。普通部署完成后会自动切换到这个新版本。 |
| 预览地址 | 从版本记录打开[私密预览](previews.zh-CN.md)。`pv-` 加 24 位十六进制数标识固定构建，网址本身不授权。 |
| 访问策略 | 项目可设为公开、口令访问或下线。私密预览和[独立环境](environments.zh-CN.md)还需要单独的访问授权。 |

## 发布与更新

### 在浏览器发布

首次引导完成后，保存两枚密钥。管理员密钥用于当前控制台会话，上传时需要单独输入发布密钥。未接入 GitHub 也能发布。

1. 空工作台选择 **上传构建目录**（0.2.1 中为 **发布站点**），有其他项目时选择 **新建项目 → 上传目录**。已有项目请打开项目并选择 **发布新版本**。
2. 填写项目标识，选择构建目录。请只选可公开的文件，避免上传整个源码仓库。默认入口为 `index.html`，本地磁盘单文件上限为 50 MiB。隐藏文件及 `node_modules` 会被跳过，`.well-known` 除外。根目录的 `meta.json` 留给版本清单。
3. 核对入口提示和发布目标。需要先验收时，勾选[本次仅预览](#本次仅预览)。输入发布密钥并提交。若上传完成后连接中断，选择 **重新确认版本**，沿用原版本。
4. 在版本页核对文件并预览。自动上线模式会直接切换，候选模式需要手动确认。口令控制的是网关访问，原始存储地址的访问边界见[安全说明](../SECURITY.zh-CN.md)。

使用 `http://localhost:2003` 或 `http://127.0.0.1:2003` 初始化且根域名留空时，支持 `*.localhost` 的浏览器可打开 `http://demo-site.localhost:2003`。通过控制台的[私密预览](previews.zh-CN.md)查看某次构建。团队访问请配置域名和 HTTPS。

![项目版本时间线和版本预览入口](images/versions.png)

### 上传前检查入口

选择目录后，浏览器在本地读取不超过 256 KiB 的入口 HTML，对照待上传文件检查脚本、样式表和模块预加载路径。它不会执行页面代码或请求页面引用的资源。入口为空时需更换目录，其他提示由你判断。

| 提示 | 先检查什么 |
| --- | --- |
| 入口引用 `/repo/assets/app.js`，实际文件在 `/assets/app.js` | 核对构建工具的公开路径。站点挂在域名根目录时，Vite 通常用 `base: '/'`。 |
| 入口仍加载 `src/main.tsx` | 先运行项目的构建命令，再选择输出目录。 |
| 嵌套页面可能找不到 `./assets/app.js` | 在预览中直接刷新 `/notes/42`。使用 history 路由时，浏览器可能请求 `/notes/assets/app.js`。 |

检查只覆盖入口里直接声明的常见本地路径，最多显示五项。外部资源、动态导入、CSS 内部引用和实际运行结果仍需预览验证。CLI 不执行这项浏览器检查。

### 本次仅预览

从 v0.2.6 起，第一次上传也可以先验收。控制台、网关和 CLI 请使用[同一版本](https://github.com/yuxino/Hachime/releases)。旧网关不支持此选项时，新 CLI 会在上传前停止。

1. 上传目录时勾选 **本次仅预览**，点击 **创建预览**。也可执行 `hachime deploy dist --project demo-site --preview`。已开启候选发布的项目直接选择 **上传候选版本**。
2. 在结果页点 **预览此版本**。需要同事验收时，管理员可点旁边的分享按钮，生成或撤销 [24 小时分享链接](previews.zh-CN.md)。CLI 只输出版本标识和地址，地址本身不授予访问权限。
3. 确认后点 **查看版本**，核对当前线上版本、目标版本和灰度设置，再选 **全量发布**。上线沿用已上传的文件。确认期间若有人切换版本或调整灰度，控制台会要求重新核对。

预览不会改动线上版本、灰度或下次上传的默认设置。新项目在首次上线前没有线上内容。构建会留在历史记录里并占用存储，链接到期后文件仍在。口令、组织登录和下线策略继续生效。公开的对象存储或 CDN 地址仍可能直接暴露文件。

### 先预览再上线

普通上传按**预留版本时**的项目设置执行。需要每次都先验收时，再调整项目策略。

| 策略 | 上传成功后 | 适用场景 |
| --- | --- | --- |
| 自动上线 `immediate` | 线上地址直接切换到新版本 | 个人站点、文档更新 |
| 候选发布 `stage` | 新版本可单独预览，线上版本保持不变 | 需要验收或按规则分流的项目 |

要切换到候选发布，在项目的灰度设置中选择 **开启候选发布** 并确认。**这一调整无法撤销。** 后续上传完成时，先打开候选版本的预览地址，检查入口、刷新后的深层路由和静态资源。要全量上线，直接切换版本。要先让部分访客使用，可选择候选版本并按路径、域名、查询参数、Cookie、请求头、设备、IP 网段或流量比例配置灰度规则。开启候选发布本身不会分流。

### 用预览链接验证规则

1. 先让一个版本正常上线。在项目的**条件灰度**中开启候选发布，上传内容明显不同的新版本。通过固定预览地址检查入口、深层路由和静态资源。
2. 选择候选版本，添加**预览链接 ?preview=yes**，让命中请求使用候选版。保存设置后，仍需单独开始灰度。
3. 通过 HTTPS 访问站点，允许 Cookie。确认两个版本均无活动的 Service Worker，清理历史共享缓存，确保代理和 CDN 遵循 `private, no-store`。使用至少 32 字符的管理员密钥，网关用它签发灰度 Cookie，签发失败将回退到稳定版。
4. 确认缓存检查并开始灰度。替换下面的域名，用两个独立的浏览器会话分别打开这两个项目地址。只保留这条规则时，第一个应显示候选版，第二个应显示稳定版。

```text
https://demo-site.example.com/?preview=yes
https://demo-site.example.com/
```

**规则用于分流，不能代替访问控制。** 拿到链接的任何人都可以触发查询参数规则。固定版本预览绕过分流，无法用来验证命中率。

### 按百分比逐步放量

在独立测试项目里准备好线上版和候选版，先核对上面的 HTTPS、Cookie 与缓存条件。只需要按比例发布时，可以跳过预览链接规则。

1. 在 **按比例灰度** 中选择候选版本，点 **10%**，再点 **按比例开始灰度**。
2. 核对线上版、候选版和比例变化，完成缓存检查后点 **确认应用比例**。只移动滑块不会改变线上流量。
3. 要扩大范围，选择新比例并点 **更新灰度比例**。要恢复全部流量到线上版，点 **停止灰度 · 0%** 并确认。

如果已有查询参数等高级规则，先暂停灰度，再从 **编辑高级规则** 核对条件。高级设置里的 **随机开放 10%** 是比例预设。运行中保存的修改会立即生效。比例必须是 1 至 100 的整数。

- 启用的规则组从上往下匹配。第一个命中的组决定使用稳定版还是候选版，未命中则使用稳定版。组内选**全部满足**表示条件取交集，选**任一满足**表示取并集。
- 若只希望部分手机用户试用，请在同一组中添加手机设备和 10% 比例两个条件，选**全部满足**，目标为候选版。添加两个独立候选组会让更多人命中。
- 网关为浏览器随机分配 0 至 99 的编号。10% 命中 0 至 9。将同一条规则调至 20% 后，0 至 19 命中。只要版本组合、其他条件和有效 Cookie 保持不变，原来的 10% 仍然命中。多个比例条件使用同一个编号，比例不能直接相加。
- 编号保存在当前主机的签名 Cookie `__Host-mofu_rollout` 中，带有 `Secure`、`HttpOnly`、`SameSite=Lax` 和 `Path=/`。每次签发的有效期为 12 小时，浏览器也可能更早结束会话。清除 Cookie、更换主机或切换稳定版与候选版的组合都可能重新分组。每次页面导航都会重新判断规则，资源请求依赖有效 Cookie 选择配套版本。

10% 表示分组阈值。实际 PV 比例还受样本量、重复访问、其他条件和浏览器设置影响。调到 100% 仍遵守前面的规则，也不会把候选版设为正式线上版本。

### 核验分组

在项目主域名上用浏览器正常打开 HTML，检查响应的 `X-Release-Version`，以及页面里的 `meta[name="mofu:rolloutVariant"]`。它应为 `stable` 或 `candidate`，固定预览为 `preview`。同时检查脚本、样式和图片是否属于预期版本。连续刷新同一个浏览器不会产生一批独立样本。

只有被识别为顶层文档导航的 `GET` 请求才会按规则重新选版。`HEAD`、机器人、`/robots.txt` 和站点地图请求不参加分流。普通 `curl -I` 不能模拟浏览器导航。

管理员可向 `POST /api/v1/releases/projects/demo-site/rollout-policy/evaluate` 发送下方 JSON，用 `Authorization: Bearer <管理员密钥>` 鉴权。接口使用已保存且已启用的规则评估，不会改变实际浏览器分组。请在安全的 API 客户端里设置凭据，不要把密钥写入公开脚本。

```json
{ "bucket": 9, "device": "mobile", "path": "/" }
```

以上面的手机 10% 规则为唯一规则时，`data.action` 应为 `candidate`。把 `bucket` 改为 `10`，或把设备改为 `desktop`，应为 `stable`。同时核对 `data.version` 和 `data.matchedRuleId`。省略编号时比例条件不命中。

### 比较结果并决定是否上线

开启[访问统计](usage.zh-CN.md#访问统计)需要 MySQL 8。灰度质量对比按 UTC 日期统计，按访问当时的稳定组和候选组及指定版本分别计算。固定预览和独立环境的新访问不计入内置统计，生产灰度仍按项目设置采集。JS 异常率表示每 100 PV 发生的异常次数。样本过少、采集被拦截或没有数据时，先检查关键路径，避免只凭占比做决定。

- **暂停灰度** 让新访问回到稳定版，保留候选和规则。
- **结束灰度** 保持线上版本不变，候选回到版本记录。更换候选前先结束当前灰度。
- **全量上线** 将候选版切为线上版本并结束灰度。发现回归时可[回滚版本](usage.zh-CN.md#切换回滚与删除)。

### 登录命令行

CLI 单独运行需要 Node.js 20 或更高版本。要使用与当前工程匹配的行为，先在仓库根目录完成 `npm ci` 和 `npm run build`，再执行以下命令。

```bash
node packages/cli/dist/cli.js login --api http://localhost:2003/api/v1
```

输入发布密钥，管理项目时再填管理员密钥。当前源码版隐藏密钥输入。配置保存在 `~/.hachime/config.json`，只有切换到对应的实例地址才会复用已保存的密钥。切换实例时重新登录。不要把配置文件、真实密钥或带密钥的命令放入仓库。

也可以执行 `npm install -g hachime` 安装 npm 已发布版，再运行 `hachime login`。npm 版本和源码的功能可能不同。以下示例用 `hachime` 表示 CLI。使用源码时，把它替换为 `node /绝对路径/Hachime/packages/cli/dist/cli.js`，这样可以留在待发布站点的目录中执行。

### 部署构建产物

进入你的前端项目，在构建完成后上传输出目录。

```bash
npm run build &&
hachime deploy dist --project demo-site
```

- `--project` 显式指定项目名，脚本和 CI 中推荐始终填写。省略时，CLI 会依次参考 `.hachime.json`、GitLab 的 `CI_PROJECT_PATH` 或 GitHub 的 `GITHUB_REPOSITORY`、`package.json` 的包名和当前目录名。
- `--dir` 指定其他产物目录，也可以把目录写成位置参数，例如 `hachime deploy out --project demo-site`。省略目录时优先使用 `dist/`。如果项目配置了构建脚本而 `dist/` 不存在，CLI 会停止。无构建脚本的纯静态站点可使用含 `index.html` 的当前目录。
- 产物目录必须包含入口 HTML（默认 `index.html`）。只有确实不需要入口检查时才使用 `--no-index-check`。
- 上传只使用发布密钥。`hachime ls`、`versions`、`rollback`、`pass`、`rm` 等管理命令需要管理员密钥。

如果构建产物里的资源地址依赖部署时才能确定的公开 URL，可以让 CLI 先预留版本、再执行构建并上传。

```bash
hachime deploy --build --project demo-site --dir dist
```

此时 CLI 执行项目的 `npm run build`，并向构建进程提供 `BUILD_VERSION`、`RELEASE_PROJECT` 和 `BUILD_PUBLIC_BASE_URL`。`--build` 默认选用 `dist/`，如果实际构建输出到 `out/`，请传入 `--dir out`。构建子进程仅继承运行必需的环境、常见公开配置（如 `VITE_*` 和 `NEXT_PUBLIC_*`）以及上述三项。名称包含密钥标记的变量会被过滤。需要其他配置时，先独立构建，再运行 `hachime deploy dist --project demo-site`。同一用户启动的脚本仍能读取本机文件，只构建可信代码。

### 切换、回滚与删除

先用[私密预览](previews.zh-CN.md)核对目标构建。`versions` 展示最近 20 次构建，`*` 标记线上版本。标签和短提交号便于识别，切换时请复制 `pv-` 标识。

```bash
hachime ls
hachime versions demo-site
```

`hachime rollback demo-site` 切回最近一次上线过的其他版本，跳过只上传的候选。操作后请核对线上标记。连续执行两次可能回到原版。

若要指定目标，用实际标识替换 `hachime rollback demo-site pv-38c0187a4d` 中的示例。明确指定时可上线从未启用过的候选。CLI 检查完整历史，前缀重复时停止操作。此时请用预览主机名中完整的 `pv-` 加 24 位标识。旧服务端仍可用 `hachime rollback demo-site v3`。操作时线上状态有变，请先刷新记录。全量切换会结束当前灰度。

**删除无法撤销。** `hachime rm demo-site` 将删除项目及其关联产物。交互终端需要输入项目名确认，非交互终端需要显式传入 `--force`。如果只想暂停访问，用 `hachime pass demo-site offline`。

删除先停止站点服务，再清理文件。清理中断时，项目会标记为 **待清理**。检查存储权限后，在控制台选择 **继续清理**，或对相同项目重新执行删除。已经移除的文件只能从备份恢复。只有明确选中已配置的 GitHub 仓库才会尝试删除仓库。仓库操作独立执行，如果结果不确定，请在 GitHub 核对。

### 发布中断时

| 现象 | 下一步 |
| --- | --- |
| 已登录控制台，上传却提示密钥无效 | 上传要用发布密钥，解锁控制台用的是管理员密钥。两者不能互换。 |
| 预留请求没有响应 | 保留原窗口、项目名和已选目录再试，浏览器会复用这次预留请求的标识。 |
| 已经上传，最后一步超时 | 在原窗口选择 **重新确认版本** 或查看对应版本的发布状态。如果已经关闭，先查看版本时间线。 |
| 源码 CLI 提示发布结果暂时无法确认 | 保留当前目录中的 `.release-build.json`，回到该目录对同一实例和项目重跑原 `deploy` 命令。已进入确认阶段时只会重新确认原版本。 |
| CLI 可以上传，浏览器上传失败 | 查看失败的 `PUT` 请求，检查[对象存储 CORS](deployment.zh-CN.md#对象存储) 或反向代理的上传大小限制。 |
| 发布、灰度或回滚提示文件不完整 | 线上指针保持原样。核对入口设置、文件数量和清单。新客户端要求 `meta.json`，旧版缺少清单时只能核对已有信息。请重新上传完整构建，勿就地修改线上文件。 |
| 云存储复制中断 | 确认临时目录与正式目录的权限和有条件复制支持，再重试原版本的确认步骤。 |
| 上传成功，线上仍是旧版 | 查看发布策略、候选状态和灰度规则。比较项目地址和版本预览地址，再检查代理缓存。 |

## 站点路由

项目默认使用 `history` 路由，适合 History API 的单页应用。非静态资源路径会回退到入口 HTML。使用 hash 路由的项目可选 `hash`，普通多文件站点可选 `static`。入口文件默认是 `index.html`。如果资源放在 `assets/`、`static/` 等常见目录之外，需要把对应目录或前缀加入资源前缀设置，避免被当成前端路由。

这些设置位于项目的运行配置中，可在控制台调整，修改后立即生效，不需要重新上传版本。入口回退会跳过明显的资源请求路径。

### WebM 音视频

视频使用 `.webm`（`video/webm`），纯音频使用 `.weba`（`audio/webm`）。CLI 和本地磁盘按扩展名判断，不扫描音轨。浏览器上传和对象存储已明确指定的类型会保留，例如 `audio/webm`。

预览和公开站点沿用各自的访问规则。网关支持单段字节请求（`206`），超出文件范围返回 `416`。对象存储需支持 Range 并按原始字节返回文件。若忽略 Range 或对文件做了压缩，浏览器会收到完整文件。

## 域名与 HTTPS

网关使用默认端口且根域名留空时，在网关所在机器验证一个已上线的项目。

```bash
curl -i -H 'Host: demo-site.localhost:2003' http://127.0.0.1:2003/
```

若命令正常而浏览器打不开，检查浏览器和代理是否将 `*.localhost` 解析到本机。浏览器里的 `localhost` 指浏览器所在的机器。版本预览请从控制台打开，直接请求未授权的预览域名会得到 `404`。

在首次引导中设置根域名（例如 `example.com`）后，Hachime 会为项目生成子域名。下例沿用部署文档的约定，把控制台放在 `hachime.example.com`。

```text
demo-site.example.com      → demo-site 的线上版本
pv-38c0187a4ddbaf23e8fb0ec1.example.com   → 需要授权的固定版本预览
```

把 `hachime.example.com` 和 `*.example.com` 解析到反向代理，由代理处理 HTTPS 并把原始 `Host` 请求头转发给 Hachime。`RELEASE_ROOT_DOMAIN` 也可以由运维通过环境变量设置。Hachime 不负责申请证书或修改 DNS。

自定义域名在项目的域名设置中添加绑定，然后把域名指向同一个反向代理。每个域名都需要有效的 TLS 证书。代理必须保留请求的 `Host`，否则 Hachime 无法定位项目或版本。代理模板和部署要点见[部署说明](deployment.zh-CN.md#https-与泛域名)。

## 口令门禁

口令门禁是一份所有受保护项目共用的访问口令。先在服务端启用门禁并设置口令，然后切换项目的访问策略。

```bash
hachime pass demo-site on        # 开启口令访问
hachime pass demo-site off       # 解除项目口令限制
hachime pass demo-site offline   # 下线，返回 503
```

`deploy --pass` 需要两枚密钥。`on` 和 `offline` 在文件上传后、版本确认前生效，只有本次版本已上线、网关支持版本校验且确认该版本仍在线，`off` 才会解除保护。若仅上传了候选版本，先在控制台核对策略。访问策略会影响当前线上版本和所有预览版本，即使本次只上传候选版本。私密预览需要先获得授权。未验证的受保护页面和资源通过网关访问时会返回 `401`。`auth` 和 `404` 项目始终排除在门禁之外。

门禁适合给演示站或内部预览加一层简单限制，不是用户账号系统，也不提供按用户授权。**它不会改变对象存储桶、CDN 或公开存储地址的权限。** 知道原始文件地址的访问者可以绕过网关，因此真正需要保密的数据应留在有独立鉴权的后端，或额外配置私有源站和签名访问。

### 自定义门禁页

只需更换主题、图标和中英文文案时，直接使用[门禁外观和单点登录](access.zh-CN.md)里的设置。已有站点可以保留名为 `auth` 的项目作为口令页回退。未配置项目外观覆盖时，网关可在 `401` 响应中提供 `auth` 项目的 HTML，并在 `<head>` 中注入两个 meta 标签。

- `mofu:authGate` 固定为 `true`。
- `mofu:authRedirect` 包含访客原本请求的完整 URL。

自定义页需要把口令提交到**当前站点同源**的 `POST /api/v1/auth/verify`，请求体为 `{ "password": "...", "redirect": "..." }`，响应成功时 `data.granted` 为 `true`。页面要在目标域名下加载，所以自定义 HTML 应使用内联脚本、内联样式或指向 `auth` 域名绝对地址的资源。以下表单演示一次验证请求。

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

上面的表单只演示交互流程。正式页面应补上自己的视觉设计、键盘可访问性和防误提交状态。

## 共享脚本

在控制台「脚本」页创建脚本后，默认关闭。在 v0.2.10 的[生效范围](scripts.zh-CN.md#设置生效范围)里，可以逐项查看项目和独立环境是跟随共享默认值，还是单独设置了开关。点某一行的**参数**，只读取该目标下这个脚本的参数值。

- 注入位置有 `head-start`、`head-end`、`body-start` 和 `body-end` 四种，默认在 `head` 末尾。
- 脚本内容中可以用 `{{variable}}` 引用参数，每个项目单独填写参数值。变量名由字母、数字和下划线组成，不能以数字开头。
- 修改共享脚本内容会影响所有使用它的项目。项目的启停、注入位置和参数可以覆盖默认值，保存后立即生效。
- 脚本只注入到经 Hachime 返回的 HTML。脚本库中的第三方代码在访客浏览器里以你的站点权限运行，只应启用可信内容。

请参阅[页面脚本实战](scripts.zh-CN.md)，在测试项目上添加一个标记、配置更新提醒或编写自己的帮助模块。

## 访问统计

访问统计默认关闭，只支持 **MySQL 8**。先在 `apps/server` 目录构建，并准备与实例相同的 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME` 环境变量，然后显式执行迁移。

```bash
cd apps/server
npm run build
npm run migrate:analytics          # 创建或增量升级统计表
npm run migrate:analytics:check    # 验证表结构，不修改数据
```

使用配套 MySQL Compose 时，在 `deploy/` 目录用一次性容器执行迁移。请先通过安全的环境配置导出 `DB_PASSWORD`，使用与 `MOFU_MYSQL_PASSWORD` 相同的应用密码。把 `--apply` 换成 `--check` 可验证表结构。

```bash
docker compose -f docker-compose.mysql.yml run --rm \
  -e DB_HOST=mysql -e DB_PORT=3306 -e DB_USER=hachime \
  -e DB_PASSWORD -e DB_NAME=hachime \
  hachime node dist/scripts/migrate-analytics.js --apply
```

迁移成功后，在运行 Hachime 的环境里设置 `ANALYTICS_ENABLED=true` 并重启服务。使用配套 MySQL 服务时，把变量加到 `deploy/docker-compose.mysql.yml` 的 `services.hachime.environment`，再在 `deploy/` 下执行 `docker compose -f docker-compose.mysql.yml up -d hachime`。开启统计后，服务启动和就绪检查会验证统计表结构。已有数据时先备份。不要只开启开关而跳过迁移。

Hachime 会自动把采集脚本加到符合条件的托管 HTML 中，无需重新构建站点。采集使用项目内的匿名浏览器标识，尊重 `DNT` 与 `GPC`，不会为退出者写入标识。浏览量和访客数会受机器人、隐私设置、存储限制及旧页面缓存影响，适合观察趋势。

假设邮件里放了下载页链接 `/downloads?utm_source=newsletter`。有点击后，在「来源与流量」选「下载链接点击」，到「按渠道标记看操作」找 `newsletter` 这一行。一次访问可以点多次，点击也无法证明安装完成。链接转发后仍带标记，实际引流网站可能未知。来源和标记两张表可能包含同一条点击，不能相加。

在「网络组织」点「查看地区分布」，可查看未识别组织的访问中哪些仍有地区记录。地区按网络出口估算，无法据此推断运营商。

概览和操作明细按北京时间统计。操作明细中的应用环境统计排除已识别的机器人，PV 和操作总数仍包含自动化流量。渠道、质量和版本对比按 UTC 自然日汇总，历史日报保留当时的分类。详见[统计口径和保留期](../apps/server/docs/analytics.md)。

## 在 CI 中发布

### GitLab CI

[示例流水线](../packages/cli/examples/gitlab-ci.yml)会在受保护的默认分支构建站点，将 `dist/` 交给发布作业。按[配置步骤](../packages/cli/README.md#gitlab-ci)锁定源码版 CLI，提交锁文件并配置受保护的变量。已有 `.gitlab-ci.yml` 时合并这两个作业，保留原本的流水线。

从版本历史可以打开对应的 GitLab 流水线。重试同一流水线的同名作业时，已经完成的版本会跳过上传。需要换一份构建产物时请新建流水线。

### GitHub Actions 与其他 CI

在与网关匹配的 Hachime 源码根目录运行 `npm ci`。回到站点仓库，替换下方路径，将同一份 CLI 锁定为开发依赖。`vendor/` 中只保留一个 Hachime 安装包。

```sh
mkdir -p vendor &&
npm pack /path/to/Hachime/packages/cli --pack-destination "$PWD/vendor" &&
npm install --ignore-scripts --save-dev --save-exact ./vendor/hachime-*.tgz
```

提交安装包、依赖声明和锁文件。保护 `main` 分支，审核脚本和依赖。将网关的 HTTPS API 地址保存为仓库变量 `HACHIME_API_BASE_URL`，发布密钥保存为 Actions Secret `HACHIME_RELEASE_TOKEN`。替换项目名 `demo-site`，仅在最后的发布步骤提供密钥。

```yaml
name: Deploy with Hachime

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: hachime-release-${{ github.repository }}
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
        with:
          node-version: '24'
      - run: npm ci --include=dev
      - run: npm run build
      - name: Publish to Hachime
        run: |
          case "$HACHIME_API_BASE_URL" in
            https://*/api/v1) ;;
            *) echo "Set the production HTTPS API URL ending in /api/v1."; exit 1 ;;
          esac
          test -n "$HACHIME_RELEASE_TOKEN" || { echo "Missing release token."; exit 1; }
          test -f dist/index.html
          ./node_modules/.bin/hachime deploy dist --project demo-site --api "$HACHIME_API_BASE_URL"
        env:
          HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}
          HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN }}
```

`HACHIME_API_BASE_URL` 应包含 `/api/v1`，例如 `https://hachime.example.com/api/v1`。CI 只需要发布密钥。管理员密钥留给人工管理命令。生产项目建议固定 CLI 版本和 Action 提交，升级前先在预览环境验证。

若发布步骤超时，先在控制台核对项目、提交和线上版本，再决定是否重试。重新运行 GitHub 作业可能创建新构建。候选策略下上传成功后仍须人工激活。

**构建前需要版本或资源地址时**，先按上文安装配套 CLI，然后用下面的命令生成工作流。只选一种工作流，避免同一提交触发两次发布。

```sh
npx --no-install hachime init --project demo-site --dir dist
```

检查 `.github/workflows/hachime-release.yml` 和 `package.json` 的 `release` 脚本。显式的项目名同时用于预留、上传、失败处理和新生成的本地脚本。省略时，工作流使用 GitHub 仓库名，本地命令可能从项目配置推断出不同名称。保留已有脚本时，请自行核对目标。

模板只在非派生仓库的 `main` 上运行。Runner 预留时需已有 Node.js 20 或更高版本，项目构建默认使用 Node.js 22，可用仓库变量 `HACHIME_BUILD_NODE_VERSION` 调整到 20 或更高版本。项目需要 `package-lock.json` 和 `npm run build`，构建时可读取 `BUILD_VERSION`、`RELEASE_PROJECT` 和 `BUILD_PUBLIC_BASE_URL`。检查产物包含 `index.html`，CLI 跳过符号链接和除 `.well-known` 以外的隐藏路径。

只有预留、发布和失败处理步骤接收发布密钥。所有步骤共享同一台 Runner，务必保护 `main`，审查工作流、Action 的完整提交号、构建脚本和依赖。切勿提交或修改 `.release-build.json`。若预留文件被替换，工作流停止上传和失败回写。作业中断、超时或取消后，请先在控制台核对原提交和版本。更多命令见 [CLI 文档](../packages/cli/README.md)。
