# Console translations

Chinese is the default. The language switch stores `en` or `zh-CN` in `hachime:locale`. It updates the current React tree without navigation.

Write Chinese UI copy in the relevant component, then run `npm run i18n:extract` from the console package. Fill each new empty value in the JSON catalogs with natural English. The extractor preserves existing translations and reports missing translations until they are filled. Keep a single entry per source phrase, even when several screens use it. Run `npm run i18n:check` and `npm test` before submitting.

Use a single template literal for a sentence containing variables. The first expression becomes `{0}`, the second `{1}`, and so on. The English text may reorder placeholders. Keep server data, names, keys and identifiers in expressions. A phrase split by JSX tags becomes separate entries and may need spaces around the translated fragments.

The Vite plugin in `scripts/i18n.mjs` reads TypeScript syntax before JSX compilation. It handles JSX text, labels, templates and message literals, including labels in module-level option objects. Tests, geographic datasets, script categorization and this directory are excluded. Keep non-display constants separate from UI messages and add an explicit exclusion for any new persisted Chinese values. Never use translated labels as API identifiers or CSS selectors.

Read `locale()` at formatting time. Use `numberFormatter()` for shared formatters, and `useLocale()` in memoized components or roots outside the app tree. Day boundaries for analytics depend on the report, not the interface language.
