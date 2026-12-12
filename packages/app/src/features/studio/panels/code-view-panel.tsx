import { useState, useEffect, useMemo, useRef, lazy, Suspense } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { Check, AlertCircle, BookOpen, Download, FileCode, FlaskConical, FolderUp, Loader2, Pencil, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SealedInterfaceNote, useSealedInterface } from "@/features/editor/components/sealed-interface";
import { zipSync, strToU8 } from "fflate";
import { feedback } from "@/lib/feedback";
import { useEditorStore } from "@/stores/editor";
import { textFieldKey } from "@yumina/engine";
import { bundleTSX } from "@/lib/tsx/tsx-bundler";
import { normalizeCardFileName, starterCardFile, CARD_FILE_EXTENSIONS } from "../lib/card-file-names";
import { CopyErrorButton } from "@/components/copy-error-button";
import { confirmAction } from "@/components/ui/global-confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DOCS_URLS } from "@/lib/docs-urls";
import { FLUSH_PENDING_EDITS_EVENT } from "@/features/editor/components/flush-pending-edits";
import { realtimeFileChoices, rulesFileChoices } from "./blueprint/multiplayer-form";
import type { CodeEditorError } from "../components/code-editor";

const CodeEditor = lazy(() => import("../components/code-editor"));

const COMPILE_DEBOUNCE_MS = 500;
/** What one import may bring in: the tank card, the biggest yet, is 12 files and 580 KB. */
const IMPORT_MAX_FILES = 300;
const IMPORT_MAX_FILE_BYTES = 1024 * 1024;
const IMPORT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

// The jump-to-line mailbox moved to @/lib/code-jump: the module page in the
// normal editor is one of its senders, and that editor cannot import a panel
// out of the experimental canvas. Re-exported so existing callers still find
// it beside the panel that reads it.
export { setPendingCodeJump } from "@/lib/code-jump";
import { peekPendingCodeJump, takePendingCodeJump } from "@/lib/code-jump";

type CompileStatus = { ok: boolean; message: string | null; error: CodeEditorError | null };

/**
 * The badge compiles the WHOLE card with the multi-file bundler (the same path
 * play and preview use), not the active file alone: per-file compilation strips
 * inter-file imports, so a file that imports a sibling would falsely show every
 * reference to it as undefined. A compile error in THIS file is red here and
 * marked on its line; a structural error with no file of its own (a circular or
 * unresolved import, a missing entry) is red on every file; an error in another
 * file leaves this one green (that file's own badge shows it).
 */
function useCompileStatus(files: Record<string, string>, entryFile: string, activeFile: string): CompileStatus | null {
  const [status, setStatus] = useState<CompileStatus | null>(null);
  useEffect(() => {
    if (!files[activeFile]) { setStatus(null); return; }
    const timer = setTimeout(() => {
      let result = bundleTSX({ files, entryFile });
      // A file the screen does not import (a rules file runs on the game
      // server) is compiled on its own, so its typos show here too.
      if (activeFile !== entryFile && !result.fileErrors?.[activeFile] && !result.error) {
        const alone = bundleTSX({ files, entryFile: activeFile });
        if (alone.fileErrors?.[activeFile]) result = alone;
      }
      const fileErr = result.fileErrors?.[activeFile];
      const d = result.diagnostic;
      if (fileErr) {
        setStatus({ ok: false, message: fileErr, error: { message: d?.message ?? fileErr, line: d?.file === activeFile ? d.line : undefined, column: d?.file === activeFile ? d.column : undefined } });
      } else if (result.error && Object.keys(result.fileErrors ?? {}).length === 0) {
        setStatus({ ok: false, message: result.error, error: null });
      } else {
        setStatus({ ok: true, message: null, error: null });
      }
    }, COMPILE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [files, entryFile, activeFile]);
  return status;
}

/** Files picked from the computer (a folder keeps its subfolders), as card files. */
async function readPickedFiles(list: FileList, fromFolder: boolean): Promise<{ files: Record<string, string>; skipped: string[]; tooBig: string[] }> {
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  const tooBig: string[] = [];
  let total = 0;
  for (const f of Array.from(list)) {
    let path = (fromFolder && f.webkitRelativePath ? f.webkitRelativePath : f.name).replace(/\\/g, "/");
    // A folder comes with its own name first: the card's files start inside it.
    if (fromFolder && path.includes("/")) path = path.slice(path.indexOf("/") + 1);
    const parts = path.split("/");
    if (parts.some((p) => p.startsWith(".") || p === "node_modules" || p === "dist")) continue;
    const lower = path.toLowerCase();
    if (!(CARD_FILE_EXTENSIONS as readonly string[]).some((ext) => lower.endsWith(ext)) || lower.endsWith(".d.ts")) { skipped.push(path); continue; }
    if (f.size > IMPORT_MAX_FILE_BYTES || total + f.size > IMPORT_MAX_TOTAL_BYTES || Object.keys(files).length >= IMPORT_MAX_FILES) { tooBig.push(path); continue; }
    const named = normalizeCardFileName(path);
    if (!named.ok) { skipped.push(path); continue; }
    files[named.name] = await f.text();
    total += f.size;
  }
  return { files, skipped, tooBig };
}

type CheckReport = { ok: boolean; summary: string; errors?: unknown[]; warnings?: unknown[]; loadError?: string };

function issueText(issue: unknown): string {
  if (typeof issue === "string") return issue;
  if (issue && typeof issue === "object") {
    const o = issue as Record<string, unknown>;
    return [o.where, o.message ?? o.error ?? o.text].filter((x) => typeof x === "string" && x).join(": ") || JSON.stringify(issue);
  }
  return String(issue);
}

// ── Root component editor ────────────────────────────────────────────
// Multi-file editor for worlds with rootComponent.files

function RootComponentCodeView() {
  const sealed = useSealedInterface();
  if (sealed) return <SealedInterfaceNote />;
  return <RootComponentCodeViewInner />;
}

function RootComponentCodeViewInner() {
  const { t } = useTranslation("editor");
  const rootComponent = useEditorStore(s => s.worldDraft.rootComponent);
  const updateRootComponent = useEditorStore(s => s.updateRootComponent);
  const serverWorldId = useEditorStore(s => s.serverWorldId);
  const cardName = useEditorStore(s => s.worldDraft.name);

  const entryFile = rootComponent?.entryFile ?? "index.tsx";
  const files = useMemo(() => rootComponent?.files ?? {}, [rootComponent?.files]);
  const [activeFile, setActiveFile] = useState<string>(() => peekPendingCodeJump()?.file ?? entryFile);
  const [jump, setJump] = useState<{ line: number; tick: number } | null>(null);
  const editorApi = useRef<{ search: () => void; focus: () => void } | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [report, setReport] = useState<{ file: string; report?: CheckReport; error?: string } | null>(null);

  // If active file was deleted, fall back to entry file
  const fileExists = activeFile in files;
  useEffect(() => {
    if (!fileExists) setActiveFile(entryFile);
  }, [fileExists, entryFile]);

  // Arriving from the inspector: claim the parked request, and keep listening
  // so a second "open the code" lands while the panel is already open.
  useEffect(() => {
    const claim = (target: { file: string; line: number } | null) => {
      if (!target) return;
      const known = useEditorStore.getState().worldDraft.rootComponent?.files ?? {};
      if (target.file in known) setActiveFile(target.file);
      setJump((prev) => ({ line: target.line, tick: (prev?.tick ?? 0) + 1 }));
    };
    claim(takePendingCodeJump());
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ file?: string; line?: number }>).detail;
      if (detail?.file) claim({ file: detail.file, line: detail.line ?? 1 });
    };
    window.addEventListener("yumina:studio-open-code", onOpen);
    return () => window.removeEventListener("yumina:studio-open-code", onOpen);
  }, []);

  const safeActiveFile = fileExists ? activeFile : entryFile;
  const compile = useCompileStatus(files, entryFile, safeActiveFile);
  const checkable = useMemo(() => new Set([...rulesFileChoices(files), ...realtimeFileChoices(files)]), [files]);

  if (!rootComponent) return (
    <div className="flex h-full w-full items-center justify-center text-muted-foreground/50">
      <p className="text-xs">{t("studio.codeView.selectOrCreate")}</p>
    </div>
  );

  const fileNames = Object.keys(files).sort((a, b) => {
    if (a === entryFile) return -1;
    if (b === entryFile) return 1;
    return a.localeCompare(b);
  });

  const activeFileCode = files[safeActiveFile] ?? "";

  /** Validate a name typed into a prompt(); report why it was refused.
   *  The name came from a native prompt() — there is no field left to anchor
   *  an inline error to, so these go to a toast. */
  const resolveTypedName = (typed: string): string | null => {
    const result = normalizeCardFileName(typed);
    if (!result.ok) {
      if (result.reason !== "empty") {
        feedback.error(
          t(result.reason === "extension"
            ? "studio.codeView.fileBadExtension"
            : "studio.codeView.fileBadPath"),
        );
      }
      return null;
    }
    if (files[result.name] !== undefined) {
      feedback.error(t("studio.codeView.fileExists"));
      return null;
    }
    return result.name;
  };

  const handleAddFile = () => {
    const typed = prompt(t("studio.codeView.newFilePrompt") || "File name (e.g. stat-bar.tsx):");
    if (!typed) return;
    const name = resolveTypedName(typed);
    if (!name) return;
    updateRootComponent({ files: { ...files, [name]: starterCardFile(name) } });
    setActiveFile(name);
  };

  const handleRenameFile = (oldName: string) => {
    const typed = prompt(t("studio.codeView.renamePrompt") || "New file name:", oldName);
    if (!typed || typed === oldName) return;
    const name = resolveTypedName(typed);
    if (!name) return;
    // Rebuild in place so file order holds, and move the entry pointer with the
    // file when the entry itself is being renamed — an entryFile that names a
    // missing file black-screens the card.
    const nextFiles: Record<string, string> = {};
    for (const [key, code] of Object.entries(files)) {
      nextFiles[key === oldName ? name : key] = code;
    }
    updateRootComponent({
      files: nextFiles,
      ...(entryFile === oldName ? { entryFile: name } : {}),
    });
    setActiveFile(name);
  };

  /** Bring files in from the computer: new ones are added, ones with the same name replaced. */
  const importPicked = async (list: FileList | null, fromFolder: boolean) => {
    if (!list || list.length === 0) return;
    const { files: picked, tooBig } = await readPickedFiles(list, fromFolder);
    const names = Object.keys(picked);
    if (names.length === 0) { feedback.error(t("studio.codeView.importNone")); return; }
    const latest = useEditorStore.getState().worldDraft.rootComponent?.files ?? files;
    const added = names.filter((n) => !(n in latest)).length;
    const changed = names.filter((n) => n in latest && latest[n] !== picked[n]).length;
    if (added === 0 && changed === 0) { feedback.notice(t("studio.codeView.importSame")); return; }
    if (changed > 0 && !await confirmAction(t("studio.codeView.importConfirm", { added, changed }), { title: t("studio.codeView.import"), confirmLabel: t("studio.codeView.import") })) return;
    updateRootComponent({ files: { ...latest, ...picked } });
    if (tooBig.length > 0) feedback.error(t("studio.codeView.importTooBig", { names: tooBig.slice(0, 3).join(", ") }));
    else feedback.notice(t("studio.codeView.imported", { count: added + changed }));
    if (!(safeActiveFile in picked) && names.length > 0) setActiveFile(names.includes(entryFile) ? entryFile : names[0]!);
  };

  /** Every file of the card in one zip, folders kept, to work on outside and bring back with 导入文件夹. */
  const exportZip = () => {
    window.dispatchEvent(new Event(FLUSH_PENDING_EDITS_EVENT));
    const latest = useEditorStore.getState().worldDraft.rootComponent?.files ?? files;
    const zipped = zipSync(Object.fromEntries(Object.entries(latest).map(([name, code]) => [name, strToU8(code)])));
    const blob = new Blob([zipped as BlobPart], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(cardName || "card").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60)}.zip`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  /** Play the game file on the game server's sandbox: many random games (turn-based) or 20 seconds of keys (realtime). */
  const runCheck = async () => {
    if (!serverWorldId || checking) return;
    setChecking(true);
    setReport(null);
    try {
      window.dispatchEvent(new Event(FLUSH_PENDING_EDITS_EVENT));
      await useEditorStore.getState().saveDraft();
      const res = await fetch(`/api/studio/${serverWorldId}/check-rules`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: safeActiveFile }),
      });
      const body = await res.json().catch(() => null) as { data?: CheckReport; error?: string } | null;
      if (!res.ok || !body?.data) setReport({ file: safeActiveFile, error: body?.error ?? `HTTP ${res.status}` });
      else setReport({ file: safeActiveFile, report: body.data });
    } catch (e) {
      setReport({ file: safeActiveFile, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setChecking(false);
    }
  };

  const toolButton = "hover-surface flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40";

  return (
    <div className="flex h-full min-h-0 bg-background max-sm:flex-col" data-code-view="">
      {/* File list: a sidebar, or on a phone a strip across the top so the
          code keeps the whole width. */}
      <div className="w-44 shrink-0 overflow-y-auto border-r border-border max-sm:flex max-sm:w-full max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:border-b max-sm:border-r-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2 max-sm:shrink-0 max-sm:border-b-0 max-sm:px-2">
          <span className="text-xs font-medium text-muted-foreground max-sm:hidden">
            {t("studio.codeView.files")}
          </span>
          <button
            onClick={handleAddFile}
            className="hover-surface rounded p-0.5 text-muted-foreground"
            title={t("studio.codeView.addFile") || "Add file"}
            data-code-add-file=""
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {fileNames.map((name) => (
          <button
            key={name}
            onClick={() => setActiveFile(name)}
            data-code-file={name}
            className={`flex w-full items-center gap-2 px-3 py-2 text-xs transition-colors max-sm:w-auto max-sm:shrink-0 ${
              safeActiveFile === name
                ? "active-surface text-foreground"
                : "text-muted-foreground hover-surface"
            }`}
          >
            <FileCode className="h-3.5 w-3.5 shrink-0" />
            <span className="flex-1 truncate text-left font-mono">{name}</span>
            {name === entryFile && (
              <span className="shrink-0 rounded bg-accent px-1 py-0.5 text-[9px] text-muted-foreground">
                entry
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Editor */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5">
          <span className="mr-1 min-w-0 flex-1 truncate font-mono text-xs font-medium text-foreground max-sm:hidden">
            {safeActiveFile}
          </span>
          <span className="flex-1 sm:hidden" />
          {compile && (
            <span className={`mr-1 flex items-center gap-1 text-[10px] ${compile.ok ? "text-green-400" : "text-destructive"}`} data-code-status={compile.ok ? "ok" : "error"}>
              {compile.ok ? <Check className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
              <span className={compile.ok ? "max-sm:hidden" : undefined}>{t(compile.ok ? "studio.codeView.ok" : "studio.codeView.error")}</span>
            </span>
          )}
          {checkable.has(safeActiveFile) && (
            <button type="button" onClick={runCheck} disabled={checking || !serverWorldId} className={toolButton} data-code-check="">
              {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />}
              {t("studio.codeView.check")}
            </button>
          )}
          <button type="button" onClick={() => editorApi.current?.search()} className={toolButton} title={t("studio.codeView.search")} aria-label={t("studio.codeView.search")}>
            <Search className="h-3.5 w-3.5" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={toolButton} data-code-import="" title={t("studio.codeView.import")}>
                <Upload className="h-3.5 w-3.5" />
                <span className="max-md:hidden">{t("studio.codeView.import")}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => folderPicker.current?.click()} data-code-import-folder="">
                <FolderUp className="h-3.5 w-3.5" /> {t("studio.codeView.importFolder")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => filePicker.current?.click()} data-code-import-files="">
                <FileCode className="h-3.5 w-3.5" /> {t("studio.codeView.importFiles")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" onClick={exportZip} className={toolButton} data-code-export="" title={t("studio.codeView.export")}>
            <Download className="h-3.5 w-3.5" />
            <span className="max-md:hidden">{t("studio.codeView.export")}</span>
          </button>
          <a href={DOCS_URLS.cardCode} target="_blank" rel="noreferrer" className={toolButton} data-code-docs="" title={t("studio.codeView.docs")}>
            <BookOpen className="h-3.5 w-3.5" />
            <span className="max-md:hidden">{t("studio.codeView.docs")}</span>
          </a>
          {/* Bundle files belong to the bundle that installed them. */}
          {!safeActiveFile.startsWith("_bundles/") && (
            <button
              onClick={() => handleRenameFile(safeActiveFile)}
              className="hover-surface rounded p-1 text-muted-foreground hover:text-foreground"
              title={t("studio.codeView.renameComponent")}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          {safeActiveFile !== entryFile && (
            <button
              onClick={async () => {
                if (!await confirmAction(t("studio.codeView.confirmDelete"), { tone: "destructive" })) return;
                const newFiles = { ...files };
                delete newFiles[safeActiveFile];
                updateRootComponent({ files: newFiles });
                setActiveFile(entryFile);
              }}
              className="hover-surface rounded p-1 text-muted-foreground hover:text-destructive"
              title={t("studio.codeView.deleteComponent")}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <input ref={filePicker} type="file" multiple accept={CARD_FILE_EXTENSIONS.join(",")} className="hidden" onChange={(e) => { void importPicked(e.target.files, false); e.target.value = ""; }} />
          <input ref={folderPicker} type="file" multiple className="hidden" {...{ webkitdirectory: "" }} onChange={(e) => { void importPicked(e.target.files, true); e.target.value = ""; }} />
        </div>

        <div className="min-h-0 flex-1 bg-muted/30">
          <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>}>
            {/* Typed together: everyone in this file sees the others' typing
                and carets live, and the file never reverts to an older copy. */}
            <CodeEditor
              value={activeFileCode}
              file={safeActiveFile}
              sharedKey={textFieldKey({ kind: "file", name: safeActiveFile })}
              onCommit={(code) => {
                // The files as they are now: others may have changed a different one since this was typed.
                const latest = useEditorStore.getState().worldDraft.rootComponent?.files ?? files;
                updateRootComponent({ files: { ...latest, [safeActiveFile]: code } });
              }}
              error={compile?.error ?? null}
              jump={jump}
              onReady={(api) => { editorApi.current = api; }}
            />
          </Suspense>
        </div>

        {compile && !compile.ok && compile.message && (
          <div className="flex items-start gap-2 border-t border-destructive/30 bg-destructive/5 px-3 py-2" data-code-error="">
            <button
              type="button"
              className="flex-1 whitespace-pre-wrap break-all text-left font-mono text-xs text-destructive"
              onClick={() => compile.error?.line && setJump((prev) => ({ line: compile.error!.line!, tick: (prev?.tick ?? 0) + 1 }))}
            >
              {compile.message}
            </button>
            <CopyErrorButton inline text={compile.message} className="mt-0.5" />
          </div>
        )}

        {report && report.file === safeActiveFile && (
          <div className="max-h-[40%] overflow-y-auto border-t border-border bg-background/95 px-3 py-2 text-xs" data-code-report={report.report?.ok ? "ok" : "error"}>
            <div className="flex items-start gap-2">
              {report.report?.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-green-400" /> : <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />}
              <p className="flex-1 whitespace-pre-wrap font-mono text-foreground/85">{report.error ?? report.report?.loadError ?? report.report?.summary}</p>
              <button type="button" onClick={() => setReport(null)} className="hover-surface rounded p-0.5 text-muted-foreground" aria-label={t("studio.codeView.closeReport")}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {[...(report.report?.errors ?? []).map((e) => ["error", e] as const), ...(report.report?.warnings ?? []).map((w) => ["warn", w] as const)].slice(0, 30).map(([kind, issue], i) => (
              <p key={i} className={`mt-1 whitespace-pre-wrap pl-5 font-mono ${kind === "error" ? "text-destructive" : "text-amber-300/90"}`}>{issueText(issue)}</p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Every world has rootComponent after v19→v20 migration (phase 3). The old
// customUI[]-based editor was deleted in phase 6 — there's nothing to route
// between anymore.
export function CodeViewPanel(_props: IDockviewPanelProps) {
  return <RootComponentCodeView />;
}
