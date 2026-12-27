# Page scripts

[简体中文](scripts.zh-CN.md) · **English**

## How page scripts run

Hachime extends the pages you host through the **Scripts** library. The console has no separate Page plugin installer, package registry or sandbox. You supply trusted JavaScript, choose the projects that receive it and control where it runs.

1. An administrator saves a shared definition. New scripts start disabled. Changes to the saved definition reach every project using it. An unsaved editor draft stays out of the response.
2. For a hosted HTML request, the gateway selects the version, resolves project overrides and substitutes variables. It inserts the script into that response. The build files stay untouched.
3. The visitor's browser executes the script with the site's privileges. Existing tabs keep running the code they loaded. An SPA route change alone does not inject it again.

Project settings cover the live site, rollout candidate and fixed previews. They do not add scripts to other websites, pages served directly from object storage, or standalone JS and CSS files. Use a dedicated test project before changing a shared script.

Enable a shared script such as vConsole only if live visitors need it. For a single preview, use [mobile debugging](previews.md#mobile-debugging).

## Set the scope

Open **Scripts**, select a script and choose **Project scope**. Each project and separate environment starts with the script’s shared defaults. For example, `demo-qa` has its own settings and receives no variable values from `demo`.

Choose **Keep disabled** or **Keep enabled** to lock in the current state without switching it first. Changing the switch, setting a custom position or saving variables also stores the current switch for that row. It stays in place even if you clear the variables, reset the position or select the same state as the default. Choose **Use defaults** and confirm to remove the switch, position override and saved values together.

The scope list shows which variables are filled in. Open **Parameters** on a row to request values for that script and project only. If the gateway lacks the dedicated endpoints, the console stops and prompts you to update. It never falls back to the old list containing other projects’ values. Upgrade the console and gateway together, then retry. Visitors can read values inserted into page HTML. Never use credentials here.

## Enable a test script

Sign in with the Admin Token. Open **Scripts**, create `site-marker`, keep the default off and choose `head-end`. Declare a variable named `site_name`. Paste the entire example, including the tags, then save the definition.

```html
<script>
  document.documentElement.dataset.site = "{{site_name}}";
</script>
```

Choose the test project `demo-site` in the project list for this script. Set `site_name` to `demo-site`, then enable the script on that project. Reload its preview through Hachime. In the browser inspector, look for `data-site="demo-site"` on the `<html>` element.

**Use trusted fixed values.** Names can contain letters, digits and underscores and cannot start with a digit. Hachime substitutes `{{variable}}` as text. Missing values become empty strings. It does not escape JavaScript or HTML for you. In this example allow only letters, digits and hyphens. Keep secrets and visitor input out of templates.

## Choose an injection point

| Position | When to use it |
| --- | --- |
| `head-start` | Early initialization without relying on page elements or release metadata |
| `head-end` | Default position for simple configuration such as the marker above |
| `body-start` | Insert a component before the site's existing body content |
| `body-end` | Read the rendered document or release metadata and mount a notice or help panel |

The gateway appends runtime meta tags to the head after inserting library scripts. A synchronous head script can run before those tags exist. Use `body-end` or wait for `DOMContentLoaded`. For code managed with your site, a complete tag such as `<script defer src="/assets/help.v1.js"></script>` also works. Publish that file on every version where the script will run.

## Use the supplied update notice

The repository includes [version-update.html](../apps/server/scripts/library/version-update.html). It is an optional library example. To install it, paste the entire file into a new script, choose `body-end` and enable it on a test project. Keep its embedded image intact. Inspect and update your saved copy when changing versions of Hachime.

The current example waits for `DOMContentLoaded` before reading `meta[name="mofu:version"]` and `meta[name="mofu:rolloutVariant"]`, so head placement also works. The variant is `stable` for the live release, `candidate` for a rollout or `preview` for a fixed preview. The latter two skip the check. On page load, when the page becomes visible again and every ten minutes, it can issue a `HEAD` request to the current page. It removes the fragment, sets the `_t` query parameter and uses `cache: "no-store"`. It skips hidden tabs and concurrent checks. A successful response with a different `X-Release-Version` can show a notice. Timeouts and network failures leave the page usable.

**Refresh** reloads only when clicked. Closing the notice dismisses it for this document. The example does not save drafts. A manual reload can still discard edits. For an editor, integrate your own save flow before reloading.

## Design your own update notice

This smaller, standalone example uses normal DOM elements. Install it **instead of** the supplied notice. Use `body-end` and replace `demo-site` with your project. It checks top-level live pages, rejects redirects and exits if an older gateway omits `mofu:rolloutVariant`. The project host's `HEAD` request sees the stable version, so a candidate page should skip this comparison. A fixed preview stays pinned.

```html
<script>
(() => {
  const meta = key => document.querySelector('meta[name="mofu:' + key + '"]')?.content;
  const version = meta("version");
  if (window.top !== window || meta("project") !== "demo-site") return;
  if (!version || meta("rolloutVariant") !== "stable" || window.demoUpdates) return;
  window.demoUpdates = true;

  function show() {
    const bar = document.createElement("aside");
    const message = document.createElement("span");
    message.setAttribute("role", "status");
    message.textContent = "The live version changed. Save your draft first. ";
    const refresh = document.createElement("button");
    const later = document.createElement("button");
    refresh.type = later.type = "button";
    refresh.textContent = "Refresh";
    later.textContent = "Later";
    later.onclick = () => bar.remove();
    refresh.onclick = () => {
      if (window.confirm("Refreshing discards unsaved edits. Refresh now?")) location.reload();
    };
    bar.append(message, refresh, later);
    document.body.prepend(bar);
  }

  let busy = false;
  let done = false;
  async function check() {
    if (done || busy || document.visibilityState !== "visible") return;
    busy = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const url = new URL(location.href);
      url.hash = "";
      url.searchParams.set("_t", String(Date.now()));
      const response = await fetch(url, {
        method: "HEAD", mode: "same-origin", redirect: "error",
        cache: "no-store", signal: controller.signal
      });
      const remote = response.headers.get("X-Release-Version");
      if (!response.ok || !remote || remote === version) return;
      if (document.visibilityState !== "visible") return;
      done = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      show();
    } catch {
      // Try again on the next check.
    } finally {
      clearTimeout(timeout);
      busy = false;
    }
  }
  const timer = setInterval(check, 600000);
  document.addEventListener("visibilitychange", check);
  if (document.readyState === "complete") check();
  else window.addEventListener("load", check, { once: true });
})();
</script>
```

To test, keep a live v1 tab open. Publish and activate v2, then return to that tab. Check the network panel for the same-origin `HEAD` response and the refresh prompt. Cancel the confirmation to keep editing. **Later** suppresses further prompts until a new document loads. Staging v2 alone should leave a stable v1 tab quiet.

## Make a help panel

This example needs no library or network request. It adds one accessible disclosure at the end of your own page. Use `body-end`, replace the project ID and change the help text to suit your site. Keep the element outside the application's mount point so a rerender leaves it intact.

```html
<script>
(() => {
  const project = document.querySelector('meta[name="mofu:project"]')?.content;
  if (window.top !== window || project !== "demo-site") return;
  if (document.getElementById("demo-help")) return;
  const box = document.createElement("details");
  box.id = "demo-help";
  const title = document.createElement("summary");
  title.textContent = "How can I search this page?";
  const text = document.createElement("p");
  text.textContent = "Press Ctrl + F or Command + F on a Mac, then type your search term.";
  box.append(title, text);
  document.body.append(box);
})();
</script>
```

## Debug and disable

- **No marker or panel.** Check the project and saved definition, then inspect the HTML response through the gateway. Check the browser console for blocked scripts. Purge stale HTML from a CDN or service worker.
- **Content Security Policy.** Respect `script-src` and `connect-src`. If inline scripts are blocked, deploy a reviewed same-origin JS file allowed by the site policy. The supplied notice also uses inline styles and a data image. Keep the policy restrictive.
- **No update notice.** Check `mofu:project`, `mofu:version`, `mofu:isCurrent` and the version header. Verify that the proxy passes `HEAD` and the response headers. A different version can also mean a rollback.
- **Turn it off.** Disable the script on the project and reload. Restoring inherited settings removes local overrides and can re-enable a script whose default is on. Switching releases does not undo script changes. Already-open tabs need a reload to stop old timers and event listeners.
