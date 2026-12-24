import ts from 'typescript'
import MagicString from 'magic-string'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { relative, resolve } from 'node:path'

const root = fileURLToPath(new URL('../src/', import.meta.url))
const include = path => /\.tsx?$/.test(path) && !/\.test[.-]|\.d\.ts$|(^|\/)(data|i18n)\/|(analytics-geography|script-category)\.ts$/.test(path)
const group = path =>
  /features\/analytics\/(?:Analytics(?:Visitor|Browsers|Browser|OwnBrowser|Behavior|Journey|Step|Visits|Related|Identity|Location|Source|Activity|Funnel|Traffic|Confidence)|browser-|visitor-|behavior-|analytics-source|traffic-review)/.test(path) ? 'visitors'
  : path.startsWith('features/analytics/') ? 'analytics'
  : /rollout|ConditionalRollout/.test(path) ? 'rollout'
  : /features\/(?:scripts|settings|ci)\/|ScriptCodeEditor|htmlSnippetValidator|gitlab/.test(path) ? 'settings'
  : path === 'App.tsx' ? 'app'
  : /features\/projects|ReleaseConfirmation/.test(path) ? 'projects'
  : 'shell'

function message(node) {
  if (ts.isJsxText(node)) return node.text.trim().replace(/\s*\n\s*/g, ' ')
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((s,i) => '{' + i + '}' + s.literal.text).join('')
  if (!ts.isStringLiteralLike(node)) return ''
  const p = node.parent
  // The default script category is persisted. It must not depend on the UI language.
  if (ts.isPropertyAssignment(p) && p.name.getText() === 'category' && node.text === '其他' && node.getSourceFile().fileName === 'App.tsx') return ''
  if (ts.isLiteralTypeNode(p) || ts.isImportDeclaration(p) || ts.isElementAccessExpression(p) || p.name === node) return ''
  return node.text
}

export function collect(source, path) {
  if (!include(path) || !/\p{Script=Han}/u.test(source)) return []
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const entries = []
  function visit(node) {
    const text = message(node)
    if (/\p{Script=Han}/u.test(text) || (ts.isJsxText(node) && /[，。；：（）、]/.test(text))) entries.push({ text, node, file })
    ts.forEachChild(node, visit)
  }
  visit(file)
  return entries
}

// Compile static UI copy only. Never walk DOM nodes, user strings or network payloads.
export function localize(source, path) {
  const entries = collect(source, path)
  if (!entries.length) return null
  const output = new MagicString(source)
  for (const {text, node, file} of entries) {
    const parent = node.parent
    const key = JSON.stringify(text)
    const call = `__message(${key})`
    if (ts.isTemplateExpression(node)) {
      // Edit only the template delimiters so nested expressions retain source maps.
      output.overwrite(node.getStart(file), node.head.end, `__message(${key}, (`)
      for (const {literal} of node.templateSpans) {
        output.overwrite(literal.getStart(file), literal.end, ts.isTemplateTail(literal) ? '))' : '), (')
      }
    } else if (ts.isJsxText(node)) {
      const raw = source.slice(node.pos, node.end)
      output.overwrite(node.pos + raw.length - raw.trimStart().length, node.pos + raw.trimEnd().length, `{${call}}`)
    } else if (ts.isJsxAttribute(parent)) {
      output.overwrite(node.getStart(file), node.end, `{${call}}`)
    } else if (ts.isPropertyAssignment(parent) && !ts.findAncestor(node, ts.isFunctionLike)) {
      // Module-level menu definitions are shared across renders. Read the label
      // lazily rather than capturing whichever language was active at import time.
      output.overwrite(parent.getStart(file), parent.end, `get ${parent.name.getText(file)}(){ return ${call} }`)
    } else {
      output.overwrite(node.getStart(file), node.end, call)
    }
  }
  output.prepend("import { message as __message } from '/src/i18n/locale.ts';\n")
  return { code: output.toString(), map: output.generateMap({hires:true, source:path, includeContent:true}) }
}

export function consoleI18n() {
  return {
    name: 'hachime-console-i18n',
    enforce: 'pre',
    transform(source, id) {
      const path = relative(root, id.split('?')[0]).replaceAll('\\', '/')
      if (!path.startsWith('../')) return localize(source, path)
    },
  }
}

function check(write) {
  const directory = resolve(root,'i18n')
  const files = readdirSync(directory).filter(name => name.endsWith('.json'))
  const catalogs = new Map()
  const owners = new Map()
  let errors = 0
  const error = message => { console.error(message); errors++ }
  const placeholders = text => (text.match(/\{\d+\}/g) || []).sort().join()
  for (const file of files) {
    const catalog = JSON.parse(readFileSync(resolve(directory, file),'utf8'))
    catalogs.set(file, catalog)
    for (const [key, translation] of Object.entries(catalog)) {
      if (owners.has(key)) error(`${file}: duplicate ${key} also found in ${owners.get(key)}`)
      owners.set(key, file)
      if (!translation.trim()) error(`${file}: missing English for ${key}`)
      if (placeholders(key) !== placeholders(translation)) error(`${file}: incorrect substitutions for ${key}`)
    }
  }
  const used = new Set()
  for (const path of readdirSync(root,{recursive:true}).filter(include).sort()) {
    const source = readFileSync(resolve(root,path),'utf8')
    for (const {text} of collect(source,path)) {
      if (used.has(text)) continue
      used.add(text)
      if (owners.has(text)) continue
      const name = group(path) + '.json'
      if (write) catalogs.get(name)[text] = ''
      error(`${path}: add to ${name}: ${text}`)
    }
  }
  if (write) for (const [name, catalog] of catalogs) {
    writeFileSync(resolve(directory,name), JSON.stringify(catalog,null,2) + '\n')
  }
  console.log(`${used.size} source messages, ${errors} issues`)
  if (errors) process.exitCode = 1
}
if (process.argv[1] === fileURLToPath(import.meta.url)) check(process.argv.includes('--extract'))
