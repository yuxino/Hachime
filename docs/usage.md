# User guide

[简体中文](usage.zh-CN.md) · **English**

For a first deployment, follow the [quick start](../README.en.md#quick-start). This guide uses the same `demo-site` project. See [Deployment](deployment.md) for upgrades and HTTPS.

## Core concepts

| Concept | Meaning |
| --- | --- |
| Project | One published site identified by its project name. Use lowercase letters, digits and hyphens, starting with a letter or digit, up to 63 characters (for example `demo-site`). |
| Version | Each reservation takes a version number, even if the deploy fails. Switching versions leaves the files intact. |
| Live version | The version served on the project's primary domain. A normal deploy activates the new version when it completes. |
| Preview URL | With a release root domain configured, each version can be viewed at `<project>-v<version>.<root domain>`, for example `demo-site-v3.example.com`. |
| Access policy | The same `public`, `passcode` or `offline` policy applies to live and preview URLs. |

## Publish and update

### Publish from the browser

Save both tokens after setup. The console keeps the admin token in session storage and asks separately for the release token when uploading. This works without a GitHub integration.

1. Choose **发布站点** (Publish site) on an empty workspace, **新建项目 → 上传目录** (New project → Upload folder) for additional projects or **发布新版本** (Publish new version) inside an existing project.
2. Enter a project name and select only the public output folder. The default entry is `index.html`. Local disk uploads allow 50 MiB per file. The uploader skips `node_modules` and hidden files except `.well-known`. Hachime reserves the root `meta.json` for its manifest.
3. Enter the release token and publish. If the final response is lost, choose **重新确认版本** to confirm the same version without uploading again.
4. Inspect the files and preview. Immediate mode switches the live version automatically. Staged builds require activation. The passcode protects gateway requests. See [Security](../SECURITY.md) for the separate storage boundary.

With a blank root domain and an HTTP console on `localhost` or `127.0.0.1`, browsers supporting `*.localhost` can open `http://demo-site.localhost:2003` and `http://demo-site-v1.localhost:2003`. Configure real domains and HTTPS for external access.

![Release timeline and version previews](images/versions.png)

### Preview before going live

Hachime records the policy when it reserves a version. Changing the policy leaves in-progress builds on their original setting.

| Policy | After upload | Useful for |
| --- | --- | --- |
| Immediate (`immediate`) | The new release goes live | Personal sites and documentation |
| Staged (`stage`) | The preview becomes available and the live version stays in place | Reviews and targeted rollouts |

Choose **开启候选发布** (Enable staged releases) in the project's rollout settings and confirm. **This change is permanent.** For subsequent releases, check the version preview, refresh a deep link and inspect static assets before activation. Activate a version to switch all traffic. To test with a subset of visitors, select a candidate and define rules by path, domain, query parameter, cookie, request header, device class or IP range. Enabling staged releases alone keeps traffic on the live version.

### Sign in with the CLI

The standalone CLI requires Node.js 20 or later. For the implementation matching this source tree, run `npm ci` and `npm run build` in the repository root, then sign in.

```bash
node packages/cli/dist/cli.js login --api http://localhost:2003/api/v1
```

Enter the release token, then the admin token if you need project management. This build hides token input and stores settings in `~/.hachime/config.json`. Saved credentials apply to the matching API address. Log in again when switching instances. Keep credentials and the configuration file out of scripts, shell history and Git.

For the separately published version, run `npm install -g hachime` and `hachime login`. Features may differ between npm and this source tree. The examples use `hachime` as shorthand. To run the source build from your site directory, substitute `node /absolute/path/to/Hachime/packages/cli/dist/cli.js`.

### Deploy a build

In your frontend repository, build as usual and upload the output directory.

```bash
npm run build
hachime deploy dist --project demo-site
```

- `--project` sets the project name explicitly. Use it in scripts and CI. Without it, the CLI checks `.hachime.json`, GitLab’s `CI_PROJECT_PATH` or GitHub’s `GITHUB_REPOSITORY`, the `package.json` name and finally the current directory name.
- `--dir` selects another artifact directory, or pass it positionally with `hachime deploy out --project demo-site`. With no path, the CLI prefers `dist/`. If a project has a build script and no `dist/`, it stops. Plain static sites without a build script may use the current directory when it contains `index.html`.
- The artifact must contain an entry document (`index.html` by default). Use `--no-index-check` only when you have arranged a different entry setup.
- Deploy only needs the Release Token. `ls`, `versions`, `rollback`, `pass` and `rm` need the Admin Token.

If the build needs the final public URL at build time, reserve the version first and let the CLI run your build with it.

```bash
hachime deploy --build --project demo-site --dir dist
```

The CLI runs `npm run build` with `BUILD_VERSION`, `RELEASE_PROJECT` and `BUILD_PUBLIC_BASE_URL`. With `--build`, the default output directory is `dist/`. For a build that writes to `out/`, specify `--dir out`.

### Activate, roll back and remove

Check the current version and the intended preview before switching.

```bash
hachime ls
hachime versions demo-site
```

With the matching CLI and server from this source tree, `hachime rollback demo-site` selects the most recently active alternative. If v1 was live, v2 is live now and v3 is a new preview, rollback selects v1. For older servers without this endpoint, verify the version and specify it explicitly with `hachime rollback demo-site 1`. An explicit version can also activate a staged build that has never been live. Refresh history if the live build changed during rollback. Specify the target explicitly if activation times are tied. A full switch ends the active rollout.

**Deletion is permanent.** `hachime rm demo-site` removes a project and its artifacts. Interactive use requires the project name to confirm. Non-interactive use requires `--force`. To pause access, use `hachime pass demo-site offline`.

### Recover an interrupted release

| Symptom | Next step |
| --- | --- |
| The console is unlocked but uploads reject the token | Use the release token for uploads. The admin token unlocks the console. |
| Browser lost the reservation response | Retry in the same dialog with the original project and selected folder to reuse the reservation key. |
| Browser upload completed but confirmation timed out | Choose **重新确认版本** (Confirm again) or inspect the version status in the same dialog. If you closed it, check the timeline first. |
| The source CLI cannot confirm the release | Keep `.release-build.json` in the working directory. Run the same `deploy` command there against the same instance and project. A pending final confirmation retries only the finalize step. |
| The CLI uploads successfully but browser uploads fail | Inspect the failing `PUT`, [bucket CORS](deployment.md#object-storage) and proxy upload limits. |
| Upload succeeded but the old version is live | Check staged mode and rollout rules. Compare live and preview addresses before investigating proxy caches. |

## Site routing

Projects use `history` routing by default for single-page apps using the History API. Non-asset paths fall back to the entry HTML. Choose `hash` for hash-routed apps or `static` for ordinary multi-file sites. The entry file defaults to `index.html`. If assets live outside the usual directories such as `assets/` and `static/`, add their directories or prefixes to the asset-prefix setting so they are not handled as client-side routes.

These options live in a project's runtime settings and take effect immediately without uploading a new release. Configure them in the console. The entry fallback skips paths that are clearly asset requests.

## Domains and HTTPS

For a local installation on the default port with no root domain configured, test host routing from the gateway machine. This example assumes `demo-site` already has a v1.

```bash
curl -i -H 'Host: demo-site.localhost:2003' http://127.0.0.1:2003/
curl -i -H 'Host: demo-site-v1.localhost:2003' http://127.0.0.1:2003/
```

If both commands work but the browser fails, check how the browser or proxy resolves `*.localhost`. A browser treats `localhost` as its own machine. Configure a real domain for remote access.

For a release root of `example.com` and console at `hachime.example.com`, Hachime derives two kinds of hostnames.

```text
demo-site.example.com      -> the live version of demo-site
demo-site-v3.example.com   -> the v3 preview of demo-site
```

Point `hachime.example.com` and `*.example.com` at a reverse proxy. The proxy terminates HTTPS and forwards the original `Host` header to Hachime. The same root can also be set through `RELEASE_ROOT_DOMAIN`. Hachime does not manage DNS records or obtain TLS certificates for you.

To use another domain, add a custom domain binding in the project's domain settings and route that hostname to the same proxy. Each custom domain needs a valid certificate, and the proxy must preserve `Host` so Hachime can identify the project or version. See [Deployment](deployment.md#https-and-wildcard-domains) for proxy requirements and examples.

## Passcode gate

Hachime uses one shared site passcode across protected projects. Enable the gate and set the passcode on the server first, then change a project's policy.

```bash
hachime pass demo-site on        # require the passcode
hachime pass demo-site off       # make public
hachime pass demo-site offline   # return 503
```

`deploy --pass` requires both tokens. The CLI applies `on` or `offline` after upload and before confirming the version. It applies `off` after confirmation. The policy affects the live release and all previews, even when staging a build. Requests for protected pages and resources through Hachime receive `401` until verification succeeds. The `auth` and `404` projects are always excluded.

This gate is a simple restriction for demos and internal previews, not a user-account system or per-user authorization. **It does not change the ACL of an object storage bucket, CDN or public storage URL.** Anyone who knows the underlying artifact URL can bypass the gateway. Keep sensitive data in an authenticated backend, or arrange private origins and signed access separately.

### Custom gate page

To replace the built-in monochrome gate, deploy a project named `auth`. When a request for a passcode-protected project has not been verified, Hachime returns `401` using the HTML of the `auth` project and injects two meta tags into `<head>`.

- `mofu:authGate` is always `true`.
- `mofu:authRedirect` contains the full URL originally requested by the visitor.

The page submits the passcode to the same-origin endpoint `POST /api/v1/auth/verify` with JSON `{ "password": "...", "redirect": "..." }`. On success, `data.granted` is `true`. Because the HTML is rendered under the protected site's domain, use inline scripts and styles or absolute asset URLs pointing to the `auth` project's own domain. The form below illustrates the verification request.

```html
<form id="gate">
  <input id="password" type="password" autocomplete="current-password" required>
  <button type="submit">Continue</button>
  <p id="message" role="status"></p>
</form>
<script>
  const form = document.getElementById('gate');
  const message = document.getElementById('message');
  const fromMeta = document.querySelector('meta[name="mofu:authRedirect"]')?.content;
  const target = fromMeta || window.location.href;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const response = await fetch('/api/v1/auth/verify', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        password: document.getElementById('password').value,
        redirect: target,
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.data?.granted !== true) {
      message.textContent = result?.message || 'Verification failed. Try again.';
      return;
    }
    window.location.replace(target);
  });
</script>
```

This is only the interaction contract. Production pages should add their own styling, keyboard accessibility and submit-state handling.

## Shared scripts

Create a script on the console's **Scripts** page. It starts disabled. Choose the projects that should use it and optionally override the injection position and parameter values.

- Positions are `head-start`, `head-end`, `body-start` and `body-end`. The default is the end of `head`.
- Script content can reference `{{variable}}` placeholders. Each project supplies its own values. Variable names contain letters, digits and underscores and cannot start with a digit.
- Editing the shared script affects every project using it. Per-project on/off state, position and values override the defaults and take effect immediately.
- Scripts are inserted into HTML served by Hachime. Third-party code from the library runs with your site's browser privileges. Enable only scripts you trust.

[`version-update.html`](../apps/server/scripts/library/version-update.html) is an optional example that notices when the live version changes and asks visitors to refresh. It is not installed or enabled automatically. Add it to the library and enable it where needed.

## Visit analytics

Analytics is off by default and requires **MySQL 8**. Build the server, then export the same `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` as the instance and run the explicit migration from `apps/server`.

```bash
cd apps/server
npm run build
npm run migrate:analytics          # create or incrementally upgrade analytics tables
npm run migrate:analytics:check    # verify the schema without changing it
```

With the bundled MySQL Compose file, run a one-off container from `deploy/`. Export `DB_PASSWORD` securely using the same application password as `MOFU_MYSQL_PASSWORD`. Replace `--apply` with `--check` to verify the schema.

```bash
docker compose -f docker-compose.mysql.yml run --rm \
  -e DB_HOST=mysql -e DB_PORT=3306 -e DB_USER=hachime \
  -e DB_PASSWORD -e DB_NAME=hachime \
  hachime node dist/scripts/migrate-analytics.js --apply
```

After migration succeeds, set `ANALYTICS_ENABLED=true` in the server's environment and restart. With bundled MySQL, add the variable to `services.hachime.environment` in `deploy/docker-compose.mysql.yml` and run `docker compose -f docker-compose.mysql.yml up -d hachime` from `deploy/`. Startup and readiness checks verify the analytics schema when collection is enabled. Back up existing data first, and do not enable the flag without running the migration.

When collection is enabled, Hachime adds the collector to eligible hosted HTML automatically. You do not need to rebuild
the sites. The dashboard displays dates in `Asia/Shanghai`. It uses anonymous browser identifiers scoped to the site,
respects `DNT` and `GPC`, and does not write identifiers for visitors who opt out. Bots, privacy settings, storage failures
and cached HTML affect the numbers, so page views and unique visitors are useful for observing trends, not for billing or
security auditing. For definitions, retention and optional geography lookups, see the
[analytics implementation notes](../apps/server/docs/analytics.md).

## Deploy from CI

### GitLab CI

The [GitLab CI template](../packages/cli/examples/gitlab-ci.yml) builds the protected default branch, transfers `dist/` to the deployment job and serializes releases. Merge these jobs into your existing pipeline if you have one. Replace both occurrences of `demo-site`. Use the CLI from this checkout to record GitLab metadata.

Run `npm ci` at the Hachime root. Then, in a site repository with a package lock, run the following commands, substituting your checkout path.

```sh
mkdir -p vendor
npm pack /path/to/Hachime/packages/cli --pack-destination "$PWD/vendor"
npm install --save-dev --save-exact ./vendor/hachime-*.tgz
cp -n node_modules/hachime/examples/gitlab-ci.yml .gitlab-ci.yml
```

Commit the tarball, package files and workflow. Set protected GitLab variables `HACHIME_API_BASE_URL` (including `/api/v1`) and `HACHIME_RELEASE_TOKEN` for the production environment. Mask the release token and disable variable expansion. Keep admin credentials out of CI. Your runner must be able to reach the gateway.

Open a release to follow its GitLab pipeline. Retrying a completed job in the same pipeline skips the upload. Start a new pipeline for changed output or a failed release.

### GitHub Actions and other runners

Run `npm install --save-dev --save-exact hachime` in the site repository and commit the lockfile. Set the repository variable `HACHIME_API_BASE_URL` and Actions secret `HACHIME_RELEASE_TOKEN`. Only the publish step needs the token.

```yaml
name: Deploy with Hachime

on:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
        with:
          node-version: '24'
      - run: npm ci
      - run: npm run build
      - name: Publish to Hachime
        run: npx --no-install hachime deploy dist --project demo-site
        env:
          HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}
          HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN }}
```

`HACHIME_API_BASE_URL` must include `/api/v1`, for example `https://hachime.example.com/api/v1`. CI only needs a Release Token. Keep the Admin Token for manual management. Pin the CLI and any GitHub Action to a reviewed version or commit for production workflows.

`hachime init` can generate a starter workflow in a local project with separate reserve, build and release steps, and add a `release` script to `package.json`. Review its server URL, secret names and `uses` path before committing. See the [CLI reference](../packages/cli/README.md) for flags, environment variables and split CI commands.
