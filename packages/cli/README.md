# hachime

[Hachime](https://github.com/yuxino/Hachime) 的命令行工具，用于把前端静态站点发布到自托管的 Hachime 网关。上传构建产物不需要存储密钥。

需要 Node.js 20 或更高版本。安装：

```bash
npm install -g hachime
# 或临时运行
npx hachime --help
```

## 快速开始

先在服务端完成首次初始化，取得 Release Token。若还需要用命令行管理项目，再保存 Admin Token。

```bash
hachime login --api http://localhost:2003/api/v1 --release-token <release-token>
cd your-site
npm run build
hachime deploy dist --project demo-site
```

API 地址要包含 `/api/v1`。`hachime login` 不带参数时进入交互模式，把配置保存到 `~/.hachime/config.json`（在支持 POSIX 权限的系统上仅属主可访问）。配置只应保存在自己的机器或可信 CI 环境中。

## 命令

| 命令 | 用途 |
| --- | --- |
| `hachime deploy [dir]` | 构建后上传目录；默认依次使用 `dist/` 或当前目录中包含 `index.html` 的目录。 |
| `hachime ls` | 列出项目、线上版本、来源和访问状态。 |
| `hachime versions [project]` | 查看项目最近的构建版本。 |
| `hachime rollback [project] [version]` | 切换回历史版本；省略版本时选择一个可用的非当前版本。 |
| `hachime pass [project] <on\|off\|offline>` | 切换口令访问、公开访问或下线。 |
| `hachime rm [project] [--force]` | 删除项目及关联文件。交互模式可输入项目名确认，非交互必须加 `--force`。 |
| `hachime init [--dir dist]` | 生成发布工作流和 `package.json` 的 `release` 脚本。 |
| `hachime reserve` / `release` / `fail-pending` | 供分步 CI 流程使用的兼容命令。 |

运行 `hachime --help` 查看内置帮助。所有示例里的 `<release-token>` 等尖括号内容都要替换成你自己的值，不要把真实令牌写进脚本或提交到仓库。

### deploy 常用选项

```bash
hachime deploy dist --project demo-site              # 上传现有构建产物
hachime deploy --build --project demo-site --dir dist # 先预留版本，再构建并上传
hachime deploy dist --project demo-site --pass on     # 上传后设置口令访问
```

- `--project <name>`（`-p`）：明确指定项目名。省略时依次参考项目目录中的 `.hachime.json`、`GITHUB_REPOSITORY`、`package.json` 包名和当前目录名。自动化场景建议总是传入。
- `--dir <path>`（`-d`）或位置参数：指定产物目录。相对路径以当前工作目录解析。
- `--build`（`-b`）：调用项目的 `npm run build`，并传入 `BUILD_VERSION`、`RELEASE_PROJECT`、`BUILD_PUBLIC_BASE_URL`。适用于需要在构建时写入最终公开地址的站点。
- `--pass <on|off|offline>`：上传成功后更新访问策略；需要管理员密钥。
- `--no-index-check`：跳过 `index.html` 存在性检查；只有项目另有入口配置或特殊结构时使用。

`deploy` 和普通只读项目历史只需要 Release Token。`rollback`、`pass`、`rm` 和 `deploy --pass` 需要 Admin Token。两个令牌在服务端不能相同，也不能互换。

### 升级与回滚

```bash
hachime ls
hachime versions demo-site
hachime rollback demo-site 12   # 指定版本号
hachime rollback demo-site      # 自动选择历史版本
```

每次部署产生不可变版本，回滚只改变线上版本指向，不重新上传文件。建议先访问指定版本的预览地址确认无误再切换。`hachime rm demo-site` 会永久删除项目及其产物；在 CI 等非交互环境中必须明确加 `--force`。

## 配置与优先级

命令行参数优先于环境变量，环境变量优先于 `~/.hachime/config.json`。可用的环境变量：

| 变量 | 用途 |
| --- | --- |
| `HACHIME_API_BASE_URL` 或 `HACHIME_API_URL` | Hachime API 根地址，包含 `/api/v1`。 |
| `HACHIME_RELEASE_TOKEN` | 发布密钥，至少需要用于 `deploy`。 |
| `HACHIME_ADMIN_TOKEN` | 管理密钥，用于 `ls`、`versions`、`rollback`、`pass`、`rm`。 |
| `HACHIME_CONFIG_PATH` | 覆盖默认的 `~/.hachime/config.json` 路径。 |

兼容旧的 `MOFU_*` 名称；同一个变量同时设置时，CLI 优先读取 `HACHIME_*`。注意这与**服务端**相反：服务端优先读取 `MOFU_*`。环境变量或命令行传入的令牌不会写回配置文件。如果出现“未配置 API 地址”或缺少令牌的错误，请先检查 API 是否包含 `/api/v1`、URL/令牌变量名是否正确，以及是否登录到了预期的配置文件。

在 CI 中无需 `hachime login`，直接把地址作为环境变量、令牌作为 Secret 注入即可。示例：

```yaml
- name: Publish to Hachime
  run: npx --yes hachime deploy dist --project demo-site
  env:
    HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}
    HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN }}
```

生产环境建议固定 CLI 版本和 Action 的提交 SHA。`HACHIME_RELEASE_TOKEN` 只交给发布步骤，管理密钥不要暴露给不需要它的任务。

## GitHub Actions

`hachime init --dir dist` 在当前项目生成 `.github/workflows/hachime-release.yml`，并为 `package.json` 添加 `release` 脚本（已有同名脚本时会先确认）。它适合需要在构建前预留版本、再把 `BUILD_PUBLIC_BASE_URL` 传给构建的流程。

生成的是模板，提交前请检查：

- 工作流中的 Action `uses` 路径。`hachime init` 读取生成时的 `MOFU_GITHUB_ACTION` 环境变量；未设置时为占位值 `OWNER/Hachime/packages/cli@main`，可以设置为可访问的仓库路径及提交。
- 服务端地址和 secret。把 `HACHIME_API_BASE_URL` 注入工作流环境，把 `HACHIME_RELEASE_TOKEN` 保存为仓库 Secret，不要把真实令牌写进 YAML。
- 构建命令、输出目录和项目名是否与自己的仓库一致。

仓库中的 [`action.yml`](action.yml) 是组合 Action，支持 `command`（`reserve`、`release`、`fail-pending` 等）、`dir`、`project`、`no-index-check` 等输入，并输出 `project`、`version`、`oss-prefix`、`public-url`。它和 `deploy` 一样不需要对象存储凭据；在 workflow 中引用时应使用仓库及已审阅的提交。

## 文档

- 项目、完整使用指南与部署说明：https://github.com/yuxino/Hachime
- 官网：https://hachime.yuxino.cn

## 许可证

MIT
