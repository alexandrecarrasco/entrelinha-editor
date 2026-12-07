import { useEditorEventCallback, useEditorState } from "@handlewithcare/react-prosemirror";
import { schema } from "@entrelinha/schema";
import type { Command } from "prosemirror-state";
import { useRef, type ReactNode } from "react";
import { api } from "../api.js";
import {
  blockActive,
  insertHorizontalRule,
  insertImage,
  markActive,
  redo,
  setCodeBlock,
  setHeading,
  setLink,
  setParagraph,
  toggleCode,
  toggleEm,
  toggleStrong,
  undo,
  wrapBlockquote,
  wrapBulletList,
  wrapCallout,
  wrapOrderedList,
} from "../editor/commands.js";

function Button({ command, active, title, children }: { command: Command; active?: boolean; title: string; children: ReactNode }) {
  const state = useEditorState();
  const run = useEditorEventCallback((view) => {
    if (!view) return;
    command(view.state, view.dispatch, view);
    view.focus();
  });
  const enabled = state ? command(state) : false;
  return (
    <button
      type="button"
      className={active ? "tool active" : "tool"}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={!enabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {children}
    </button>
  );
}

function BlockTypeSelect() {
  const state = useEditorState();
  const run = useEditorEventCallback((view, value: string) => {
    if (!view) return;
    const command = value === "p" ? setParagraph : value === "code" ? setCodeBlock : setHeading(Number(value[1]) as 1 | 2 | 3);
    command(view.state, view.dispatch, view);
    view.focus();
  });
  let current = "";
  if (state) {
    if (blockActive(state, schema.nodes.paragraph)) current = "p";
    else if (blockActive(state, schema.nodes.code_block)) current = "code";
    for (const level of [1, 2, 3]) if (blockActive(state, schema.nodes.heading, { level })) current = `h${level}`;
  }
  return (
    <select className="tool-select" aria-label="Block type" value={current} onChange={(e) => run(e.target.value)}>
      <option value="" disabled>
        —
      </option>
      <option value="p">Text</option>
      <option value="h1">Heading 1</option>
      <option value="h2">Heading 2</option>
      <option value="h3">Heading 3</option>
      <option value="code">Code</option>
    </select>
  );
}

function LinkButton() {
  const state = useEditorState();
  const active = state ? markActive(state, schema.marks.link) : false;
  const run = useEditorEventCallback((view) => {
    if (!view) return;
    if (markActive(view.state, schema.marks.link)) {
      setLink(null)(view.state, view.dispatch);
    } else {
      const href = prompt("Link address (https://…)");
      if (href) {
        if (!setLink(href.trim())(view.state)) return;
        try {
          setLink(href.trim())(view.state, view.dispatch);
        } catch {
          alert("Only http, https and mailto links are allowed.");
        }
      }
    }
    view.focus();
  });
  return (
    <button
      type="button"
      className={active ? "tool active" : "tool"}
      title="Link (select text first)"
      aria-label="Link"
      disabled={!state || (!active && state.selection.empty)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      🔗
    </button>
  );
}

function ImageButton() {
  const input = useRef<HTMLInputElement>(null);
  const state = useEditorState();
  const insert = useEditorEventCallback(async (view, file: File) => {
    if (!view) return;
    try {
      const { id } = await api<{ id: string }>("/api/assets", { method: "POST", body: file, headers: { "content-type": file.type } });
      insertImage(id, file.name.replace(/\.\w+$/, ""))(view.state, view.dispatch);
    } catch (error) {
      alert(`Upload failed: ${(error as Error).message}`);
    }
  });
  return (
    <>
      <button
        type="button"
        className="tool"
        title="Image"
        aria-label="Image"
        disabled={!state || !insertImage("x")(state)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => input.current?.click()}
      >
        🖼
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void insert(file);
          e.target.value = "";
        }}
      />
    </>
  );
}

export function Toolbar({ extra }: { extra?: ReactNode }) {
  const state = useEditorState();
  const is = (type: keyof typeof schema.marks) => (state ? markActive(state, schema.marks[type]!) : false);
  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting">
      <Button command={undo} title="Undo (Ctrl+Z)">↶</Button>
      <Button command={redo} title="Redo (Ctrl+Shift+Z)">↷</Button>
      <span className="sep" />
      <BlockTypeSelect />
      <span className="sep" />
      <Button command={toggleStrong} active={is("strong")} title="Bold (Ctrl+B)">
        <b>B</b>
      </Button>
      <Button command={toggleEm} active={is("em")} title="Italic (Ctrl+I)">
        <i>I</i>
      </Button>
      <Button command={toggleCode} active={is("code")} title="Code (Ctrl+E)">
        <code>{"</>"}</code>
      </Button>
      <LinkButton />
      <span className="sep" />
      <Button command={wrapBulletList} title="Bullet list">•</Button>
      <Button command={wrapOrderedList} title="Numbered list">1.</Button>
      <Button command={wrapBlockquote} title="Quote">❝</Button>
      <Button command={wrapCallout("info")} title="Callout">ⓘ</Button>
      <Button command={insertHorizontalRule} title="Divider">―</Button>
      <ImageButton />
      {extra}
    </div>
  );
}
