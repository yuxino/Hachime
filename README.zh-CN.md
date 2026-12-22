# Mofu

[English](README.md)

官网：https://mofu.yuxino.cn

Mofu 是一个自托管的前端静态站点发布网关。单个容器（内存约 50–60 MiB）同时提供网关、Web 控制台和首次启动引导页。`mofu` 命令行与 GitHub Actions 上传构建产物时不需要存储密钥。

![首次启动引导页](docs/images/setup-wizard.png)

## 快速开始

```bash
git clone https://github.com/yuxino/Mofu.git mofu
cd mofu/deploy
docker compose up -d
docker logs mofu   # 输出一次性 Setup Token
```

1. 打开 `http://localhost:2003`，填入 Setup Token 完成初始化。选择 SQLite 与本地磁盘即可零配置启动。
2. 复制初始化结束时只展示一次的 Admin Token、Release Token 和 `mofu login` 命令。
3. 发布一个已构建的站点：

```bash
npx mofu login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
npx mofu deploy dist --project demo-site
```

## 核心能力

- 命令行与 GitHub Actions 通过预签名地址上传，存储密钥始终留在服务端。
- 版本不可变，每个版本有独立预览地址，支持即时切换、灰度发布与回滚。
- 基于根域名的项目子域名，以及自定义域名绑定。
- 内置黑白口令门禁页；部署名为 `auth` 的项目可覆盖内置页面。
- 脚本注入与轻量访问统计。

![项目列表](docs/images/projects.png)

![版本发布与回滚](docs/images/versions.png)

## 存储与数据库

| 数据库 | 本地磁盘 | 阿里云 OSS | 腾讯云 COS | Cloudflare R2 | S3 兼容 |
| --- | --- | --- | --- | --- | --- |
| SQLite | 支持 | 支持 | 支持 | 支持 | 支持 |
| MySQL 8 | 支持 | 支持 | 支持 | 支持 | 支持 |

SQLite 加本地磁盘不依赖任何外部服务。详见 [docs/deployment.md](docs/deployment.md)。

## HTTPS 与泛域名

在 Mofu 前放置反向代理，并透传原始 `Host` 请求头。模板见 [deploy/Caddyfile.example](deploy/Caddyfile.example) 与 [deploy/nginx.example.conf](deploy/nginx.example.conf)。

## 命令行

```text
mofu login       保存服务端地址与令牌到 ~/.mofu/config.json
mofu deploy      上传构建目录
mofu ls          查看项目列表
mofu versions    查看项目的历史版本
mofu rollback    切回较早的版本
mofu pass        开启或关闭口令门禁
mofu rm          删除项目及其文件
mofu init        生成 GitHub Actions 工作流
```

![命令行输出](docs/images/cli.png)

## 二次开发

- 自定义门禁页：部署名为 `auth` 的项目。
- 存储驱动：`apps/server/src/services`。
- GitHub Actions：使用 `mofu init`，或 `packages/cli/action.yml` 中的组合 Action。
- 架构说明：[docs/architecture.md](docs/architecture.md)。

## 安全

见 [SECURITY.md](SECURITY.md)。

## 许可证

[MIT](LICENSE)
