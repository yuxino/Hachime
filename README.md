<div align="center">
  <a href="apps/console/public/avatar.png"><img src="https://cdn.jsdelivr.net/gh/yuxino/Hachime@e944ff03a6f808adc21dd4d67f56a50324d6dca3/docs/brand/product-icon.png" width="96" alt="Hachime"></a>
  <h1>Hachime</h1>
  <p>Deploy a static site on your own server, compare releases and roll back without rebuilding.</p>
  <p><a href="https://hachime.yuxino.cn/en.html">Website</a> · <a href="#quick-start">Quick start</a> · <a href="https://hachime.yuxino.cn/docs/en/deployment.html">Docs</a> · <a href="docs/usage.md">User guide</a> · <a href="docs/deployment.md">Deployment and upgrades</a></p>
  <p><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
  <p>
    <a href="https://github.com/yuxino/Hachime/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/yuxino/Hachime/ci.yml?branch=main&amp;label=CI" alt="CI on main"></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A522.12-417e38" alt="Node.js 22.12+"></a>
    <a href="https://github.com/yuxino/Hachime/releases/latest"><img src="https://img.shields.io/github/v/release/yuxino/Hachime?label=Release" alt="Latest release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555" alt="MIT license"></a>
  </p>
</div>

Build a blog, documentation site or single-page app and select its `dist/` folder in your browser. To review changes before going live, stage the build and send a time-limited preview link. Switch production when ready or roll back without rebuilding.

![Project workspace showing each site's live version and release status](docs/images/projects-en.png)

One Node.js process serves the console and gateway. SQLite and local disk work out of the box, so you can try your first deployment without a domain, cloud storage or GitHub account. Hachime serves static files. Run any API or server-side rendering your site needs separately.

<a name="快速开始"></a>

## Quick start

<a name="1-启动网关"></a>

### 1. Start the gateway

Use Node.js 22.12 or later. If you downloaded a source archive, start at `npm ci` in its root directory. [Docker Compose](docs/deployment.md#run-with-docker-compose) is also supported.

If `v0.2.10` is not yet listed in [GitHub Releases](https://github.com/yuxino/Hachime/releases), use the latest published tag in the command below.

```bash
git clone --depth 1 --branch v0.2.10 https://github.com/yuxino/Hachime.git &&
cd Hachime &&
npm ci &&
npm run build &&
PORT=2003 HACHIME_BIND_HOST=127.0.0.1 npm start
```

Use Bash or zsh in a private terminal. Keep any existing instance and data directory intact. Open [localhost:2003](http://localhost:2003) and enter the one-time **Setup Token** from the terminal. For a local trial, keep the storage defaults and leave the root domain blank. Save both tokens shown at the end of setup. You will see them only once.

| Token | When to use it |
| --- | --- |
| Admin | Unlock the console, inspect history, activate releases and manage domains or access policies |
| Release | Upload builds from the browser, CLI or CI |

<a name="2-试发一个页面"></a>

### 2. Publish a page

For a minimal example, create a `demo-site/` folder and save this as `index.html`.

```html
<!doctype html>
<meta charset="utf-8">
<title>Hachime Demo</title>
<h1>Good morning</h1>
```

Choose **Upload build folder**, enter `demo-site` as the project ID, select the folder containing `index.html`, review the files and access policy, then enter the deploy key and click **Upload and deploy**. First releases are public by default. Include only files intended for visitors.

<a name="3-看看版本切换"></a>

### 3. Switch versions

Change the heading to “Good evening”. Choose **Deploy version** in the same project and upload the folder again. The default policy activates the new release immediately.

| Where to look | After the second deploy |
| --- | --- |
| [demo-site.localhost:2003](http://demo-site.localhost:2003) | The live site now says “Good evening” |
| **Private preview** on the first build | That build still says “Good morning” |

Switch back to the first build in the timeline and reload the project URL.

Want to review just one change? Choose [Preview only this time](docs/usage.md#preview-just-this-build) or run `hachime deploy dist --project demo-site --preview`. Promote the same files after review. Future uploads keep their usual behavior. To review every build, choose **Enable staged releases** in rollout settings.

Blank screen on a phone? Choose [Mobile debugging](docs/previews.md#mobile-debugging) on a staged build and scan the code to see startup errors and request timings. Only the authorized browser receives the panel.

Preview hosts start with `pv-`. Copying the hostname grants no access. Use the console to create a [24-hour share link](docs/previews.md) and revoke it when needed. For ongoing testing, create a [private environment](docs/environments.md) such as `demo-site-stg` and deploy to that project separately.

<a name="下一版先开放-10"></a>

## Try a release with 10% of browsers

Enable staged releases and use HTTPS. A signed cookie keeps browsers in their sample as you expand from 10% to 20% for the same two builds. Actual pageview shares vary. Stop the rollout or promote the candidate when ready.

[![Console showing ten candidate views and two JavaScript errors from a test run](https://cdn.jsdelivr.net/gh/yuxino/Hachime@main/docs/images/rollout-en.png)](docs/images/rollout-en.png)

This [isolated MySQL test](https://github.com/yuxino/Hachime/actions/runs/51602331962/job/159493910271) recorded two errors in ten candidate pageviews. Pause and investigate before expanding. These reports require MySQL 8 and explicit collection. The default SQLite setup runs without them.

An open tab can check for updates too. [Customize a page script](docs/scripts.md) to match your app and let visitors save before reloading. You can also write your own help widget or business event.

<a name="从终端发布"></a>

## Deploy from a terminal

The project build includes a CLI. Open a second terminal in the repository root and enter your tokens at the login prompts. The example assumes `demo-site/` is in the current directory.

```bash
node packages/cli/dist/cli.js login --api http://localhost:2003/api/v1
node packages/cli/dist/cli.js deploy ./demo-site --project demo-site
node packages/cli/dist/cli.js versions demo-site
```

Download matching source and CLI packages from [GitHub Releases](https://github.com/yuxino/Hachime/releases). Verify each with `gh attestation verify FILE --repo yuxino/Hachime`. If the release has no matching package, build from source.

<a name="接下来"></a>

## Next steps

| Task | Guide |
| --- | --- |
| Publish after a merge | [GitLab CI template](packages/cli/examples/gitlab-ci.yml) · [GitHub Actions and other CI systems](docs/usage.md#deploy-from-ci) |
| Share one build or run a test site | [Private previews and revocation](docs/previews.md) · [Optional environments](docs/environments.md) |
| Customize the bilingual gate or require company sign-in | [Project gates and OIDC](docs/access.md) |
| Bind domains, set a passcode, roll out changes or roll back | [Publishing and access policies](docs/usage.md) |
| Share scripts across sites and customize parameters and injection points | [Shared scripts](docs/usage.md#shared-scripts) |
| Explore traffic sources, devices and visitor journeys | [Visit analytics](docs/usage.md#visit-analytics) requires MySQL 8 and is off by default |
| Configure HTTPS, storage, backups and upgrades | [Deployment](docs/deployment.md) · [Security](SECURITY.md) |
| Modify the console, server or CLI | [Architecture](docs/architecture.md) · [Report an issue](https://github.com/yuxino/Hachime/issues) |

After a change, run `npm run build` and `npm run test:smoke` from the root. The smoke test uses a disposable instance to check setup, two releases, rollback, deep links and offline behavior. Run `npm test` for the component suites.
