# User guide

[简体中文](usage.zh-CN.md) · **English**

For a first deployment, follow the [quick start](../README.md#quick-start). This guide uses the same `demo-site` project. See [Deployment](deployment.md) for upgrades and HTTPS.

## Core concepts

| Concept | Meaning |
| --- | --- |
| Project | One published site identified by its project name. Use lowercase letters, digits and hyphens, starting with a letter or digit, up to 63 characters (for example `demo-site`). |
| Version | Identify a build by tag, short commit and time. Use its random `pv-` identifier to distinguish repeated builds. Switching versions leaves files intact. |
| Live version | The version served on the project's primary domain. A normal deploy activates the new version when it completes. |
| Preview URL | Open a [private preview](previews.md) from history. The `pv-` label and 24 hexadecimal digits identify one build. The hostname grants no access. |
| Access policy | Choose public, passcode or offline. Private previews and [environments](environments.md) also require an access grant. |

## Publish and update

### Publish from the browser

Save both tokens after setup. The console keeps the admin token in session storage and asks separately for the release token when uploading. This works without a GitHub integration.

1. Choose **Upload build folder** (**Deploy site** in 0.2.1) on an empty workspace, **New project → Upload folder** for additional projects or **Deploy version** inside an existing project.
2. Enter a project name and select only the public output folder. The default entry is `index.html`. Local disk uploads allow 50 MiB per file. The uploader skips `node_modules` and hidden files except `.well-known`. Hachime reserves the root `meta.json` for its manifest.
3. Review the entry file warnings and deployment target. For a [one-off preview](#preview-just-this-build), select **Preview only this time**. Enter the deploy key and submit. If the final response is lost, choose **Check version again** to confirm the same version without uploading again.
4. Inspect the files and preview. Immediate mode switches the live version automatically. Staged builds require activation. The passcode protects gateway requests. See [Security](../SECURITY.md) for the separate storage boundary.

With a blank root domain and an HTTP console on `localhost` or `127.0.0.1`, browsers supporting `*.localhost` can open `http://demo-site.localhost:2003`. Use the console to open a [private preview](previews.md) of a specific build. Configure real domains and HTTPS for team access.

![Release timeline and version previews](images/versions-en.png)

### Check the entry file before upload

The browser reads the entry HTML locally up to 256 KiB. It compares script, stylesheet and module preload paths with the upload list without running the page or fetching its resources. An empty entry blocks upload. Other warnings let you decide.

| Warning | What to check |
| --- | --- |
| The entry references `/repo/assets/app.js` but the file is at `/assets/app.js` | Check the public base path. Vite usually uses `base: '/'` for sites at the domain root. |
| The entry still loads `src/main.tsx` | Run the project's build command and select its output folder. |
| A nested route might miss `./assets/app.js` | Reload `/notes/42` in the preview. With history routing the browser may request `/notes/assets/app.js`. |

The check covers common local references in the entry file and shows up to five findings. Verify external resources, dynamic imports, URLs inside CSS and runtime behavior in a preview. The CLI skips this browser check.

### Preview just this build

One-off previews are available from v0.2.6, including for the first build. Use the console and CLI from the [same release](https://github.com/yuxino/Hachime/releases) as the gateway. A new CLI stops before uploading if the gateway lacks preview support.

1. Select **Preview only this time** and **Create preview**, or run `hachime deploy dist --project demo-site --preview`. Projects that already stage every build use **Upload candidate**.
2. Choose **Preview this version** on the result screen. Administrators can use the adjacent share button to create or revoke a [24-hour link](previews.md). The CLI prints an identifier and URL. The URL alone grants no access.
3. Choose **View version**, compare the live and target builds, check any rollout and choose **Promote**. Promotion reuses the uploaded files. If the live version or rollout changes during confirmation, the console asks you to review again.

The preview leaves current traffic, rollout rules and future deployments alone. New projects have no live content until activation. Builds remain in history and use storage after links expire. Passcodes, organization sign-in and offline policies still apply. Public buckets or CDN URLs may expose files directly.

### Preview before going live

Ordinary uploads use the project policy at reservation time. Change that policy to review every future build.

| Policy | After upload | Useful for |
| --- | --- | --- |
| Immediate (`immediate`) | The new release goes live | Personal sites and documentation |
| Staged (`stage`) | The preview becomes available and the live version stays in place | Reviews and targeted rollouts |

Choose **Enable staged releases** in the project's rollout settings and confirm. **This change is permanent.** For subsequent releases, check the version preview, refresh a deep link and inspect static assets before activation. Activate a version to switch all traffic. To test with a subset of visitors, select a candidate and define rules by path, domain, query parameter, cookie, request header, device class, IP range or traffic percentage. Enabling staged releases alone keeps traffic on the live version.

### Try a rollout link

1. Start with a working live release. Enable staging under **Conditional rollout** and upload a visibly different build. Check the entry page, deep links and assets at its fixed preview URL.
2. Select the candidate and add the **Preview link ?preview=yes** rule with the candidate as its target. Save the settings. Starting traffic is a separate action.
3. Use HTTPS with cookies enabled. Check that neither build has an active service worker, purge old shared caches and verify that the proxy and CDN honor `private, no-store`. Use an Admin Token of at least 32 characters. The gateway uses it to sign rollout cookies and falls back to stable if signing fails.
4. Confirm the cache check and start the rollout. Replace the hostname below and open the two project URLs in independent browser sessions. With only this rule, the first should get the candidate and the second should get the stable release.

```text
https://demo-site.example.com/?preview=yes
https://demo-site.example.com/
```

**Rules route traffic. They cannot enforce access control.** Anyone with the link can trigger the query rule. Fixed version previews bypass traffic selection.

### Roll out by percentage

Start with a live release and a candidate in a separate test project. Check HTTPS, cookies and caching as described above. Skip the preview link rule if you only need a percentage rollout.

1. Under **Percentage rollout**, select the candidate, choose **10%** and click **Start percentage rollout**.
2. Review both versions and the traffic change. Complete the cache check and choose **Apply percentage**. Moving the slider alone leaves traffic unchanged.
3. To expand the rollout, choose a new target and select **Update percentage**. To return all traffic to the live version, choose **Stop rollout · 0%** and confirm.

If you already use advanced rules such as a query parameter, pause first and review the conditions in the advanced editor. **Random 10%** is a preset in that editor. Saving changes during an active rollout affects traffic immediately. Percentages must be integers from 1 to 100.

- Enabled groups run in order. The first matching group chooses stable or candidate. Unmatched visits get stable. Within a group, **Match all** requires every condition, while **Match any** requires just one.
- To reach a sample of mobile visitors, put mobile device and 10% in the same candidate group with **Match all**. Two separate candidate groups would include more people.
- The gateway randomly assigns each browser a number from 0 to 99. At 10%, numbers 0 through 9 match. At 20%, numbers 0 through 19 match. With the same build pair, other conditions and a valid cookie, the first 10% stay in the cohort. Percentage conditions use the same number, so their percentages do not add up.
- The signed, host-only `__Host-mofu_rollout` cookie uses `Secure`, `HttpOnly`, `SameSite=Lax` and `Path=/`. Each signature lasts 12 hours. The browser session may end sooner. Clearing cookies, changing hostnames or changing the stable and candidate build pair can reassign the browser. The gateway checks all rules on each document navigation. Resource requests use the valid cookie to follow the selected build.

The percentage is a sampling threshold. Actual page views depend on sample size, repeat visits, other filters and browser settings. At 100% earlier rules still apply. Promotion remains a separate action.

### Check the split

Open the project domain in a browser. Check the HTML response's `X-Release-Version` header and the page's `meta[name="mofu:rolloutVariant"]`. Expect `stable` or `candidate`. A fixed preview shows `preview`. Inspect scripts, styles and images for mismatched versions. Refreshing the same browser repeatedly does not produce independent samples.

Only `GET` requests recognized as top-level document navigations trigger rule evaluation. `HEAD` requests, bots, `/robots.txt` and sitemap requests skip traffic selection. A simple `curl -I` cannot reproduce browser navigation.

Administrators can send this JSON to `POST /api/v1/releases/projects/demo-site/rollout-policy/evaluate` with `Authorization: Bearer <Admin Token>`. It evaluates saved, enabled rules without changing a browser's assignment. Set credentials in a trusted API client and keep them out of public scripts.

```json
{ "bucket": 9, "device": "mobile", "path": "/" }
```

With only the mobile 10% rule above, expect `data.action` to be `candidate`. Change `bucket` to `10` or the device to `desktop` and expect `stable`. Also check `data.version` and `data.matchedRuleId`. Without a bucket, percentage conditions do not match.

### Compare and release

[Visit analytics](usage.md#visit-analytics) requires MySQL 8. Rollout quality reports use UTC dates and compare the selected versions by the stable or candidate group recorded at visit time. Hachime excludes new visits to fixed previews and private environments. Production rollouts still count when collection is enabled. The JS error rate counts occurrences per 100 page views. Test critical paths directly when samples are small, collection is blocked or data is missing.

- **Pause** sends new visits to stable and keeps the candidate and rules.
- **End** keeps the current live version. The candidate stays in history. End the active rollout before changing candidates.
- **Promote** activates the candidate for everyone and ends the rollout. If a regression appears, [roll back](usage.md#activate-roll-back-and-remove).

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
npm run build &&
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

The CLI runs `npm run build` with `BUILD_VERSION`, `RELEASE_PROJECT` and `BUILD_PUBLIC_BASE_URL`. With `--build`, the default output directory is `dist/`. For a build that writes to `out/`, specify `--dir out`. The child process receives runtime essentials, common public settings such as `VITE_*` and `NEXT_PUBLIC_*`, and those three build values. Names suggesting credentials are filtered. For other settings, build separately, then run `hachime deploy dist --project demo-site`. Only build trusted code. Scripts retain access to local files readable by the same user.

### Activate, roll back and remove

Check the target using its [private preview](previews.md). `versions` shows the last 20 builds and marks the live release with `*`. Tags and short commits are display labels. Copy the `pv-` selector when switching.

```bash
hachime ls
hachime versions demo-site
```

`hachime rollback demo-site` selects the previous activation, skipping untested uploads. Check the live marker afterwards. Running it twice can bring the original release back.

To choose a specific build, replace the selector in `hachime rollback demo-site pv-38c0187a4d`. This can activate a candidate that has never been live. The CLI checks the full history and stops on an ambiguous prefix. In that case, use the complete `pv-` label with 24 hexadecimal digits from the preview hostname. Older gateways still accept `hachime rollback demo-site v3`. Refresh history if the live state changes. A full switch ends the rollout.

**Deletion is permanent.** `hachime rm demo-site` removes a project and its artifacts. Interactive use requires the project name to confirm. Non-interactive use requires `--force`. To pause access, use `hachime pass demo-site offline`.

Deletion takes the site offline before removing its files. If cleanup stops, the project stays in **Cleanup pending**. Check storage permissions, then select **Resume cleanup** or repeat the delete command for the same project. Only a backup can restore removed files. Deleting a configured GitHub repository requires an explicit choice and runs separately. Check GitHub directly if the outcome is uncertain.

### Recover an interrupted release

| Symptom | Next step |
| --- | --- |
| The console is unlocked but uploads reject the token | Use the release token for uploads. The admin token unlocks the console. |
| Browser lost the reservation response | Retry in the same dialog with the original project and selected folder to reuse the reservation key. |
| Browser upload completed but confirmation timed out | Choose **Check version again** or inspect the version status in the same dialog. If you closed it, check the timeline first. |
| The source CLI cannot confirm the release | Keep `.release-build.json` in the working directory. Run the same `deploy` command there against the same instance and project. A pending final confirmation retries only the finalize step. |
| The CLI uploads successfully but browser uploads fail | Inspect the failing `PUT`, [bucket CORS](deployment.md#object-storage) and proxy upload limits. |
| A release, rollout or rollback reports an incomplete build | The live pointer is unchanged. Check the entry file, file count and manifest. New clients require `meta.json`. Older builds without a manifest can only be checked against the information available. Upload a complete build and leave live files intact. |
| Object copy stopped | Check permissions on both prefixes and conditional copy support, then retry confirmation of the same version. |
| Upload succeeded but the old version is live | Check staged mode and rollout rules. Compare live and preview addresses before investigating proxy caches. |

## Site routing

Projects use `history` routing by default for single-page apps using the History API. Non-asset paths fall back to the entry HTML. Choose `hash` for hash-routed apps or `static` for ordinary multi-file sites. The entry file defaults to `index.html`. If assets live outside the usual directories such as `assets/` and `static/`, add their directories or prefixes to the asset-prefix setting so they are not handled as client-side routes.

These options live in a project's runtime settings and take effect immediately without uploading a new release. Configure them in the console. The entry fallback skips paths that are clearly asset requests.

### WebM video and audio

Use `.webm` for video (`video/webm`) and `.weba` for audio only (`audio/webm`). The CLI and local storage use the extension without inspecting tracks. Browser uploads and object storage retain explicit media types such as `audio/webm`.

Previews and live sites keep their usual access checks. The gateway serves a single byte range with `206` and returns `416` for an unsatisfiable range. Object storage must support Range on the original bytes. If it ignores Range or compresses the object, the browser receives the full file.

## Domains and HTTPS

For local setup on the default port with a blank root domain, test a published project from the gateway machine.

```bash
curl -i -H 'Host: demo-site.localhost:2003' http://127.0.0.1:2003/
```

If this works but the browser fails, check how your browser or proxy resolves `*.localhost`. It points at the browser’s own machine. Open previews from the console. Direct requests to a private preview without a grant return `404`.

For a release root of `example.com` and console at `hachime.example.com`, Hachime derives two kinds of hostnames.

```text
demo-site.example.com      -> the live version of demo-site
pv-38c0187a4ddbaf23e8fb0ec1.example.com   -> fixed preview requiring a grant
```

Point `hachime.example.com` and `*.example.com` at a reverse proxy. The proxy terminates HTTPS and forwards the original `Host` header to Hachime. The same root can also be set through `RELEASE_ROOT_DOMAIN`. Hachime does not manage DNS records or obtain TLS certificates for you.

To use another domain, add a custom domain binding in the project's domain settings and route that hostname to the same proxy. Each custom domain needs a valid certificate, and the proxy must preserve `Host` so Hachime can identify the project or version. See [Deployment](deployment.md#https-and-wildcard-domains) for proxy requirements and examples.

## Passcode gate

Hachime uses one shared site passcode across protected projects. Enable the gate and set the passcode on the server first, then change a project's policy.

```bash
hachime pass demo-site on        # require the passcode
hachime pass demo-site off       # remove the project passcode
hachime pass demo-site offline   # return 503
```

`deploy --pass` requires both tokens. The CLI applies `on` or `offline` after upload and before confirming the version. It applies `off` only after activation, when the gateway supports the version guard and confirms this build is still live. For a staged upload, check the policy in the console. The policy affects the live release and all previews, even when staging a build. Preview authorization comes first. The passcode gate then returns `401` until verification succeeds. The `auth` and `404` projects are always excluded.

This gate is a simple restriction for demos and internal previews, not a user-account system or per-user authorization. **It does not change the ACL of an object storage bucket, CDN or public storage URL.** Anyone who knows the underlying artifact URL can bypass the gateway. Keep sensitive data in an authenticated backend, or arrange private origins and signed access separately.

### Custom gate page

To change the theme, logo or bilingual text, open [Sign-in design](access.md). It also covers OpenID Connect. Existing sites can keep their `auth` project as a fallback for the passcode page. Without a per-project override, Hachime can serve its HTML with `401` and add two meta tags inside `<head>`.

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

Create a script on the console's **Scripts** page. It starts disabled. In v0.2.10, [Project scope](scripts.md#set-the-scope) shows whether each project or environment follows the shared default or has its own switch. Open **Parameters** on a row to load values for that target only.

- Positions are `head-start`, `head-end`, `body-start` and `body-end`. The default is the end of `head`.
- Script content can reference `{{variable}}` placeholders. Each project supplies its own values. Variable names contain letters, digits and underscores and cannot start with a digit.
- Editing the shared script affects every project using it. Per-project on/off state, position and values override the defaults and take effect immediately.
- Scripts are inserted into HTML served by Hachime. Third-party code from the library runs with your site's browser privileges. Enable only scripts you trust.

Follow [Page scripts](scripts.md) to add a test marker, configure a release notice or write your own help panel.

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

Hachime adds the collector to eligible hosted HTML automatically. No site rebuild is needed. The collector uses site-scoped browser identifiers, respects `DNT` and `GPC`, and skips identifiers for visitors who opt out. Use page views and unique visitors to track trends. Bots, privacy settings, storage restrictions and cached HTML can affect both counts.

Link to `/downloads?utm_source=newsletter` in an email. Once you have clicks, select **Download link clicks** in **Traffic sources**. Look for `newsletter` under **Actions by campaign source**. One visit can generate several clicks, and a click cannot confirm installation. People can forward a tagged link, so the referring site may still be unknown. The source and tag tables can count the same click. Keep their totals separate.

Under **Network organization**, choose **View locations** to see which visits with an unidentified network still have location data. IP locations estimate where traffic exits a network. They cannot identify the visitor’s ISP.

The overview and action details use Beijing time. In-app counts in action details exclude identified bots. Page view and action totals still include automated traffic. Acquisition, quality and release comparisons use UTC days. Historical daily reports retain their original classifications. See the [analytics implementation notes](../apps/server/docs/analytics.md) for definitions and retention.

## Deploy from CI

### GitLab CI

The [GitLab CI template](../packages/cli/examples/gitlab-ci.yml) builds the protected default branch, transfers `dist/` to the deployment job and serializes releases. Merge these jobs into your existing pipeline if you have one. Replace both occurrences of `demo-site`. Use the CLI from this checkout to record GitLab metadata.

Run `npm ci` at the Hachime root. Then, in a site repository with a package lock, run the following commands, substituting your checkout path. Keep only the matching Hachime tarball in `vendor/`.

```sh
mkdir -p vendor &&
npm pack /path/to/Hachime/packages/cli --pack-destination "$PWD/vendor" &&
npm install --ignore-scripts --save-dev --save-exact ./vendor/hachime-*.tgz &&
cp -n node_modules/hachime/examples/gitlab-ci.yml .gitlab-ci.yml
```

Commit the tarball, package files and workflow. Set protected GitLab variables `HACHIME_API_BASE_URL` (including `/api/v1`) and `HACHIME_RELEASE_TOKEN` for the production environment. Mask the release token and disable variable expansion. Keep admin credentials out of CI. Your runner must be able to reach the gateway.

Open a release to follow its GitLab pipeline. Retrying a completed job in the same pipeline skips the upload. Start a new pipeline for changed output or a failed release.

### GitHub Actions and other runners

Run `npm ci` at the root of the Hachime checkout matching your gateway. In the site repository, replace the path below and pin that CLI as a development dependency. Keep only the matching Hachime tarball in `vendor/`.

```sh
mkdir -p vendor &&
npm pack /path/to/Hachime/packages/cli --pack-destination "$PWD/vendor" &&
npm install --ignore-scripts --save-dev --save-exact ./vendor/hachime-*.tgz
```

Commit the tarball, package manifest and lockfile. Protect `main` and review scripts and dependencies. Set repository variable `HACHIME_API_BASE_URL` to your HTTPS API URL and Actions secret `HACHIME_RELEASE_TOKEN` to the release key. Replace `demo-site` with your project and expose the key only in the final step.

```yaml
name: Deploy with Hachime

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: hachime-release-${{ github.repository }}
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
        with:
          node-version: '24'
      - run: npm ci --include=dev
      - run: npm run build
      - name: Publish to Hachime
        run: |
          case "$HACHIME_API_BASE_URL" in
            https://*/api/v1) ;;
            *) echo "Set the production HTTPS API URL ending in /api/v1."; exit 1 ;;
          esac
          test -n "$HACHIME_RELEASE_TOKEN" || { echo "Missing release token."; exit 1; }
          test -f dist/index.html
          ./node_modules/.bin/hachime deploy dist --project demo-site --api "$HACHIME_API_BASE_URL"
        env:
          HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}
          HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN }}
```

`HACHIME_API_BASE_URL` must include `/api/v1`, for example `https://hachime.example.com/api/v1`. CI only needs a Release Token. Keep the Admin Token for manual management. Pin the CLI and any GitHub Action to a reviewed version or commit for production workflows.

If publication times out, check the project, commit and live build in the console first. Rerunning a GitHub job can create another build. A staged upload still requires manual activation.

**If the build needs a reserved version or asset URL**, install the matching CLI as shown above and generate the workflow below. Use one workflow per site to avoid duplicate releases.

```sh
npx --no-install hachime init --project demo-site --dir dist
```

Review `.github/workflows/hachime-release.yml` and the `release` script in `package.json`. The explicit project name applies to reservation, upload, failure handling and the generated local script. Without it, the workflow uses the GitHub repository name while local deployment may use a different name from the project configuration. Check the target of any existing script you keep.

The template runs only on `main` in a non-fork repository. The runner needs Node.js 20 or newer for reservation. The project build defaults to Node.js 22. Set repository variable `HACHIME_BUILD_NODE_VERSION` to select a different version, at least 20. Provide `package-lock.json` and an `npm run build` script. The build receives `BUILD_VERSION`, `RELEASE_PROJECT` and `BUILD_PUBLIC_BASE_URL`. Check for `index.html` in the output. The CLI skips symlinks and hidden paths except `.well-known`.

Only reservation, release and failure handling receive the Release Token. All steps share a runner. Protect `main` and review workflow changes, full Action commit hashes, build scripts and dependencies. Keep `.release-build.json` out of version control and leave it untouched. A changed reservation stops both upload and failure reporting. After a timeout, interruption or cancellation, check the original commit and build in the console. See the [CLI reference](../packages/cli/README.md) for more commands.
