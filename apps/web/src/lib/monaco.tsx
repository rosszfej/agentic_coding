/**
 * Monaco, bundled locally (no CDN: ac2 must work offline). Imported lazily by the Files tab,
 * so the editor is only downloaded when someone opens a file or a diff.
 * Plain monospace, not pixel-themed (DESIGN §3).
 */
import { DiffEditor, Editor, loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
// monaco-editor 0.58 maps "monaco-editor/*" to esm/vs/*.js
import EditorWorker from "monaco-editor/editor/editor.worker?worker";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
loader.config({ monaco });

const OPTIONS = {
  readOnly: true,
  minimap: { enabled: false },
  fontSize: 13,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  renderWhitespace: "selection",
} as const;

const LANGUAGES: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", md: "markdown", css: "css", html: "html", yml: "yaml", yaml: "yaml", sh: "shell", sql: "sql",
};
const languageOf = (path: string) => LANGUAGES[path.split(".").pop()?.toLowerCase() ?? ""] ?? "plaintext";

export function CodeViewer({ path, value }: { path: string; value: string }) {
  return <Editor height="60vh" theme="vs-dark" path={path} language={languageOf(path)} value={value} options={OPTIONS} />;
}

/** Editable editor (skills). */
export function CodeEditor({ path, value, onChange }: { path: string; value: string; onChange: (v: string) => void }) {
  return (
    <Editor
      height="60vh"
      theme="vs-dark"
      path={path}
      language={languageOf(path)}
      value={value}
      onChange={(v) => onChange(v ?? "")}
      options={{ ...OPTIONS, readOnly: false, wordWrap: "on" }}
    />
  );
}

export function CodeDiff({ path, original, modified }: { path: string; original: string; modified: string }) {
  return (
    <DiffEditor
      height="60vh"
      theme="vs-dark"
      language={languageOf(path)}
      original={original}
      modified={modified}
      options={{ ...OPTIONS, renderSideBySide: true, originalEditable: false }}
    />
  );
}
