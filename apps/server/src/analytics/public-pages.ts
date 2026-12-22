// Explicit public routes only. New unknown URLs retain the default privacy policy.
// Open-source default: no project-specific public page titles are bundled.
const PUBLIC_PAGES: Record<string, Record<string, string>> = {};

export function analyticsPublicPages(project?: string): Record<string, string> {
  return (project && PUBLIC_PAGES[project]) || {};
}
