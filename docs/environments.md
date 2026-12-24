# Optional environments

[简体中文](environments.zh-CN.md) · **English**

For a single production site, keep deploying to the same project. Add an environment when a team needs a persistent test site with its own history, routing and rollouts. Testing traffic is excluded from built-in analytics. For a quick review of one build, use its private preview instead.

## Create a staging site

1. Open an existing production project, such as `demo`. Under project settings, open routing and expand **Advanced · Environments**. You need an authenticated administrator session.
2. Enter `stg` and check the full name `demo-stg`. Select **Create environment**. This creates an empty, private project. It does not clone production files, a repository or project-specific settings. Check shared script defaults and instance-wide settings before deploying.
3. Build your site with the staging API and data sources. From the directory containing `dist`, use the usual Release Token and deploy to the new name.

```sh
hachime deploy dist --project demo-stg
```

A name alone never creates a private environment. **Create the environment in the console before the first deploy.** A direct deploy to an unused project name creates an ordinary project. The server refuses to adopt an existing project or reserved domain.

Labels use lowercase letters and digits separated by single hyphens. The combined name must fit in 63 characters. `prod`, `production`, version suffixes such as `v2` and reserved preview labels such as `pv-` followed by 24 hexadecimal digits are unavailable. Create siblings such as `pre` from the production project. Nested environments are unavailable.

## Access, verify and roll back

Open the environment from the project list. Use its console preview action to open it privately. An ordinary link without access returns HTTP 404. An explicit share link follows the environment’s current release for up to 24 hours. For one exact build, share its version preview. Revoke each scope separately. Setting the project to public does not bypass the environment check. Passcodes and offline mode can restrict access further.

Use HTTPS and route all traffic through Hachime. Protect object storage and avoid exposing a public origin or caching private pages at a CDN. An environment separates project data inside one instance. It shares instance credentials and infrastructure. Use separate backends, secrets and cookie scopes when testing sensitive changes.

Use an Admin Token for history and rollback. Check the project name before running each command.

```sh
hachime versions demo-stg
hachime rollback demo-stg
hachime versions demo
```

Rollback selects the previous activation of `demo-stg`. Production stays unchanged. To publish to production, build for production and deploy explicitly to `demo`. Delete the environment project through its own settings when finished. This removes its builds and invalidates its access. Reusing the same label issues a fresh access identity. Delete all child projects before deleting the production project.

## Automation and upgrades

With an Admin Token, use `GET /api/v1/releases/projects/demo/environments` to check the association. To create one, send `POST` to the same path with JSON `{"label":"stg"}`. Expect HTTP 201. A conflict returns 409. After a timeout, check the list before trying again. Keep the Admin Token out of build logs and public pages.

SQLite updates the registry on startup. An existing MySQL 8 database needs the preview ID, environment, preview grant and gate appearance migrations before the new gateway starts. Follow [backup and upgrade steps](deployment.md#upgrade-an-existing-mysql-8-database). Keep older gateways that lack access checks out of rotation.
