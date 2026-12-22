# hachime

[Hachime](https://github.com/yuxino/Hachime) 的命令行工具，用于把前端静态站点发布到自托管的 Hachime 网关。上传构建产物时不需要存储密钥。

需要 Node.js 20 或更高版本。npm 包名是 `hachime`。npm 上已公开 `hachime@0.1.0`，但该版本安装后的命令仍是 `mofu`，主页和仓库地址也还是旧的。在发布新版本之前，请从本仓库构建后运行。

## 用法

在仓库根目录执行 `npm install` 和 `npm run build` 之后：

```bash
node packages/cli/dist/cli.js login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
node /path/to/Hachime/packages/cli/dist/cli.js deploy dist --project demo-site
```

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

构建完成后，运行 `node packages/cli/dist/cli.js --help` 查看全部选项。

## 文档

- 项目与部署说明：https://github.com/yuxino/Hachime
- 官网：https://hachime.yuxino.cn

## 许可证

MIT
