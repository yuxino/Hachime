# User guide

[简体中文](usage.zh-CN.md) · **English**

This guide covers day-to-day use: publishing a site, switching releases, binding domains, protecting a site, adding scripts and enabling analytics. For runtime requirements, backups and HTTPS, see [Deployment](deployment.md). For an overview, start with the [English README](../README.en.md).

## Core concepts

| Concept | Meaning |
| --- | --- |
| Project | One published site identified by its project name. Use lowercase letters, digits and hyphens, starting with a letter or digit, up to 63 characters (for example `demo-site`). |
| Version | Every deploy creates an immutable version. Uploading a new version never modifies older files; switching changes which version the gateway serves. |
| Live version | The version served on the project's primary domain. A normal deploy activates the new version when it completes. |
| Preview URL | With a release root domain configured, each version can be viewed at `<project>-v<version>.<root domain>`, for example `demo-site-v3.example.com`. |
| Access policy | A project-level setting: `public`, `passcode` or `offline`. It applies to the whole project, not to individual versions. |

## Publish and update

### Sign in with the CLI

Finish server setup first and copy the release token and login command. The `hachime` CLI requires Node.js 20 or later:

```bash
npm install -g hachime
hachime login
```

Interactive mode prompts for the API URL and tokens. You can also pass them in one command. Management commands such as listing projects, rollback and passcode changes also need the Admin Token:

```bash
hachime login \
  --api https://hachime.example.com/api/v1 \
  --release-token <release-token> \
  --admin-token <admin-token>
```

The CLI saves this configuration in `~/.hachime/config.json`; keep it on your own machine or in a trusted CI environment. The API URL must include `/api/v1`. You can skip `login` and provide `HACHIME_API_BASE_URL`, `HACHIME_RELEASE_TOKEN` and `HACHIME_ADMIN_TOKEN` through the environment instead.

### Deploy a build

In your frontend repository, build as usual and upload the output directory:

```bash
npm run build
hachime deploy dist --project demo-site
```

- `--project` sets the project name explicitly. Use it in scripts and CI. Without it, the CLI checks `.hachime.json`, `GITHUB_REPOSITORY`, the `package.json` name and finally the current directory name.
- `--dir` selects another artifact directory, or pass it positionally: `hachime deploy out --project demo-site`. Without either, the CLI uses `dist/` or the current directory if it contains `index.html`.
- The artifact must contain an entry document (`index.html` by default). Use `--no-index-check` only when you have arranged a different entry setup.
- Deploy only needs the Release Token. `ls`, `versions`, `rollback`, `pass` and `rm` need the Admin Token.

If the build needs the final public URL at build time, reserve the version first and let the CLI run your build with it:

```bash
hachime deploy --build --project demo-site --dir dist
```

The CLI runs `npm run build` with `BUILD_VERSION`, `RELEASE_PROJECT` and `BUILD_PUBLIC_BASE_URL`. Sites using plain relative asset paths do not need `--build`.

### Activate, roll back and remove

```bash
hachime ls                         # projects, live versions and access states
hachime versions demo-site         # recent builds
hachime rollback demo-site 3       # activate version 3
hachime rollback demo-site         # pick an available non-live version
hachime rm demo-site               # confirm, then delete the project and its files
```

Rollback activates existing files; it does not re-upload or modify a version. Check a preview URL before switching. Removing a project is permanent and requires `--force` in a non-interactive terminal.

The console also supports conditional rollout of a candidate version by path, domain, query parameter, cookie, request header, device class or IP range. For a first deployment, version activation and rollback are all you need; use the project's rollout page when you want to expose a candidate to selected requests.

## Site routing

Projects use `history` routing by default for single-page apps using the History API: non-asset paths fall back to the entry HTML. Choose `hash` for hash-routed apps or `static` for ordinary multi-file sites. The entry file defaults to `index.html`. If assets live outside the usual directories such as `assets/` and `static/`, add their directories or prefixes to the asset-prefix setting so they are not handled as client-side routes.

These options live in a project's runtime settings and take effect immediately without uploading a new release. Configure them in the console. The entry fallback skips paths that are clearly asset requests.

## Domains and HTTPS

When setup or deployment sets a root domain such as `example.com`, Hachime derives hosts from project names. As in the deployment guide, this example puts the console at `hachime.example.com`:

```text
demo-site.example.com      -> the live version of demo-site
demo-site-v3.example.com   -> the v3 preview of demo-site
```

Point `hachime.example.com` and `*.example.com` at a reverse proxy. The proxy terminates HTTPS and forwards the original `Host` header to Hachime. The same root can also be set through `RELEASE_ROOT_DOMAIN`. Hachime does not manage DNS records or obtain TLS certificates for you.

To use another domain, add a custom domain binding in the project's domain settings and route that hostname to the same proxy. Each custom domain needs a valid certificate, and the proxy must preserve `Host` so Hachime can identify the project or version. See [Deployment](deployment.md#https-and-wildcard-domains) for proxy requirements and examples.

## Passcode gate

Hachime uses one shared site passcode across protected projects. Enable the gate and set the passcode on the server first, then change a project's policy:

```bash
hachime pass demo-site on        # require the passcode
hachime pass demo-site off       # make public
hachime pass demo-site offline   # return 503
```

You can also pass `--pass on|off|offline` to `hachime deploy` to update the policy after publishing; this needs the Admin Token. The policy is project-scoped and stays in force when you deploy a new version. The passcode is verified by the server. Requests for protected pages and resources through Hachime receive `401` until verification succeeds. The `auth` and `404` projects are excluded.

This gate is a simple restriction for demos and internal previews, not a user-account system or per-user authorization. **It does not change the ACL of an object storage bucket, CDN or public storage URL.** Anyone who knows the underlying artifact URL can bypass the gateway. Keep sensitive data in an authenticated backend, or arrange private origins and signed access separately.

### Custom gate page

To replace the built-in monochrome gate, deploy a project named `auth`. When a request for a passcode-protected project has not been verified, Hachime returns `401` using the HTML of the `auth` project and injects two meta tags into `<head>`:

- `mofu:authGate`: always `true`.
- `mofu:authRedirect`: the full URL originally requested by the visitor.

The page submits the passcode to the same-origin endpoint `POST /api/v1/auth/verify` with JSON `{ "password": "...", "redirect": "..." }`. On success, `data.granted` is `true`. Because the HTML is rendered under the protected site's domain, use inline scripts and styles or absolute asset URLs pointing to the `auth` project's own domain. A minimal working form looks like this:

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

Create a script on the console's **Scripts** page. It starts disabled; choose the projects that should use it and optionally override the injection position and parameter values:

- Positions are `head-start`, `head-end`, `body-start` and `body-end`; the default is the end of `head`.
- Script content can reference `{{variable}}` placeholders. Each project supplies its own values. Variable names contain letters, digits and underscores and cannot start with a digit.
- Editing the shared script affects every project using it. Per-project on/off state, position and values override the defaults and take effect immediately.
- Scripts are inserted into HTML served by Hachime. Third-party code from the library runs with your site's browser privileges; enable only scripts you trust.

[`version-update.html`](../apps/server/scripts/library/version-update.html) is an optional example: it notices when the live version changes and asks visitors to refresh. It is not installed or enabled automatically. Add it to the library and enable it where needed.

## Visit analytics

Analytics is off by default and requires **MySQL 8**. Build the server, then export the same `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` as the instance and run the explicit migration from `apps/server`:

```bash
cd apps/server
npm run build
npm run migrate:analytics          # create or incrementally upgrade analytics tables
npm run migrate:analytics:check    # verify the schema without changing it
```

If you use Docker from the `deploy/` source directory and have no local Node.js setup, run the same migration in a one-off container (replace `--apply` with `--check` to verify the schema):

```bash
docker compose -f docker-compose.mysql.yml run --rm \
  -e DB_HOST=mysql -e DB_PORT=3306 -e DB_USER=hachime \
  -e DB_PASSWORD='<database-password>' -e DB_NAME=hachime \
  hachime node dist/scripts/migrate-analytics.js --apply
```

After migration succeeds, set `ANALYTICS_ENABLED=true` in the server's environment and restart. With Docker, add it to `environment` in `deploy/docker-compose.yml`, then rebuild and start the container. Startup and readiness checks verify the analytics schema when collection is enabled. Back up existing data first, and do not enable the flag without running the migration.

When collection is enabled, Hachime adds the collector to eligible hosted HTML automatically; you do not need to rebuild
the sites. The dashboard displays dates in `Asia/Shanghai`. It uses anonymous browser identifiers scoped to the site,
respects `DNT` and `GPC`, and does not write identifiers for visitors who opt out. Bots, privacy settings, storage failures
and cached HTML affect the numbers, so page views and unique visitors are useful for observing trends, not for billing or
security auditing. For definitions, retention and optional geography lookups, see the
[analytics implementation notes](../apps/server/docs/analytics.md).

## Deploy from CI

The simplest workflow runs the same CLI after building. Store the server URL as a repository variable and the release token as an Actions secret:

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
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm ci
      - run: npm run build
      - name: Publish to Hachime
        run: npx --yes hachime deploy dist --project demo-site
        env:
          HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}
          HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN }}
```

`HACHIME_API_BASE_URL` must include `/api/v1`, for example `https://hachime.example.com/api/v1`. CI only needs a Release Token. Keep the Admin Token for manual management. Pin the CLI and any GitHub Action to a reviewed version or commit for production workflows.

`hachime init` can generate a starter workflow in a local project with separate reserve, build and release steps, and add a `release` script to `package.json`. Review its server URL, secret names and `uses` path before committing. See the [CLI reference](../packages/cli/README.md) for flags, environment variables and split CI commands.
