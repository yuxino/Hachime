# Project gates and single sign-on

[简体中文](access.zh-CN.md) · **English**

## Choose the access checks

| Need | Set up |
| --- | --- |
| Review one build | Open a [private preview](previews.md) from the console |
| Keep a test site private over multiple releases | Create an [environment](environments.md) before deploying |
| Require a shared site passcode | Enable the [passcode gate](usage.md#passcode-gate) and select that project policy |
| Require a company identity, optionally restricted to a group | Configure OpenID Connect on the server and list the exact allowed origins |
| Stop serving the site | Set the project offline |

The checks are cumulative. An environment still requires its own preview grant. If a project has both SSO and a passcode, visitors must satisfy both. Selecting public removes only the project passcode check. When a project requires SSO, an unlisted preview origin stays blocked. Changing the gate design never changes authorization. The Admin Token and Release Token are for operators and publishers. Neither belongs in a visitor’s browser.

**Rotate the shared passcode.** When the gateway can determine a root domain, sites under it share the passcode cookie. Changing the passcode alone leaves issued cookies valid until they expire. Rotate both `AUTH_GATE_PASSWORD` and `AUTH_GATE_COOKIE_SECRET` on the server. Use a fresh random signing secret of at least 32 characters. Restart the gateway and check that an old session now prompts for the passcode.

**Review access after upgrading.** Earlier builds could incorrectly save a protected project as `public`. That value is indistinguishable from intentional public access. The patch leaves existing policies unchanged. Review each project and environment, check access in a fresh session and re-enable the gate where needed.

## Customize the sign-in page

1. Sign in to the console as an administrator and open the project’s **Sign-in design** settings.
2. Choose the simple (`plain`) or cat (`cat`) theme and a card (`card`) or split (`split`) layout. Use a six-digit hex accent such as `#6244D8`.
3. Enter a title of up to 48 characters and a description of up to 140 characters in each language. Use plain text. An optional static PNG must be at most 512 × 512 pixels and 32 KiB.
4. Save and check the protected site from a new browser session in both languages. Reset the appearance to remove the project override. Changes affect the gate without rebuilding the site.

An existing `auth` project remains the fallback for passcode pages without a project override. The built-in page is available without that project. Use the administrator’s appearance controls for presentation only. Administrator requests to `/api/v1/releases/projects/:project/gate-brand` carry no identity-provider secret. Keep sign-in copy suitable for visitors who have not yet authenticated.

## Register an OpenID Connect client

This is an optional, single-instance gate for project visitors. The identity provider must support the authorization code flow with PKCE `S256`, `response_mode=form_post`, `scope=openid`, `client_secret_basic` at the token endpoint and ID tokens signed using `RS256`. It must expose a JWKS endpoint.

For a project named `sora-pre` on `https://sora-pre.example.org`, register this exact callback with the provider.

```text
https://sora-pre.example.org/__hachime/sso/callback
```

Register a callback separately for every allowed origin. Use public HTTPS hostnames on the standard port (443). The provider needs public IPv4 DNS records. Use the same origin for the issuer and all three provider endpoints. Give the final endpoints directly. The gateway does not follow redirects when requesting provider data. Use different origins for the provider and protected project. The ID token audience must match the client ID. A project origin can appear only once in this configuration.

## Configure the gateway

Provide the following JSON as the server-side value of `HACHIME_OIDC_CONFIG`. Replace the example values with the exact ones from your provider. For each project, list the allowed origins without paths, query strings, fragments or wildcards.

```json
{
  "issuer": "https://login.example.org/realm",
  "authorizationEndpoint": "https://login.example.org/authorize",
  "tokenEndpoint": "https://login.example.org/token",
  "jwksUri": "https://login.example.org/jwks",
  "clientId": "sora",
  "projects": {
    "sora-pre": {
      "origins": ["https://sora-pre.example.org"],
      "groups": ["QA"]
    }
  }
}
```

Set `HACHIME_OIDC_CLIENT_SECRET` separately in the server’s secret manager or protected service environment. Keep it out of frontend code, CLI arguments, Git, browser storage and logs. Restart the gateway with both settings. Invalid configuration prevents startup. Check the configuration and restore the previous working settings if necessary.

In this example the ID token must include a `groups` array of strings with at least one matching entry, such as `QA`. If group filtering is unnecessary, omit the `groups` field. This still requires authentication. Unlisted origins for this project, including custom aliases and random preview hosts, are denied. A separate preview grant cannot override the origin list.

## Test access and sign out

1. Open the listed HTTPS origin in a clean browser. For a private environment, start with its console preview action. Sign in with a permitted account and complete any project passcode check.
2. Test a user outside the allowed group, an unlisted hostname and a fresh browser without the environment grant. None should display protected content. Check deep links and assets too.
3. Login transactions expire after 5 minutes. The session is bound to the project and hostname. It lasts up to 30 minutes and never outlives the ID token’s `exp`. Session state lives in one server process. Restarting it signs visitors out. Do not distribute login flows across independent replicas.

To sign out of Hachime, add a same-origin form to the hosted page.

```html
<form action="/__hachime/sso/logout" method="post">
  <button type="submit">Sign out of this site</button>
</form>
```

This ends the site session. The browser returns to the site root. The provider may still have an active session and sign the user back in. Revoke preview links separately when required.

## Troubleshoot the gate

- For a callback failure, check the exact origin and callback path, the provider’s form POST mode and clock settings. The proxy must preserve the original host, HTTPS protocol and POST body. See [trusted proxies](deployment.md#https-and-wildcard-domains).
- If group access fails, check the provider’s ID token claim mapping. A group in an access token alone is insufficient. Never paste real tokens into tickets or third-party decoders.
- Disable shared caching for the gate, callback, protected HTML and assets. Protect [storage origins](deployment.md#object-storage), CDN access and application APIs separately. Hachime’s project gate does not provide organization-wide identity or per-resource permissions.
