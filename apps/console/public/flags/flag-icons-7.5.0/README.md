# Local country and territory flags

These unmodified 4:3 SVGs come from [lipis/flag-icons v7.5.0](https://github.com/lipis/flag-icons/tree/v7.5.0), the latest published release checked on 2026-09-08. The original [MIT license](./LICENSE) and copyright notice are included.

- Package: [`flag-icons@7.5.0`](https://www.npmjs.com/package/flag-icons/v/7.5.0)
- Download: `https://registry.npmjs.org/flag-icons/-/flag-icons-7.5.0.tgz`
- Package SHA-512 integrity: `sha512-kd+MNXviFIg5hijH766tt+3x76ele1AXlo4zDdCxIvqWZhKt4T83bOtxUOOMlTx/EcFdUMH5yvQgYlFh1EqqFg==`
- Individual file SHA-256 values: [`sha256.json`](./sha256.json)
- Source directory: `package/flags/4x3/`; bytes are unchanged from the verified package.

The allowlist in `src/features/analytics/data/country-flags.json` includes all **249 ISO 3166-1 alpha-2 entries** marked `iso: true` in the upstream `country.json`, plus eight explicitly mapped special codes: AC (Ascension Island → `sh-ac.svg`), CP (Clipperton Island), DG (Diego Garcia), EU (European Union), IC (Canary Islands), TA (Tristan da Cunha → `sh-ta.svg`), UN (United Nations), and XK (Kosovo). These extra codes are not presented as ISO assignments. There are **257 SVGs** in total.

No CSS, square variants, package runtime, or unknown-placeholder flag is vendored. `ZZ`, unrecognized codes, and failed image loads use the neutral globe icon. Country labels continue to use the application's Chinese region names. All assets load from the application's version-specific build base; no third-party flag service is queried.

To update, download a fixed package version with `npm pack flag-icons@VERSION --ignore-scripts` outside the repository, verify its registry integrity, and copy only the allowed `flags/4x3` SVGs and original license. Regenerate the allowlist and SHA-256 manifest, update this source record and the versioned folder together, then run the identity tests. The tests verify the complete asset set, byte hashes, valid SVGs without executable or external content, Chinese labels, and versioned base paths.
