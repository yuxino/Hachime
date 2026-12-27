# Hachime CLI

[官网](https://hachime.yuxino.cn) · [项目源码](https://github.com/yuxino/Hachime) · [使用指南](https://github.com/yuxino/Hachime/blob/main/docs/usage.zh-CN.md) · [English guide](https://github.com/yuxino/Hachime/blob/main/docs/usage.md)

用 `hachime` 把静态文件部署到自己的 Hachime 实例。默认由网关签发临时上传地址，发布机无需配置对象存储密钥。网关和浏览器控制台需要[单独部署](https://github.com/yuxino/Hachime/blob/main/docs/deployment.zh-CN.md)。

## 选择版本

- **正式发布包**需要 Node.js 20 或更高版本。请在 [GitHub Releases](https://github.com/yuxino/Hachime/releases) 中选择与网关配套的 CLI。npm 上的版本可能落后于网关。
- **与当前工程配套的 CLI** 随根目录的 `npm ci` 和 `npm run build` 生成。使用 Node.js 22.12 或更高版本构建。直接运行 `node packages/cli/dist/cli.js --help` 即可，后续示例中的 `hachime` 可替换为 `node /绝对路径/Hachime/packages/cli/dist/cli.js`。

下文描述当前源码。自动回滚和发布中断恢复需要匹配的实现，npm 版和网关可以独立升级。

## 验证发布包

从 [GitHub Releases](https://github.com/yuxino/Hachime/releases) 下载与网关版本相同的 CLI 安装包和 `SHA256SUMS`。下面以 0.2.10 为例，验签或校验失败请停止安装并检查文件和版本。尚无配套附件时，可从同一份源码构建。

```bash
gh attestation verify SHA256SUMS --repo yuxino/Hachime --source-ref refs/tags/v0.2.10 --signer-workflow yuxino/Hachime/.github/workflows/docker.yml &&
gh attestation verify hachime-0.2.10.tgz --repo yuxino/Hachime --source-ref refs/tags/v0.2.10 --signer-workflow yuxino/Hachime/.github/workflows/docker.yml &&
awk '$2 == "hachime-0.2.10.tgz"' SHA256SUMS | shasum -a 256 -c - &&
npm install --ignore-scripts --save-dev --save-exact ./hachime-0.2.10.tgz
```

使用 `npx --no-install hachime --help` 查看本地命令。团队需要重复安装时，将安装包和锁文件一同纳入版本管理。源码包可用相同的验签命令核对，只需把文件名换为 `Hachime-v0.2.10.zip`。

## 登录与首次发布

先启动网关并完成初始化。打开本地交互终端，运行 `hachime login`，按提示填写 API 地址及密钥。当前源码也可以直接指定地址，输入密钥时终端不回显。

```bash
hachime login --api http://localhost:2003/api/v1
```

上传产物需要**发布密钥**。查看历史、回滚或设置访问策略需要**管理员密钥**。登录会把配置写入 `~/.hachime/config.json`，支持 POSIX 权限的系统会将文件设为 `0600`。密钥以明文保存在本机，避免同步或提交该文件。切换实例地址后需重新提供对应密钥。

进入站点项目目录，构建并上传。首次发布默认公开。

```bash
npm run build &&
hachime deploy dist --project demo-site &&
hachime versions demo-site
```

`versions` 用 `*` 标记当前线上版本，时间使用 UTC。`uploaded` 既可能是待验收的候选，也可能是切换下来的旧版本。请看「未上线」或「曾上线」标记，并在控制台打开对应的私密预览。

### 只预览这一次

想先看效果，又不想改变项目的默认发布方式，可以给这次上传加上 `--preview`。先用 `hachime --help` 确认当前 CLI 支持该参数，建议从与网关相同的源码构建。网关不支持时，命令会在上传前停止。

```sh
hachime deploy dist --project demo-site --preview
```

只需发布密钥。已有站点继续提供原版本，新项目暂时没有线上版本。请管理员在控制台按输出的 `pv-` 标识打开私密预览，需要时生成 24 小时分享链接。验收后可在版本详情直接上线同一份文件。下次普通上传仍按项目设置执行。

`--preview` 仅用于 `deploy`，不能与 `--pass` 或 `--passcode` 同用。使用 `--preview --build` 时，构建进程收到的 `BUILD_PUBLIC_BASE_URL` 为 `/`。这样资源会跟随当前域名，预览和上线可共用同一份文件。普通 `--build` 仍使用网关返回的产物地址。

预览仍受项目访问限制，公开的存储桶或 CDN 可能直接暴露文件。不要上传密钥或私密数据。

### 识别一次发布

例如 `spring-27 · pv-38c0187a4d`。左边优先显示标签或短提交号，右边是随机版本标识的前 10 位。CLI 会识别 GitLab、GitHub 的标签和当前 Git 提交的精确标签，也可以自己指定展示名称。

```sh
HACHIME_GIT_TAG=spring-27 hachime deploy dist --project demo-site
hachime versions demo-site
```

`pv-` 网址需要控制台授权。直接打开可能返回 404。需要协作验收时，在控制台明确生成分享链接。CLI 和 CI 不会签发访问凭据。

如果团队需要长期的测试地址，请先在生产项目设置的「高级设置 · 独立环境」中创建 `stg`。确认新项目 `demo-site-stg` 已标记为私有环境后，再运行 `hachime deploy dist --project demo-site-stg`。直接向未使用的名字发布会创建普通项目。详见[环境指南](https://github.com/yuxino/Hachime/blob/main/docs/environments.zh-CN.md)。

## 部署选项

| 用法 | 行为 |
| --- | --- |
| `hachime deploy dist --project demo-site` | 上传已有构建目录。默认需要 `index.html`，根目录的 `meta.json` 留给发布清单。 |
| `hachime deploy --build --dir out -p demo-site` | 先预留版本，再执行 `npm run build` 并上传 `out/`。构建进程可读取 `BUILD_VERSION`、`RELEASE_PROJECT`、`BUILD_PUBLIC_BASE_URL`。 |
| `--project` 或 `-p` | 指定小写项目名。`deploy` 省略时依次参考 `.hachime.json` 的 `project`、GitLab 或 GitHub 仓库名、`package.json` 的名称和当前目录名。自动化中请明确传入。 |
| `--dir` 或 `-d` | 指定产物目录，路径相对当前工作目录解析。也可以直接用位置参数。 |
| `--no-index-check` | 跳过 `index.html` 检查，适用于已经配置其他入口的项目。 |
| `--pass on`、`--pass off`、`--pass offline` | 仅用于 `deploy`，需要两枚密钥。`on` 和 `offline` 在上传后、确认前应用，只有本次版本上线后，网关支持版本校验且确认该版本仍在线，`off` 才解除保护。策略覆盖整个项目，包括旧版本。 |

直接 `deploy` 时未指定目录会优先选 `dist/`，含构建脚本的项目缺少 `dist/` 时会停止。无构建脚本时可自动选用含 `index.html` 的当前目录。若确定当前目录仅含公开文件，可以显式指定 `hachime deploy .`。`deploy --build` 默认使用 `dist/`，其他输出位置请显式指定。CLI 跳过符号链接、`node_modules` 和除 `.well-known` 以外的隐藏路径。发布前仍应核对文件列表，避免上传整个源码目录。

`--build` 只向构建子进程传递运行必需的环境、常见公开配置（如 `CI`、`NODE_ENV`、`VITE_*` 和 `NEXT_PUBLIC_*`）及上面三项发布参数。含 `TOKEN`、`SECRET` 等敏感字样的配置名会被过滤。需要其他自定义配置时，先独立构建，再用 `hachime deploy dist --project demo-site` 上传。环境过滤无法阻止同一用户运行的脚本读取本机文件，只构建受信任的项目。

### 连接中断

如果提示**发布结果暂时无法确认**，请保留运行命令目录下的 `.release-build.json`。在同一目录、同一实例和项目上重新执行原 `deploy` 命令。若已进入确认阶段，CLI 只核对和确认原版本，不再构建或上传。重试时保持 `--preview` 和 `--pass` 选项与原命令一致，在 CI 中重试同一作业也一样。不要同时在同一目录启动另一个发布。

若旧版恢复文件没有记录 `--pass`，先核对项目访问策略，必要时用 `hachime pass` 设置口令或下线，再省略 `--pass` 确认原版本。若要解除保护，请先核实目标版本已上线，再单独运行 `hachime pass <project> off`。

如果提示配置无法读取，请先检查命令中指定的项目、`.hachime.json` 和登录配置。回滚或访问策略等管理操作遇到超时，请先执行 `hachime versions demo-site` 或 `hachime ls` 核实结果，再决定是否重试。

## 回滚与访问控制

| 命令 | 结果 |
| --- | --- |
| `hachime ls` | 列出项目、线上版本、发布来源和访问策略。 |
| `hachime rollback demo-site` | 由配套服务端在切换时核对当前版本，选择最近一次上线过的其他版本。自动跳过仅上传的候选。 |
| `hachime rollback demo-site pv-38c0187a4d` | 将示例替换成目标版本的唯一标识。显式指定时允许激活从未上线的候选。目标已经在线时保留灰度设置。 |
| `hachime pass demo-site on` | 启用口令访问。需先为网关配置共享口令。 |
| `hachime pass demo-site off` | 恢复公开访问。 |
| `hachime pass demo-site offline` | 暂停访问，网关返回 HTTP 503，保留已有版本。 |
| `hachime rm demo-site` | 删除项目及其关联产物，无法撤销。交互模式输入项目名确认，非交互需要显式传入 `--force`。 |

`versions` 列出最近 20 次构建。按标识切换时会检查全部历史，前缀重复就停止。此时请使用预览域名第一段的完整 `pv-` 标识，即 `pv-` 加 24 位十六进制数。标签和提交摘要仅供辨认。旧服务端缺少随机标识时，仍可用 `hachime rollback demo-site v3` 或 `hachime rollback demo-site 3`。自动回滚会改变当前线上版本，连续执行两次可能回到原版。

## 配置与 CI

普通命令依次使用命令行参数、环境变量和本地配置。只有 `login` 会写入登录配置。独立 CI 作业直接通过环境变量传值，无需登录。

| 环境变量 | 作用 |
| --- | --- |
| `HACHIME_API_BASE_URL` 或 `HACHIME_API_URL` | API 地址，例如 `https://hachime.example.com/api/v1`。同时设置时优先使用 `HACHIME_API_URL`。 |
| `HACHIME_RELEASE_TOKEN` | 发布密钥，提供给部署步骤。 |
| `HACHIME_GIT_TAG` | 可选标签。1 到 48 个字符，首位为字母或数字，后续可包含 `._+/-`。 |
| `HACHIME_ADMIN_TOKEN` | 管理密钥，仅在需要管理权限时提供。 |
| `HACHIME_CONFIG_PATH` | 指定本地登录配置文件。 |
| `HACHIME_API_TIMEOUT_MS` | API 请求超时，默认 20,000 毫秒。 |
| `HACHIME_API_RETRIES` | 允许重试的请求的总尝试次数，默认 3 次。 |

命令行兼容旧的 `MOFU_*` 变量，同名设置优先读取 `HACHIME_*`。服务端优先使用 `MOFU_*`。建议同一项只设置一种名称。

### GitLab CI

在站点仓库中使用 [GitLab CI 模板](./examples/gitlab-ci.yml)。模板适用于有 `package-lock.json`、构建命令为 `npm run build`、产物在 `dist/` 的站点。Runner 需要能通过 HTTPS 访问网关。GitLab.com 和自托管实例都可以使用，发布无需 GitLab 访问令牌。

1. 在 Hachime 源码根目录运行 `npm ci`。进入**站点仓库**，用下列命令打包并锁定同一份 CLI。替换第一行的路径，确保 `vendor/` 里只有一个版本的 Hachime 包。

   ```bash
   HACHIME_SRC=/绝对路径/Hachime &&
   mkdir -p vendor &&
   npm pack "$HACHIME_SRC/packages/cli" --pack-destination "$PWD/vendor" &&
   npm install --ignore-scripts --save-dev --save-exact ./vendor/hachime-*.tgz &&
   cp -n node_modules/hachime/examples/gitlab-ci.yml .gitlab-ci.yml
   ```

2. 已有流水线时手动合并两个作业，`cp -n` 会保留原文件。将模板中的 `demo-site` 换成目标项目名，同时修改 `resource_group`。提交 `vendor/` 下的包、`package.json`、锁文件和流水线文件。
3. 将默认分支设为受保护分支。在 GitLab 项目的 [CI/CD 变量](https://docs.gitlab.com/ci/variables/) 中设置 `HACHIME_API_BASE_URL` 和 `HACHIME_RELEASE_TOKEN`，均选择 **Protected**，环境范围限定为 `production`。发布密钥另选 **Masked** 或 **Masked and hidden**，关闭变量展开。不要在 YAML 中写入密钥，也无需管理员密钥。
4. 默认分支的构建作业生成产物，发布作业取回产物并运行 `./node_modules/.bin/hachime deploy dist --project demo-site`。检查 GitLab 作业输出和 Hachime 版本记录里的流水线链接。生产凭据只交给受信任的发布作业，请审查流水线和依赖变动。

CLI 识别 [GitLab 预定义变量](https://docs.gitlab.com/ci/variables/predefined_variables/) 中的 `GITLAB_CI=true`，用 `CI_SERVER_URL` 和完整的 `CI_PROJECT_PATH` 生成链接，兼容子组、端口和实例路径前缀。省略项目名时只取仓库名，例如 `group/team/Docs_UI` 会推断为 `docs-ui`。同名仓库和单仓多站点请用不同的 `--project`。

同一流水线内重试同名作业会复用预留版本。已完成的版本直接跳过，不覆盖文件或重新上线旧版本。已标记失败时，修复后新建流水线。不同作业、并行编号和目标项目各自预留版本。使用 [资源组](https://docs.gitlab.com/ci/resource_groups/) 让同一站点的发布串行执行。手动分步发布时，在同一个作业、同一个目录执行 `reserve` 和 `release`，不要跨作业缓存 `.release-build.json`。

### GitHub Actions

按上节第 1 步打包并安装配套 CLI，跳过复制 GitLab 文件。使用[完整工作流示例](https://hachime.yuxino.cn/docs/zh/actions.html)，把发布密钥限定在发布步骤。超时后先在控制台确认提交和版本状态，再决定是否重试。直接重跑 GitHub 作业可能创建另一个构建。

如果构建需要预留版本和资源地址，安装配套 CLI 后运行下面的命令。两种工作流选其一，避免重复发布。

```sh
npx --no-install hachime init --project demo-site --dir dist
```

检查 `.github/workflows/hachime-release.yml` 和 `package.json` 的 `release` 脚本。`--project` 同时固定 `reserve`、`release`、`fail-pending` 和新生成的本地脚本目标。省略时，工作流取 GitHub 仓库名，本地 `deploy` 根据项目配置推断。已有脚本保留时请核对目标。有 `build` 脚本时，新生成的 `npm run release` 会先预留再构建，否则直接上传指定目录。

模板仅用于非派生仓库的受保护 `main`，要求 `package-lock.json`、`npm run build` 和产物入口 `index.html`。Runner 预留时需已有 Node.js 20 或更高版本，项目构建默认用 Node.js 22，仓库变量 `HACHIME_BUILD_NODE_VERSION` 可指定其他版本，最低 20。设置变量 `HACHIME_API_BASE_URL` 和密钥 `HACHIME_RELEASE_TOKEN`。

预留、上传和失败处理步骤接收发布密钥。所有步骤共用同一台 Runner，须审查提交、工作流、构建脚本和依赖。若需替换默认的 [Action](https://github.com/yuxino/Hachime/blob/main/packages/cli/action.yml)，在生成前用 `HACHIME_GITHUB_ACTION` 指向审查过的完整提交号。不要提交或改写 `.release-build.json`。预留文件在构建期间被替换时，工作流停止上传和失败回写。若中断或取消，请先在控制台核实原提交和预留状态。

[MIT License](https://github.com/yuxino/Hachime/blob/main/LICENSE)

## English quick reference

Use the CLI from the [same GitHub release](https://github.com/yuxino/Hachime/releases) as the gateway. Verify the tarball and checksum file as shown above. If the matching assets are not yet available, build the CLI and gateway from the same source. Run `hachime login` in an interactive terminal. Deployments need a Release Token. Listing projects, inspecting history and switching versions require an Admin Token.

```sh
hachime login --api http://localhost:2003/api/v1
HACHIME_GIT_TAG=spring-27 hachime deploy dist --project demo-site
hachime ls
hachime versions demo-site
```

A release such as `spring-27 · pv-38c0187a4d` shows a tag or short commit and a random selector. Open private previews from the console. A bare `pv-` URL may return 404. The CLI never issues share links.

Run `hachime deploy dist --project demo-site --preview` to stage just this build, even on a new project. The current site and default deployment policy stay unchanged. An administrator can preview, share and promote the same files from the console. Use a matching CLI and gateway, keep the flag on retries, and omit `--pass` and `--passcode`. A public bucket or CDN may still expose the files directly.

Use `--pass` only with `deploy`. After an interrupted confirmation, retry the original command with the same `--pass` option. For older recovery files, check project access and apply any required restrictions before retrying without `--pass`. Only run `hachime pass <project> off` after verifying that the intended build is live.

`deploy --preview --build` sets `BUILD_PUBLIC_BASE_URL` to `/` so assets load from the current host both before and after promotion. Ordinary `--build` continues to use the gateway’s artifact URL.

`deploy --build` passes runtime essentials, common public settings and `BUILD_VERSION`, `RELEASE_PROJECT` and `BUILD_PUBLIC_BASE_URL` to the build. Names suggesting credentials are filtered. For custom settings, build separately, then run `hachime deploy dist --project demo-site`. Scripts can read files accessible to the same user. `--pass off` requires a gateway that can verify this build is still live after activation.

To reserve before building on GitHub, install the matching CLI in the site and run `npx --no-install hachime init --project demo-site --dir dist`. Review the selected project, `release` script and pinned Action. Use a protected `main` with trusted code and dependencies. Reservation, publication and failure handling receive the Release Token and share a runner with the build. Use Node.js 20 or newer. `HACHIME_BUILD_NODE_VERSION` selects the project runtime, which defaults to 22. See the [GitHub Actions guide](https://hachime.yuxino.cn/docs/en/actions.html).

Choose **one** operation after checking the project and target.

- `hachime rollback demo-site` switches to the previous activation. It skips untested uploads.
- `hachime rollback demo-site pv-38c0187a4d` explicitly selects a build, including an unpublished candidate. Replace the sample with the selector in your history. If the prefix matches multiple builds, use the full `pv-` label from the preview hostname. Older gateways still accept `v3` or `3`.

For a persistent staging site, create `stg` under **Advanced · Environments** in the production project first. Check the private project in `hachime ls`, then use `hachime deploy dist --project demo-site-stg`. Deploying to an unused name directly creates an ordinary project. See [Optional environments](https://github.com/yuxino/Hachime/blob/main/docs/environments.md).
