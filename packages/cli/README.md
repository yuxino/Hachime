# mofu

[Mofu](https://github.com/yuxino/Mofu) 的命令行工具，用于把前端静态站点发布到自托管的 Mofu 网关。上传构建产物时不需要存储密钥。

需要 Node.js 20 或更高版本。

## 用法

```bash
npx mofu login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
npx mofu deploy dist --project demo-site
```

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

运行 `npx mofu --help` 查看全部选项。

## 文档

- 项目与部署说明：https://github.com/yuxino/Mofu
- 官网：https://mofu.yuxino.cn

## 许可证

MIT
