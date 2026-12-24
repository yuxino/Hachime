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
  <p><a href="https://hachime.yuxino.cn"><strong>官网</strong></a> · <a href="docs/usage.zh-CN.md">使用指南</a> · <a href="docs/deployment.zh-CN.md">部署说明</a> · <a href="https://github.com/yuxino/Hachime/issues">问题反馈</a></p>
  <p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
</div>

Hachime 把构建好的静态站点变成可以随时切换和回滚的线上站点。它用一个 Node.js 进程提供发布网关、Web 控制台和首次启动引导页：上传 `dist/` 后，可以在控制台绑定域名、切换版本、设置访问口令、启用共享脚本并查看访问统计。

首次发布只需要三条命令，不需要准备存储密钥：

```bash
npm install -g hachime
hachime login --api http://localhost:2003/api/v1 --release-token <release-token>
hachime deploy dist --project demo-site
```

![Hachime 项目工作台](docs/images/projects.png)

## 主要功能

- **不可变版本**：每次发布生成独立版本和预览地址，支持一键切换、条件灰度与回滚，不必重新上传文件。
- **域名与访问控制**：按根域名分配项目子域名，也可以绑定自定义域名；每个项目可设为公开、口令访问或下线。
- **共享脚本库**：在控制台集中管理脚本和参数，按项目启停并选择注入位置，无需重新构建站点。
- **访问统计**：开启 MySQL 8 后，自动在已托管的 HTML 中注入同源采集脚本，在工作台查看来源、页面、设备与访问路径。
- **部署工作流友好**：`hachime` 命令行支持本地构建和 npm 分发；云端构建产物通过短期上传地址提交，对象存储凭据只留在服务端。

## 快速开始

需要 Node.js 22.12 或更高版本。SQLite 使用 `better-sqlite3`，在 Linux 上从源码安装前需要 `python3`、`make` 和 `g++`。

```bash
git clone https://github.com/yuxino/Hachime.git
cd Hachime
npm install
npm run build
npm start
```

打开 `http://localhost:2003`，填入终端打印的一次性 **Setup Token**。首次引导默认使用 SQLite 和本地磁盘，实例数据存放在仓库下的 `data/`。引导结束时会只显示一次管理员密钥、发布密钥和登录命令，请立即妥善保存。

Docker 方式同样可以从零启动：

```bash
git clone https://github.com/yuxino/Hachime.git hachime
cd hachime/deploy
docker compose up -d
docker logs hachime
```

打开 `http://localhost:2003` 完成初始化。容器数据保存在 `hachime-data` 卷中。MySQL、HTTPS、备份与升级见[部署说明](docs/deployment.zh-CN.md)。

## 发布第一个站点

`hachime` CLI 需要 Node.js 20 或更高版本。上面的 `login` 已保存服务端地址和发布密钥；如需在控制台之外管理项目，也可以同时提供管理员密钥。

```bash
npm install -g hachime
hachime login --api http://localhost:2003/api/v1 \
  --release-token <release-token> \
  --admin-token <admin-token>
cd your-site
hachime deploy dist --project demo-site
```

部署目录必须包含入口 HTML（默认 `index.html`）。普通部署完成后新版本会自动上线；使用 `hachime versions` 查看历史，用 `hachime rollback demo-site <version>` 回到指定版本。也可以不全局安装，直接运行 `npx hachime`。从本仓库构建 CLI 后，把 `hachime` 换成 `node packages/cli/dist/cli.js`。

## 文档

- **第一次使用**：从上传产物到域名、口令、脚本、统计和 CI，见[使用指南](docs/usage.zh-CN.md)。
- **部署与运维**：运行环境、数据持久化、MySQL、对象存储、HTTPS、配置、备份和升级，见[部署说明](docs/deployment.zh-CN.md)。
- **命令行与 CI**：命令参数、环境变量和 GitHub Actions 示例，见 [CLI 文档](packages/cli/README.md)。
- **实现与安全边界**：请求链路与数据模型见[架构说明](docs/architecture.zh-CN.md)，凭据、口令门禁和安全报告见[安全说明](SECURITY.zh-CN.md)。

欢迎通过 [Issues](https://github.com/yuxino/Hachime/issues) 报告问题和改进文档。

---

<p align="center"><a href="LICENSE">MIT</a> © 2026 yuxino</p>
