# Invalidate independently verified CDN-node history

This tool never obtains or guesses visitor IPs. Supply a private JSON array of exact CDN-node IP literals, independently verified through the provider, and an exclusive UTC timestamp cutoff. It does not accept network ranges, cities, ASNs, or browser IDs. A node address remains in `clientIp` as original evidence and is copied to `connectionIp`; the event is marked `clientIpSource=cdn-node`, with geography, geography provider and lookup time cleared. The read API must label node addresses and exclude their geographic attribution.

Run the IP-provenance schema migration first. Only legacy-unverified or already invalidated matching events are accepted; conflicting connection evidence or trusted provenance stops the plan. For pageviews, candidate buckets must have the same project/non-geographic dimensions and overlap the timestamp's inclusive ±5 minute receipt window, with the same current geography or already-unknown geography. Both adjacent hours/days can be affected. Previous geography repair's reconstructed buckets match their current event geography; already-cleared buckets need no further geographic change. Detached geography is a hard stop when no same/unknown bucket can explain the event. Do not broaden the allowlist or wipe an entire project to bypass it.

A candidate bucket can include valid visitors as well as the CDN event: clearing that bucket's geography is conservative, with its complete PV/identified-PV counts retained. Hash collisions merge counts and union visitor memberships. All non-geographic per-hour dimensions and UV membership sets are verified; events retain raw IPs, IDs, timestamps and other non-geographic fields. No-IP legacy requests cannot be tied to a verified CDN address; they are not guessed or globally cleared. `unmatchedPageViews` counts events without an observable matching normal bucket (for example lost overflow dimensions); such records still lose their invalid attribution, while unrelated buckets are untouched.

Use DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME only via the environment, not command arguments. Example commands contain no credentials:

```sh
node scripts/invalidate-analytics-cdn.mjs --verified-ips /private/verified-cdn-ips.json --before 2026-09-19T14:00:00.000Z --out /private/cdn-invalidation-attempt1
node scripts/invalidate-analytics-cdn.mjs --apply /private/cdn-invalidation-attempt1/manifest.json --expected-digest REVIEWED_SHA256
```

The first command only reads and emits a mode-0600 backup/manifest using exclusive file creation in a private directory. Review the bounded changes, summary, explicit IP list, cutoff and digest before applying. At apply, the tool independently regenerates the plan from the original snapshot and reviewed inputs; rehashing a modified after-image cannot authorize additional changes.

Apply uses the same advisory repair lock as geography repair, REPEATABLE READ, and full primary-key range locks for budgets, aggregate counters, events, buckets and memberships. InnoDB is required. All writes are transactional; snapshot changes, errors or a different final full-snapshot hash roll back. Raw tables may be rebuilt within that transaction only to change affected bucket hashes and memberships. Counter/budget tables are not written. Concurrent collection waits; do not force an old snapshot after collection progresses. Reapplying the exact manifest is a no-op only while the current snapshot exactly matches its after-hash. Keep backups private, and never restore them blindly over newer traffic.

Tests: `npm test -- test/analytics-cdn-invalidation.test.ts`. Disposable real-MySQL tests use `MOFU_ANALYTICS_TEST_DATABASE=1 npm test -- test/analytics-cdn-invalidation-mysql.test.ts` and random table/lock names in `mofu_analytics_test`; no production DB is used.
