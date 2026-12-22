# Mofu

[简体中文](README.zh-CN.md)

Website: https://mofu.yuxino.cn

Mofu is a self-hosted gateway for publishing static frontend sites. One container (about 50–60 MiB of memory) serves the gateway, a web console and a first-start setup wizard. The `mofu` CLI and GitHub Actions upload builds without storage credentials.

![Setup wizard](docs/images/setup-wizard.png)

## Quick start

```bash
git clone https://github.com/yuxino/Mofu.git mofu
cd mofu/deploy
docker compose up -d
docker logs mofu   # prints the one-time Setup Token
```

1. Open `http://localhost:2003` and finish setup with the Setup Token. Choose SQLite and Local Disk for a zero-configuration start.
2. Copy the Admin Token, Release Token and `mofu login` command shown once at the end.
3. Deploy a built site:

```bash
npx mofu login --api http://localhost:2003/api/v1 --release-token <release-token> --admin-token <admin-token>
cd your-site
npx mofu deploy dist --project demo-site
```

## Features

- CLI and GitHub Actions deploys through presigned uploads, so storage keys never leave the server.
- Immutable versions with per-version preview addresses, instant switching, staged rollout and rollback.
- Project subdomains under a root domain, plus custom domain bindings.
- Built-in monochrome passcode gate. A custom `auth` project overrides the built-in page.
- Script injection and lightweight visit analytics.

![Projects](docs/images/projects.png)

![Versions](docs/images/versions.png)

## Storage and databases

| Database | Local Disk | Aliyun OSS | Tencent COS | Cloudflare R2 | S3 compatible |
| --- | --- | --- | --- | --- | --- |
| SQLite | yes | yes | yes | yes | yes |
| MySQL 8 | yes | yes | yes | yes | yes |

SQLite with Local Disk needs no external service. See [docs/deployment.md](docs/deployment.md).

## HTTPS and wildcard domains

Put Mofu behind a reverse proxy that forwards the original `Host` header. Templates: [deploy/Caddyfile.example](deploy/Caddyfile.example) and [deploy/nginx.example.conf](deploy/nginx.example.conf).

## CLI

```text
mofu login       save the server address and tokens in ~/.mofu/config.json
mofu deploy      upload a build directory
mofu ls          list projects
mofu versions    list versions of a project
mofu rollback    switch back to an earlier version
mofu pass        turn the passcode gate on or off
mofu rm          delete a project and its files
mofu init        write a GitHub Actions workflow
```

![CLI](docs/images/cli.png)

## Extending

- Custom gate page: deploy a project named `auth`.
- Storage drivers: `apps/server/src/services`.
- GitHub Actions: `mofu init`, or the composite action in `packages/cli/action.yml`.
- Architecture notes: [docs/architecture.md](docs/architecture.md).

## Security

See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
