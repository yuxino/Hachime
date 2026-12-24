import { useLocale } from '../i18n/locale';
import { memo, useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { Maximize2, Minimize2, Search, Wand2 } from 'lucide-react';
import { useState } from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/basic-languages/html/html.contribution.js';
import 'monaco-editor/esm/vs/language/html/monaco.contribution.js';
import loader from '@monaco-editor/loader';
import Editor from '@monaco-editor/react';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import { useThemePreference } from '../utils/theme';

export interface ScriptCodeEditorHandle {
  insertVariable: (key: string) => void;
  revealVariable: (key: string) => void;
}

type ScriptCodeEditorProps = {
  editorRef?: Ref<ScriptCodeEditorHandle>;
  modelKey: string;
  modelPath: string;
  value: string;
  onChange: (value: string) => void;
};

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'html' || label === 'handlebars' || label === 'razor') {
      return new htmlWorker();
    }

    return new editorWorker();
  },
};

loader.config({ monaco });

const MOFU_EDITOR_THEME: monaco.editor.IStandaloneThemeData = {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '64748B' },
    { token: 'comment.doc', foreground: '64748B' },
    { token: 'keyword', foreground: '7C3AED' },
    { token: 'string', foreground: '047857' },
    { token: 'number', foreground: 'B45309' },
    { token: 'delimiter', foreground: '475569' },
    { token: 'delimiter.html', foreground: '475569' },
    { token: 'tag', foreground: '0369A1' },
    { token: 'metatag', foreground: '0369A1' },
    { token: 'attribute.name', foreground: 'BE185D' },
    { token: 'attribute.value', foreground: '047857' },
    { token: 'operator', foreground: '475569' },
    { token: 'type', foreground: '1D4ED8' },
    { token: 'identifier', foreground: '0F172A' },
  ],
  colors: {
    'editor.background': '#FFFFFF',
    'editor.foreground': '#171717',
    'editorLineNumber.foreground': '#64748B',
    'editorLineNumber.activeForeground': '#171717',
    'editorBracketHighlight.foreground1': '#4F46E5',
    'editorBracketHighlight.foreground2': '#0369A1',
    'editorBracketHighlight.foreground3': '#B45309',
    'editorBracketHighlight.unexpectedBracket.foreground': '#BE123C',
    'editorCursor.foreground': '#171717',
    'editor.selectionBackground': '#6366F133',
    'editor.inactiveSelectionBackground': '#6366F122',
    'editor.lineHighlightBackground': '#17171708',
    'editorIndentGuide.background': '#0F172A1A',
    'editorIndentGuide.activeBackground': '#0F172A3D',
    'editorWhitespace.foreground': '#0F172A3D',
    'editorWidget.background': '#FFFFFF',
    'editorWidget.border': '#E2E8F0',
    'editorSuggestWidget.background': '#FFFFFF',
    'editorSuggestWidget.selectedBackground': '#6366F122',
    'scrollbarSlider.background': '#0F172A22',
    'scrollbarSlider.hoverBackground': '#0F172A38',
    'editorGutter.background': '#FFFFFF',
  },
};

const MOFU_EDITOR_DARK_THEME: monaco.editor.IStandaloneThemeData = {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '8A8A84' },
    { token: 'comment.doc', foreground: '8A8A84' },
    { token: 'keyword', foreground: 'C4B5FD' },
    { token: 'string', foreground: '6EE7B7' },
    { token: 'number', foreground: 'FCD34D' },
    { token: 'delimiter', foreground: 'A8A8A2' },
    { token: 'delimiter.html', foreground: 'A8A8A2' },
    { token: 'tag', foreground: '7DD3FC' },
    { token: 'metatag', foreground: '7DD3FC' },
    { token: 'attribute.name', foreground: 'F9A8D4' },
    { token: 'attribute.value', foreground: '6EE7B7' },
    { token: 'operator', foreground: 'A8A8A2' },
    { token: 'type', foreground: '93C5FD' },
    { token: 'identifier', foreground: 'F5F5F2' },
  ],
  colors: {
    'editor.background': '#181817',
    'editor.foreground': '#F5F5F2',
    'editorLineNumber.foreground': '#6B6B66',
    'editorLineNumber.activeForeground': '#F5F5F2',
    'editorCursor.foreground': '#F5F5F2',
    'editor.selectionBackground': '#FFFFFF26',
    'editor.inactiveSelectionBackground': '#FFFFFF14',
    'editor.lineHighlightBackground': '#FFFFFF08',
    'editorIndentGuide.background': '#FFFFFF12',
    'editorIndentGuide.activeBackground': '#FFFFFF28',
    'editorWidget.background': '#222220',
    'editorWidget.border': '#383834',
    'editorSuggestWidget.background': '#222220',
    'editorSuggestWidget.selectedBackground': '#FFFFFF18',
    'scrollbarSlider.background': '#FFFFFF1A',
    'scrollbarSlider.hoverBackground': '#FFFFFF2E',
    'editorGutter.background': '#181817',
  },
};

monaco.editor.defineTheme('mofu-editor', MOFU_EDITOR_THEME);
monaco.editor.defineTheme('mofu-editor-dark', MOFU_EDITOR_DARK_THEME);

function ScriptCodeEditor({
  editorRef,
  modelKey,
  modelPath,
  value,
  onChange,
}: ScriptCodeEditorProps) {
  useLocale();
  const { resolved } = useThemePreference();
  const instance = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [expanded, setExpanded] = useState(false);
  const container = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const overflow = document.body.style.overflow;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setExpanded(false); }
      if (event.key === 'Tab') {
        const items = [...(container.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input, [tabindex="0"]') || [])].filter((element) => element.getClientRects().length > 0);
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }
    container.current?.addEventListener('keydown', onKey);
    const node = container.current;
    return () => { document.body.style.overflow = overflow; node?.removeEventListener('keydown', onKey); opener?.focus(); };
  }, [expanded]);
  useImperativeHandle(editorRef, () => ({
    insertVariable(key) {
      const editor = instance.current;
      const selection = editor?.getSelection();
      if (!editor || !selection) return;
      editor.pushUndoStop();
      editor.executeEdits('insert-script-variable', [{ range: selection, text: `{{${key}}}`, forceMoveMarkers: true }]);
      editor.pushUndoStop();
      editor.focus();
    },
    revealVariable(key) {
      const editor = instance.current;
      const matches = editor?.getModel()?.findMatches(String.raw`\{\{\s*${key}\s*\}\}`, false, true, true, null, false);
      if (!editor || !matches?.length) return;
      editor.setSelection(matches[0].range);
      editor.revealRangeInCenter(matches[0].range);
      editor.focus();
    },
  }), []);
  return (
    <div ref={container} role={expanded ? 'dialog' : undefined} aria-modal={expanded ? true : undefined} aria-label={expanded ? '专注编辑脚本' : undefined} className={expanded ? 'fixed inset-0 z-[70] flex flex-col bg-panel' : 'flex h-full min-h-0 flex-col bg-panel'}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge/15 px-3 py-2">
        <span className="text-xs text-ink/45">HTML · {value.length} 字符</span>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => instance.current?.getAction('actions.find')?.run()} className="mofu-btn-ghost h-9 px-2 text-xs"><Search className="h-3.5 w-3.5" />查找</button>
          <button type="button" onClick={() => instance.current?.getAction('editor.action.formatDocument')?.run()} className="mofu-btn-ghost h-9 px-2 text-xs"><Wand2 className="h-3.5 w-3.5" />格式化</button>
          <button type="button" onClick={() => setExpanded((current) => !current)} aria-label={expanded ? '退出专注编辑' : '专注编辑'} className="mofu-btn-ghost h-9 w-9 p-0">{expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}</button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
    <Editor
      key={modelKey}
      height="100%"
      defaultLanguage="html"
      language="html"
      path={modelPath}
      value={value}
      saveViewState
      onMount={(editor) => {
        instance.current = editor;
        editor.updateOptions({ readOnly: false, domReadOnly: false });
      }}
      onChange={(nextValue) => onChange(nextValue || '')}
      theme={resolved === 'dark' ? 'mofu-editor-dark' : 'mofu-editor'}
      options={{
        readOnly: false,
        domReadOnly: false,
        minimap: { enabled: false },
        fontSize: 14,
        lineHeight: 22,
        fontFamily: 'SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, monospace',
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        wrappingIndent: 'same',
        automaticLayout: true,
        tabSize: 2,
        padding: { top: 16, bottom: 16 },
        glyphMargin: false,
        folding: true,
        lineNumbersMinChars: 3,
        roundedSelection: false,
        overviewRulerBorder: false,
        renderLineHighlight: 'gutter',
        quickSuggestions: true,
      }}
    />
      </div>
    </div>
  );
}

export default memo(ScriptCodeEditor);
