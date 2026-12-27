<div align="center">
  <a href="apps/console/public/avatar.png"><img src="https://cdn.jsdelivr.net/gh/yuxino/Hachime@e944ff03a6f808adc21dd4d67f56a50324d6dca3/docs/brand/product-icon.png" width="96" alt="Hachime"></a>
  <h1>Hachime</h1>
  <p>在自己的服务器上发布静态站点，按比例灰度，对比两版表现，随时回滚。</p>
  <p><a href="https://hachime.yuxino.cn">官网</a> · <a href="#快速开始">快速开始</a> · <a href="https://hachime.yuxino.cn/docs/zh/deployment.html">站内文档</a> · <a href="docs/usage.zh-CN.md">使用指南</a> · <a href="docs/deployment.zh-CN.md">部署与升级</a></p>
  <p><a href="README.md">English</a> · <strong>简体中文</strong></p>
  <p>
    <a href="https://github.com/yuxino/Hachime/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/yuxino/Hachime/ci.yml?branch=main&amp;label=CI" alt="main 分支 CI 状态"></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A522.12-417e38" alt="Node.js 22.12+"></a>
    <a href="https://github.com/yuxino/Hachime/releases/latest"><img src="https://img.shields.io/github/v/release/yuxino/Hachime?label=Release" alt="正式版本"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555" alt="MIT 许可证"></a>
  </p>
</div>

把博客、文档站或单页应用构建成 `dist/`，在浏览器里选中这个目录就能发布。想先让同事验收时，上传候选构建，发一条有时限的预览链接。确认后再切换线上流量，回滚也无需重新构建。

![Hachime 项目工作台，查看各站点的线上版本与发布状态](docs/images/projects.png)

控制台和网关由同一个 Node.js 进程提供。默认用 SQLite 和本地磁盘，首次发布无需域名、云存储或 GitHub 账号。Hachime 提供静态文件，站点自己的 API 或服务端渲染需要另行运行。

## 快速开始

### 1. 启动网关

使用 Node.js 22.12 或更高版本。已下载源码包时，直接在解压后的工程根目录从 `npm ci` 开始。也可以用 [Docker Compose](docs/deployment.zh-CN.md#使用-docker-compose)。

若 [GitHub Releases](https://github.com/yuxino/Hachime/releases) 尚未列出 `v0.2.10`，请把下方命令中的版本号换成最新正式版标签。

```bash
git clone --depth 1 --branch v0.2.10 https://github.com/yuxino/Hachime.git &&
cd Hachime &&
npm ci &&
npm run build &&
PORT=2003 HACHIME_BIND_HOST=127.0.0.1 npm start
```

以上命令适用于 Bash 或 zsh。请在私密终端启动，保留原有实例和数据目录。打开 [localhost:2003](http://localhost:2003)，填入终端的一次性 **Setup Token**。本机体验保留默认存储，根域名留空。初始化后保存两枚只展示一次的密钥。

| 密钥 | 什么时候用 |
| --- | --- |
| 管理员密钥 | 解锁控制台，查看历史，切换版本，管理域名和访问策略 |
| 发布密钥 | 在浏览器、CLI 或 CI 中上传构建产物 |

### 2. 试发一个页面

还没有构建产物？新建 `demo-site/` 文件夹，保存下面的内容为 `index.html`。

```html
<!doctype html>
<meta charset="utf-8">
<title>Hachime Demo</title>
<h1>早上好</h1>
```

在工作台点击 **上传构建目录**，项目标识填 `demo-site`，选择包含 `index.html` 的文件夹，核对文件和访问范围，输入发布密钥并点击 **上传并发布**。首次发布默认公开，请只选准备对外提供的文件。

### 3. 看看版本切换

把标题改为「晚上好」，在同一项目点击 **发布新版本** 并再次上传。沿用默认自动上线策略时，可以对照两次构建。

| 在哪里打开 | 第二次发布后看到什么 |
| --- | --- |
| [demo-site.localhost:2003](http://demo-site.localhost:2003) | 项目地址跟随线上版本，显示「晚上好」 |
| 第一条版本记录的 **私密预览** | 固定查看首次构建，仍显示「早上好」 |

从时间线切回第一次构建，刷新项目地址就能看到变化。

只想让同事先看这一次？上传时勾选[本次仅预览](docs/usage.zh-CN.md#本次仅预览)，或运行 `hachime deploy dist --project demo-site --preview`。验收后直接上线这份构建，下次发布照旧。若每次都要先验收，可在灰度设置里**开启候选发布**。

只有手机上白屏？在待上线版本点[手机调试](docs/previews.zh-CN.md#手机调试)，扫码查看启动报错和请求耗时。调试面板只发给这次授权的浏览器。

预览域名以 `pv-` 开头，直接复制地址并不授予访问权限。用控制台生成 [24 小时分享链接](docs/previews.zh-CN.md)，需要时可撤销。长期验收可以先创建[独立环境](docs/environments.zh-CN.md)，例如 `demo-site-stg`，使用原发布命令单独部署。

## 下一版先开放 10%

开启候选发布后，用 HTTPS 和签名 Cookie 给一部分浏览器试用新版。对同一对版本把 10% 扩到 20%，原先的试用组仍会命中。比例是目标值，浏览量会波动。可随时停掉灰度，判断稳定后再全量切换。

![隔离测试的版本对比，候选版 10 次浏览、2 次 JS 异常](docs/images/rollout.png)

这是 [MySQL 回归测试](https://github.com/yuxino/Hachime/actions/runs/51602331962/job/159493910271)的数据。10 次浏览就出现两次异常，可以先暂停、检查报错。统计需要 MySQL 8 和显式开启采集，默认的 SQLite 不运行这组报告。

已经打开的页面也能感知更新。用[自定义页面脚本](docs/scripts.zh-CN.md)按自己的界面风格提醒用户，等对方保存后再刷新。也可以添加自己写的帮助入口或业务事件。

## 从终端发布

构建工程时会一起生成 CLI。在仓库根目录另开终端，登录时按提示输入密钥。下面的示例假设 `demo-site/` 就在当前目录。

```bash
node packages/cli/dist/cli.js login --api http://localhost:2003/api/v1
node packages/cli/dist/cli.js deploy ./demo-site --project demo-site
node packages/cli/dist/cli.js versions demo-site
```

从 [GitHub Releases](https://github.com/yuxino/Hachime/releases) 下载同一版本的源码与 CLI，先[验证签名](packages/cli/README.md#验证发布包)。没有配套附件时请从源码构建。

## 接下来

| 我想做什么 | 去哪里看 |
| --- | --- |
| 在主分支合并后自动发布 | [GitLab CI](packages/cli/README.md#gitlab-ci) · [GitHub Actions](packages/cli/README.md#github-actions) · [其他 CI](docs/usage.zh-CN.md#在-ci-中发布) |
| 分享某次构建或维护测试站点 | [私密预览与撤销](docs/previews.zh-CN.md) · [独立环境](docs/environments.zh-CN.md) |
| 定制中英文登录页、接入组织账号 | [项目门禁与 OIDC 单点登录](docs/access.zh-CN.md) |
| 绑定域名、设置口令、分批上线或回滚 | [日常发布与访问控制](docs/usage.zh-CN.md) |
| 跨站点管理脚本，按项目覆盖参数与注入位置 | [共享脚本](docs/usage.zh-CN.md#共享脚本) |
| 查看来源、设备和访客路径 | [访问统计](docs/usage.zh-CN.md#访问统计) 需 MySQL 8，默认关闭 |
| 配置 HTTPS、对象存储、备份和升级 | [部署说明](docs/deployment.zh-CN.md) · [安全边界](SECURITY.zh-CN.md) |
| 修改控制台、服务端或 CLI | [架构说明](docs/architecture.zh-CN.md) · [提交问题](https://github.com/yuxino/Hachime/issues) |

从源码修改后，在根目录运行 `npm run build` 和 `npm run test:smoke`。后者会在独立临时实例中检查初始化、两次发布、回滚、深链接和下线。完整组件测试用 `npm test`。
