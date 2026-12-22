# Historical geography repair

This repair tool accepts a JSON file containing verified online API results. It never performs network requests inside a database transaction. Generate the private results with `npm run build` followed by `node scripts/query-analytics-geography.mjs --provider ipwhois --ips /private/ips.json --out /private/lookups.json`; the input is a JSON array of at most 800 distinct normalized public IPs. Use `--provider ipinfo` and the private `IPINFO_TOKEN` environment variable for Core. The query tool writes successful results incrementally and prints counts only. Run the geography-provenance migration first (`geoSource` and nullable `geoQueriedAt` epoch milliseconds). The table set must use InnoDB.

Results format (example only):

```json
{"8.8.8.8":{"country":"US","region":"US-CA","city":"Mountain View","operator":"Google","geoSource":"ipinfo","geoQueriedAt":"2026-09-19T00:00:00.000Z"}}
```

Use normalized country/subdivision codes and provider names `ipinfo` or `ipwhois`. Missing lookup results clear old country/region/city/operator to unknown. Every scoped event is cleared or replaced; complete and uniquely attributable buckets can be reconstructed from events. All other scoped buckets are cleared without dropping PV or UV. Aggregate counters and event budgets are not modified. The online result describes the IP at the time of requery, not proven historical physical whereabouts.

## Prepare and review

Use database environment variables in a secure session. Do not put credentials in arguments or terminal output. Keep input and output directories private.

```sh
node scripts/repair-analytics-geography.mjs --results /private/lookups.json --through-day 2026-09-19 --allow-current-day --out /private/repair-20260919-attempt1
```

This is always dry-run unless `--apply` is present. It creates exclusive, mode-0600 `backup.json` and `manifest.json` and prints only summary counters and hashes. A full raw snapshot is the rollback backup; it contains IP addresses and must not enter Git or public artifacts. A new attempt requires a fresh output directory.

The day boundary is UTC, inclusive, and defaults to refusing today unless explicitly allowed. Do not enable the new provider until this repair is done: any online-provenance event inside the scope is a hard stop because buckets have no provenance and cannot safely split old versus newly collected geography. Keep collection running with unknown geography while preparing the repair. New requests received after the snapshot make it stale, so regenerate the plan if needed.

```sh
node scripts/repair-analytics-geography.mjs --apply /private/repair-20260919-attempt1/manifest.json --expected-digest DIGEST_PRINTED_BY_DRY_RUN
```

Apply takes one bounded transaction for the complete small analytics store (maximum 100000 rows per table). It takes an advisory lock for repair workers and full primary-key range locks in REPEATABLE READ, first budgets, then aggregate counters, then events/buckets/visitors. This includes empty-table/new-project supremum gaps; the collector acquires its budget before inserting events and updating totals, and legacy collectors acquire totals first. Online writes wait rather than being silently discarded. A stale snapshot, deadlock, timeout, validation error or failed invariant rolls back; replan and retry rather than forcing stale data. All external HTTP work happens beforehand.

Before commit, the tool compares the complete expected after-snapshot, including unchanged aggregate/budget tables. It independently verifies PV and identified PV per non-geographical dimension and the UV membership set per non-geographical dimension. Bucket collisions sum counts and union visitor memberships. Event IDs, visitor/session IDs, ordering and non-geographical values remain unchanged. Reapplying the same manifest before subsequent collection returns `alreadyApplied:true`; after any later collection, the stale manifest is refused.

There is intentionally no automatic blind restore command. Restoring whole old snapshots after new writes would lose traffic. If rollback is needed, first compare the full live snapshot to the manifest after-hash under the same locks; only an exact match allows transactional restoration. Otherwise prepare and review a fresh inverse plan. Retain the before/after manifest until the result is accepted.

## Verification

```sh
npx vitest run test/analytics-geo-repair.test.ts
MOFU_ANALYTICS_TEST_DATABASE=1 npx vitest run test/analytics-geo-repair-mysql.test.ts
```

The second command uses only the preconfigured disposable `mofu_analytics_test` database and randomized table names. It verifies actual transaction rollback, idempotence, hash/counter checks and blocking of new-project budget inserts while the repair range locks are held. It never targets production.
