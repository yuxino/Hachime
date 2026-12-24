import { consoleI18n } from './scripts/i18n.mjs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const buildPublicBaseUrl = process.env.BUILD_PUBLIC_BASE_URL?.trim()
const patchedDomPurifyPath = fileURLToPath(import.meta.resolve('dompurify')).replaceAll('\\', '/')

// https://vite.dev/config/
export default defineConfig({
  // Neutral example owner for component tests that assert generated GitHub links.
  define: process.env.VITEST ? { 'import.meta.env.VITE_GITHUB_ORG': JSON.stringify('acme-labs') } : undefined,
  base: buildPublicBaseUrl ? `${buildPublicBaseUrl.replace(/\/$/, '')}/` : '/',
  plugins: [
    consoleI18n(),
    react(),
    {
      name: 'verify-monaco-sanitizer',
      generateBundle(_options, bundle) {
        const modules = Object.values(bundle).flatMap(output => output.type === 'chunk' ? Object.keys(output.modules).map(id => id.replaceAll('\\', '/')) : [])
        if (modules.some(id => id.includes('/monaco-editor/esm/vs/base/browser/dompurify/'))) {
          this.error('The editor bundle contains Monaco\'s outdated vendored DOMPurify.')
        }
        if (!modules.includes(patchedDomPurifyPath)) {
          this.error('The editor bundle must include the pinned DOMPurify implementation.')
        }
      },
    },
  ],
  resolve: {
    // Monaco 0.55 vendors its sanitizer, so npm overrides alone do not patch it.
    alias: [{ find: /^\.\/dompurify\/dompurify\.js$/, replacement: patchedDomPurifyPath }],
  },
  build: {
    // Monaco is intentionally lazy-loaded and dominates the optional editor bundle.
    // Skip repeated gzip calculations during normal builds; release artifacts are unchanged.
    reportCompressedSize: false,
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:2003',
        changeOrigin: true,
      },
    },
  },
})
