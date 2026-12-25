# Private previews and sharing

[简体中文](previews.zh-CN.md) · **English**

## Pick what the reviewer should see

| Goal | Open in the console | What happens after the next deploy |
| --- | --- | --- |
| Review one exact build | Private preview on the version row | Stays on that build |
| Follow a test site through several iterations | The current site of a [private environment](environments.md) | Follows that environment’s active release |
| Check what visitors see | The production project domain | Follows production and its rollout rules |

A rollout rule such as `?preview=yes` directs eligible traffic to a candidate. It grants no access to a private preview. A release named `spring-27` may share its name or commit with another build. Verify the project, time and random identifier.

## Open a fixed preview

1. Sign in with the Admin Token. Open the project history, find a completed upload and choose **Private preview**. Leave the current live version unchanged.
2. Allow the new tab. The console opens a one-time link that must be redeemed within **5 minutes**. The browser exchanges it for a host-specific, HTTP-only session cookie that lasts up to **30 minutes**. Allow JavaScript and cookies.
3. Check the content, assets and a direct visit to a nested route. The fixed preview bypasses rollout selection. If the session expires, open a fresh preview from the console.

The new hostname looks like `pv-38c0187a4ddbaf23e8fb0ec1.example.com`. The 24 hexadecimal digits identify a build. Knowing this hostname alone gives no access. A request without authorization normally returns `404`. Local HTTP works on `*.localhost` with a local console. Use wildcard DNS and HTTPS for remote previews.

## Mobile debugging

If inventory loads on desktop but stalls on a phone, use the read-only panel in v0.2.7 to inspect just that preview. Use a site you control, a trusted build and test data.

1. Choose [Preview only this time](usage.md#preview-just-this-build). As an administrator, select **Mobile debugging → Create debug code** on the upload result or build details. A rollout candidate can be debugged while its regular visitors continue to see the site as usual.
2. Scan the QR code and tap **Debug**. Under **Network**, check paths, status codes and timing. If only the narrow layout requests `/assets/stock.json` and gets a `404`, check the uploaded file list. Use the up/down arrows to move the panel before retrying.
3. Choose **Revoke access** in the debugging dialog. This leaves ordinary previews and shares active. **Revoke all access** for that build also ends debugging. Closing the dialog keeps access active.

**Device and lifetime.** The phone needs access to your [wildcard domain over HTTPS](deployment.md#https-and-wildcard-domains). On `*.localhost`, use **Open here** on the same computer. The console renders the code locally. The first person to redeem it gets access, so keep it out of screenshots and messages. The ten minutes start at creation. Redeeming and reloading never extend them. Replacing a code ends the previous grant for that build. Full activation permanently ends eligibility, including after a rollback.

**Scope.** Use a build that has never gone fully live, has a modern private preview URL and belongs to a project with public access and no organization sign-in. Keep existing access restrictions in place. Each code gets a new `pv-<build-id>-<random-id>` subdomain with two 24-digit hexadecimal IDs. Sign-in state, cross-origin APIs and CSP can differ from production. The gateway blocks service worker registration and skips project scripts and built-in analytics. Scripts and third-party calls in the uploaded site still run. Keep the site's CSP in place even if it blocks the panel.

**Data and revocation.** The last 100 entries stay on the page and clear on reload. The panel reads no headers, bodies or browser storage, provides no command prompt and uploads no logs. It filters query strings and common secrets. Application messages may still contain personal data. The gateway checks each request and prevents shared caching. While visible, the panel makes a same-origin `HEAD` check about every ten seconds and checks again on resume. A denial or a five-second timeout closes the panel. Previously loaded content cannot be recalled.

## Share for 24 hours

Open the access menu for that version or environment. Confirm the scope, choose **Create share link**, then send the complete link only to trusted reviewers. This is a bearer link. Anyone holding it can use or forward it until expiry or revocation. Keep it out of issue trackers, screenshots and build logs.

- A shared link can be reused for **24 hours** after creation. Each browser session lasts at most 30 minutes and ends no later than the link expiry. Reopen the original link to renew the session while it is valid.
- The normal page address after opening is missing the access token. Copy the generated link from the console. Do not copy the address bar or send the Admin Token.
- A local `*.localhost` address points at the recipient’s own machine. Use an HTTPS hostname reachable by your team. CLI deployments never generate sharing credentials.

## Revoke access and verify

In the same access menu choose **Revoke all access** and confirm. This invalidates all outstanding links and sessions for that target. Reload a protected page and reopen the old link. A request to the protected page returns `404`. The link may load its exchange page with `200`, but the token exchange (`POST /__hachime/access`) returns `404` and displays an expired-link message. Revoking an environment does not revoke each version’s fixed preview. Revoke both scopes if you shared both.

Closing a tab or the dialog does not revoke a link. Revocation blocks subsequent gateway requests. It cannot erase files or content already loaded, saved or cached by a reviewer.

## Preview traffic and analytics

Hachime skips automatic analytics injection on version previews and private environments. It also ignores collection requests from those hosts. A `204` response alone does not mean a visit was counted. Production rollout traffic still follows the project’s analytics settings. Review any third-party tracking code separately.

## Restrict the site further

Project access policies still apply after preview authorization. A passcode adds a second check. Offline mode blocks content and stops new links. Returning to public removes that extra restriction while previews and private environments still require grants. Revoke existing links separately before restoring access if needed.

**Legacy URLs.** Upgraded builds marked for compatibility may still work at their old `<project>-v<number>` hostname under the original project policy. New uploads do not receive this alias. Revoking the new preview cannot close a legacy public route. Review old URLs, passcode settings and proxy rules when upgrading.

Keep private pages and assets out of shared caches. The gateway cannot secure an independently public bucket, CDN or backend. Restrict direct access to those origins. See [HTTPS setup](deployment.md#https-and-wildcard-domains) and [storage](deployment.md#object-storage).

## Troubleshoot access

| Symptom | Check |
| --- | --- |
| No tab opens | Allow popups from the console and retry. |
| `404` or an expired link | Get a fresh link. Check its scope, HTTPS, original Host, forwarded protocol, browser cookies and system time. |
| `401` or a passcode page | Complete the project passcode check after preview authorization. |
| `503` or offline page | Check project availability and gateway readiness. |
| A private URL shows content after revocation | Check for a separate grant, legacy URL, service worker or shared cache. Test a fresh browser profile and inspect origin access. |
