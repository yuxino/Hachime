<div align="center">
  <img src="docs/images/logo.png" width="112" alt="Hachime">
  <h1>Hachime</h1>
  <p>自托管的前端静态站点发布网关。</p>
  <p>
    <a href="https://github.com/yuxino/Hachime/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/yuxino/Hachime/ci.yml?style=flat&amp;logo=githubactions&amp;logoColor=white&amp;branch=main&amp;event=push&amp;label=CI" alt="main 分支 CI 状态"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yuxino/Hachime?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT 许可证"></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.12-555?style=flat&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+"></a>
    <a href="https://www.npmjs.com/package/hachime"><img src="https://img.shields.io/npm/v/hachime?style=flat&amp;logo=npm&amp;logoColor=white&amp;label=cli" alt="npm 上的 hachime CLI"></a>
  </p>
  <p><a href="https://hachime.yuxino.cn"><strong>官网</strong></a> · <a href="docs/deployment.zh-CN.md">部署说明</a> · <a href="https://github.com/yuxino/Hachime/issues">问题反馈</a></p>
  <p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
</div>

Hachime 在同一进程里提供发布网关、Web 控制台和首次启动引导页。把构建好的静态站点交给它之后，可以切换版本、绑定域名、加口令、注入脚本，并查看访问情况。`hachime` 命令行和 GitHub Actions 上传产物时不需要存储密钥。可以用 Node.js 直接运行，也可以用 Docker。

![首次启动引导页](docs/images/setup-wizard.png)

## 功能

- 命令行与 GitHub Actions 通过预签名地址上传，存储密钥始终留在服务端。
- 版本不可变。每个版本有独立预览地址，支持即时切换、灰度发布与回滚。
- 基于根域名的项目子域名，以及自定义域名绑定。
- 内置黑白口令门禁页。部署名为 `auth` 的项目可覆盖内置页面。
- 共享脚本库：脚本写一次，按项目启用后由服务端注入到已托管页面，不必重新构建站点。
- 轻量访问统计。开启后，托管页面会自动带上同源采集脚本。

![项目列表](docs/images/projects.png)

![版本发布与回滚](docs/images/versions.png)

## 快速开始

需要 Node.js 22.12 或更高版本。SQLite 依赖 `better-sqlite3`，Linux 上请先安装 `python3`、`make` 和 `g++`。

```bash
git clone https://github.com/yuxino/Hachime.git
cd Hachime
npm install
npm run build
npm start
```

首次启动会在终端打印一次性 Setup Token。打开 `http://localhost:2003`，填入该 Token 完成初始化。选择 SQLite 与本地磁盘即可零配置启动。数据默认写在仓库下的 `data/` 目录。

初始化结束时会只展示一次管理员密钥、发布密钥和登录命令，请立即保存。

也可以用 Docker：

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d
docker logs hachime
```

`docker logs hachime` 会输出一次性 Setup Token。打开 `http://localhost:2003` 完成同样的初始化。

## 发布站点

命令行需要 Node.js 20 或更高版本。npm 上的当前版本是 `hachime@0.1.1`，安装后的命令是 `hachime`。

```bash
npm install -g hachime
hachime login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
hachime deploy dist --project demo-site
```

也可以不安装，直接运行 `npx hachime`。从本仓库构建时，把上面的 `hachime` 换成 `node packages/cli/dist/cli.js`。

## 脚本

控制台的「脚本」页保存共享脚本。新建后默认关闭，再选择要生效的项目。服务端在返回 HTML 时，把该项目已启用的脚本插入页面，位置可以是 `head` 开头或末尾、`body` 开头或末尾。

- 同一份脚本可以投放到多个项目。项目可以沿用默认启停和注入位置，也可以单独覆盖。
- 脚本里可以用 `{{variable}}` 声明参数，各项目分别填写自己的值。
- 修改共享脚本内容会影响所有使用它的项目；项目上的启停、位置和参数修改会立即生效。
- 仓库里的 [`apps/server/scripts/library/version-update.html`](apps/server/scripts/library/version-update.html) 是一份示例：页面发现线上版本变化后，提示访客刷新。它不会自动安装，需要加入脚本库并在项目上启用。

访问统计使用单独的采集脚本，和脚本库里的条目分开配置。

## 存储与数据库

| 数据库 | 本地磁盘 | 阿里云 OSS | 腾讯云 COS | Cloudflare R2 | S3 兼容 |
| --- | --- | --- | --- | --- | --- |
| SQLite | 支持 | 支持 | 支持 | 支持 | 支持 |
| MySQL 8 | 支持 | 支持 | 支持 | 支持 | 支持 |

SQLite 加本地磁盘不依赖任何外部服务。MySQL、对象存储、HTTPS 和泛域名见 [部署说明](docs/deployment.zh-CN.md)。

## HTTPS 与泛域名

在 Hachime 前放置反向代理，并透传原始 `Host` 请求头。模板见 [deploy/Caddyfile.example](deploy/Caddyfile.example) 与 [deploy/nginx.example.conf](deploy/nginx.example.conf)。

## 命令行

```text
hachime login       保存服务端地址与令牌到 ~/.hachime/config.json
hachime deploy      上传构建目录
hachime ls          查看项目列表
hachime versions    查看项目的历史版本
hachime rollback    切回较早的版本
hachime pass        开启或关闭口令门禁
hachime rm          删除项目及其文件
hachime init        生成 GitHub Actions 工作流
```

![命令行输出](docs/images/cli.png)

## 文档

- 部署、MySQL 与对象存储：[docs/deployment.zh-CN.md](docs/deployment.zh-CN.md)
- 自定义门禁页：部署名为 `auth` 的项目
- 页面更新提示示例：[apps/server/scripts/library/version-update.html](apps/server/scripts/library/version-update.html)
- GitHub Actions：使用 `hachime init`，或 `packages/cli/action.yml` 中的组合 Action
- 架构说明：[docs/architecture.md](docs/architecture.md)
- 安全说明：[SECURITY.md](SECURITY.md)

---

<p align="center"><a href="LICENSE">MIT</a> © 2026 yuxino</p>
