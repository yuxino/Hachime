# Security

**English** · [简体中文](SECURITY.zh-CN.md)

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Use GitHub's private vulnerability reporting on [yuxino/Hachime](https://github.com/yuxino/Hachime/security/advisories/new). Include affected versions or commit, reproduction steps and the expected impact. Remove real credentials, cookies and private site content from reports.

## Trust boundaries

Hachime runs a control plane and a public gateway in the same Node.js process. It assumes the host, its data directory, reverse proxy and operators are trusted. It does **not** turn a static site into a security boundary for confidential data.

- **Control-plane tokens have different scopes.** The Admin Token manages projects, versions, domains, scripts and access policies. The Release Token can reserve, upload and finalize builds, but cannot manage the instance. The tokens must be different and neither is the site passcode. Production refuses to disable admin authentication.
- **Credentials stay with the server.** Storage access keys and database credentials are stored in server configuration and are never required in the CLI or CI. The CLI talks to the control plane and receives short-lived upload information.
- **Token locations.** `instance-config.json` inside the data directory contains control-plane credentials and possibly storage/database credentials. The CLI stores tokens in `~/.hachime/config.json` with owner-only permissions on POSIX systems. Lock down both locations, do not commit them, and treat backups and terminal logs containing setup tokens as sensitive.

## Initialization

Before setup, the server prints a one-time Setup Token in its logs. Completing setup with that token writes the instance configuration and permanently closes the setup API. If the token or generated Admin/Release Tokens may have been exposed, replace the affected credentials and restart; do not share logs containing them.

Expose the console only over HTTPS or a trusted private network. If the server is reachable directly from untrusted clients, the token and passcode protections are only as strong as that network path.

## Site passcode gate

A project with access policy `passcode` returns HTTP `401` and the gate page until the browser presents a valid signed cookie. A correct shared passcode sets an `HttpOnly`, `Secure` cookie on project traffic; for root-domain hosts it is scoped to that root, while custom domains use host-only cookies. Verification attempts are rate limited. Gate responses do not include storage paths or build metadata.

Important limits:

- This is one shared project access code, not user accounts, roles, per-user permissions or a billing entitlement. Anyone with the code has the same access.
- It protects requests that pass through Hachime. It does **not** change the ACL of an object-storage bucket, a CDN origin or another direct URL to the same artifact. If direct artifact access must be blocked, configure a private origin, signed CDN access and cache invalidation separately.
- Disabling `AUTH_GATE_ENABLED` does not make existing `passcode` projects public. Change their policy explicitly to `public` only when that is intended.
- A custom page deployed as project `auth` is served to protect other projects. Only trusted operators should be able to publish it, and it must submit the passcode only to the same-origin `/api/v1/auth/verify` endpoint.

## Scripts and HTML injection

Shared scripts are inserted into hosted HTML and run in visitors' browsers with that site's origin privileges.
Editing a script affects every project where it is enabled, without rebuilding or republishing those sites.
A compromised or careless script can read page data, alter content or make requests as the visitor.
Enable only trusted scripts, review changes before saving, and use per-project opt-in rather than enabling a script everywhere by default.
Parameters supplied per project are data, but should not be treated as a substitute for reviewing the script.

A project named `auth` similarly controls the gate page HTML. Keep control-plane access restricted to trusted administrators and consider source control or an external approval process for production script changes.

## Analytics and privacy

Analytics is disabled by default and requires MySQL 8. When enabled, it injects a first-party collector into eligible HTML.
It uses anonymous browser identifiers stored on the client, not account identities, and honors `DNT` and `GPC`.
The gateway also stores request addresses and detailed events for enabled analytics as described in the
[analytics implementation notes](apps/server/docs/analytics.md). Optional geography lookups send the client IP to the
configured provider (`ipinfo` or `ipwhois`). Decide whether that processing is appropriate for your visitors and jurisdiction.

Counts are estimates: bots, opted-out visitors, blocked scripts, cache and retention limits affect them. Do not use them for billing, access control or security auditing. Apply retention and access controls consistent with your policy.

## Hardening checklist

- Terminate TLS at a trusted reverse proxy and forward the original `Host`. Do not expose the backend port publicly. Hachime trusts forwarding headers only from loopback peers; keep the proxy and backend on that trusted path.
- Set `MOFU_ADMIN_ORIGIN` to the exact public management origin. Restrict management and API routes to trusted networks at the proxy when possible.
- Grant the storage key read/write access only to the release bucket and use a dedicated least-privilege database account. Do not reuse root or personal cloud credentials.
- Keep `MOFU_DATA_DIR` private, back it up consistently with the database and object storage, and restrict who can read backups. The directory contains tokens as well as site data.
- Keep Node.js, Hachime and its dependencies current. After an exposed credential, replace it rather than relying on obscurity; rotate any corresponding proxy, database or storage secrets too.
- Treat analytics output, custom HTML and script content as potentially sensitive. Sanitize anything you render from untrusted administrator input elsewhere, and enable only the integrations you need.
