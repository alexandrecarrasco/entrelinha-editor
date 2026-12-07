import { useEditorEventCallback, useEditorState } from "@handlewithcare/react-prosemirror";
import type { ToolbarIcon, ToolbarItem } from "@entrelinha/schema";
import {
  Bold,
  Check,
  ChevronDown,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Info,
  Italic,
  Link,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  SquareCode,
  Undo2,
  Unlink,
  type LucideIcon,
} from "lucide-react";
import type { Command, EditorState } from "prosemirror-state";
import { createElement, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api.js";
import { EDITOR_EXTENSIONS, kit } from "../extensions.js";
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

const ICON_SIZE = 18;
const STROKE = 2;

/** Keyboard shortcuts as people on this machine write them. */
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
function keys(shortcut: string) {
  return MAC ? shortcut.replace("Ctrl+", "⌘").replace("Shift+", "⇧") : shortcut;
}

/** An extension's icon, drawn like the Lucide ones. */
const ICON_TAGS = new Set(["path", "rect", "line", "circle", "polyline"]);
function ExtensionIcon({ icon }: { icon: ToolbarIcon }) {
  return (
    <svg
      width={ICON_SIZE}
      height={ICON_SIZE}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icon.filter(([tag]) => ICON_TAGS.has(tag)).map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

function Glyph({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon size={ICON_SIZE} strokeWidth={STROKE} aria-hidden="true" />;
}

/**
 * A toolbar button. Its accessible name is `label`, with the shortcut in brackets when there
 * is one; the tooltip shows both.
 */
function Tool({
  command,
  active = false,
  label,
  shortcut,
  children,
}: {
  command: Command;
  active?: boolean;
  label: string;
  shortcut?: string;
  children: ReactNode;
}) {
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
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={active}
      data-tip={label}
      data-kbd={shortcut ? keys(shortcut) : undefined}
      disabled={!enabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {children}
    </button>
  );
}

/** A button that opens a panel below it; closes on Escape, outside clicks, or `close()`. */
function Popover({
  label,
  tip,
  className = "",
  disabled,
  active,
  button,
  children,
}: {
  label: string;
  tip?: string;
  className?: string;
  disabled?: boolean;
  active?: boolean;
  button: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  return (
    <div className="popover-anchor" ref={root}>
      <button
        type="button"
        className={`tool ${className} ${active || open ? "active" : ""}`}
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-tip={open ? undefined : tip}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      {open && (
        <div className="popover" id={id}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** One choice in a dropdown menu. */
function MenuItem({
  command,
  icon,
  label,
  checked,
  close,
  className,
}: {
  command: Command;
  icon: ReactNode;
  label: string;
  checked?: boolean;
  close: () => void;
  className?: string;
}) {
  const state = useEditorState();
  const run = useEditorEventCallback((view) => {
    if (!view) return;
    command(view.state, view.dispatch, view);
    close();
    view.focus();
  });
  return (
    <button
      type="button"
      className={`menu-item ${className ?? ""}`}
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      disabled={!state || (!checked && !command(state))}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      <span className="menu-icon">{icon}</span>
      <span className="menu-label">{label}</span>
      {checked && <Check className="menu-check" size={16} strokeWidth={2.5} aria-hidden="true" />}
    </button>
  );
}

const BLOCK_TYPES: Array<{ key: string; label: string; icon: LucideIcon; command: Command; is: (s: EditorState) => boolean }> = [
  { key: "p", label: "Text", icon: Pilcrow, command: setParagraph, is: (s) => blockActive(s, "paragraph") },
  { key: "h1", label: "Heading 1", icon: Heading1, command: setHeading(1), is: (s) => blockActive(s, "heading", { level: 1 }) },
  { key: "h2", label: "Heading 2", icon: Heading2, command: setHeading(2), is: (s) => blockActive(s, "heading", { level: 2 }) },
  { key: "h3", label: "Heading 3", icon: Heading3, command: setHeading(3), is: (s) => blockActive(s, "heading", { level: 3 }) },
  { key: "code", label: "Code block", icon: SquareCode, command: setCodeBlock, is: (s) => blockActive(s, "code_block") },
];

function BlockTypeMenu() {
  const state = useEditorState();
  const current = state ? BLOCK_TYPES.find((t) => t.is(state)) : undefined;
  const usable = state ? BLOCK_TYPES.some((t) => t.is(state) || t.command(state)) : false;
  return (
    <Popover
      label={`Block type: ${current?.label ?? "mixed"}`}
      tip="Turn into"
      className="block-type"
      disabled={!usable}
      button={
        <>
          <span className="block-type-label">{current?.label ?? (state?.selection.$from.parent.type.name === "title" ? "Title" : "—")}</span>
          <ChevronDown size={14} strokeWidth={2.5} aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        <div role="menu" aria-label="Turn into">
          {BLOCK_TYPES.map((t) => (
            <MenuItem
              key={t.key}
              command={t.command}
              icon={<Glyph icon={t.icon} />}
              label={t.label}
              checked={current === t}
              close={close}
              className={`preview-${t.key}`}
            />
          ))}
        </div>
      )}
    </Popover>
  );
}

function LinkTool() {
  const state = useEditorState();
  const active = state ? markActive(state, "link") : false;
  const [href, setHref] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const apply = useEditorEventCallback((view, value: string | null) => {
    if (!view) return false;
    try {
      if (!setLink(value)(view.state)) return false;
      setLink(value)(view.state, view.dispatch);
    } catch {
      return false;
    }
    view.focus();
    return true;
  });
  const usable = Boolean(state && (active || !state.selection.empty));
  return (
    <Popover
      label="Link"
      tip={active ? "Edit link" : "Link"}
      active={active}
      disabled={!usable}
      button={<Glyph icon={Link} />}
    >
      {(close) => {
        function submit(e: FormEvent) {
          e.preventDefault();
          const value = href.trim();
          if (!value) return;
          if (apply(value)) {
            setHref("");
            setProblem(null);
            close();
          } else setProblem("Use an http, https or mailto address.");
        }
        return (
          <form className="link-form" onSubmit={submit}>
            <input
              autoFocus
              type="text"
              inputMode="url"
              placeholder="Paste a link…"
              aria-label="Link address"
              value={href}
              onChange={(e) => {
                setHref(e.target.value);
                setProblem(null);
              }}
            />
            <button type="submit" className="primary" disabled={!href.trim()}>
              Apply
            </button>
            {active && (
              <button
                type="button"
                className="tool"
                aria-label="Remove link"
                data-tip="Remove link"
                onClick={() => {
                  apply(null);
                  close();
                }}
              >
                <Glyph icon={Unlink} />
              </button>
            )}
            {problem && <p className="link-problem">{problem}</p>}
          </form>
        );
      }}
    </Popover>
  );
}

function ImageTool() {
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
        aria-label="Image"
        data-tip="Image"
        disabled={!state || !insertImage("x")(state)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => input.current?.click()}
      >
        <Glyph icon={Image} />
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

/** The extensions' items: loose buttons, and one dropdown per `menu` name. */
const EXTENSION_ITEMS = EDITOR_EXTENSIONS.flatMap((e) => e.toolbar?.(kit.schema) ?? []);

function ExtensionTools() {
  const state = useEditorState();
  if (EXTENSION_ITEMS.length === 0) return null;
  const shown = (item: ToolbarItem) => !item.hideWhenUnavailable || Boolean(state && item.run(state));
  const loose = EXTENSION_ITEMS.filter((item) => !item.menu && shown(item));
  const menus = [...new Set(EXTENSION_ITEMS.flatMap((item) => (item.menu ? [item.menu] : [])))]
    .map((name) => ({ name, items: EXTENSION_ITEMS.filter((item) => item.menu === name && shown(item)) }))
    .filter((menu) => menu.items.length > 0);
  return (
    <>
      {loose.map((item) => (
        <Tool key={item.key} command={item.run} active={state ? (item.active?.(state) ?? false) : false} label={item.title}>
          {item.icon ? <ExtensionIcon icon={item.icon} /> : <span className="tool-text">{item.label}</span>}
        </Tool>
      ))}
      {menus.map((menu) => (
        <Popover
          key={menu.name}
          label={`${menu.name} options`}
          tip={menu.name}
          className="context-menu-button"
          button={
            <>
              <span>{menu.name}</span>
              <ChevronDown size={14} strokeWidth={2.5} aria-hidden="true" />
            </>
          }
        >
          {(close) => (
            <div role="menu" aria-label={menu.name}>
              {menu.items.map((item) => (
                <MenuItem
                  key={item.key}
                  command={item.run}
                  icon={item.icon ? <ExtensionIcon icon={item.icon} /> : null}
                  label={item.title}
                  close={close}
                  className={item.key.endsWith("delete") ? "danger" : ""}
                />
              ))}
            </div>
          )}
        </Popover>
      ))}
    </>
  );
}

const Divider = () => <span className="sep" aria-hidden="true" />;

export function Toolbar({ extra }: { extra?: ReactNode }) {
  const state = useEditorState();
  const is = (name: string) => (state ? markActive(state, name) : false);
  return (
    <div className="toolbar-dock">
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        <div className="tool-group">
          <Tool command={undo} label="Undo" shortcut="Ctrl+Z">
            <Glyph icon={Undo2} />
          </Tool>
          <Tool command={redo} label="Redo" shortcut="Ctrl+Shift+Z">
            <Glyph icon={Redo2} />
          </Tool>
        </div>
        <Divider />
        <BlockTypeMenu />
        <Divider />
        <div className="tool-group">
          <Tool command={toggleStrong} active={is("strong")} label="Bold" shortcut="Ctrl+B">
            <Glyph icon={Bold} />
          </Tool>
          <Tool command={toggleEm} active={is("em")} label="Italic" shortcut="Ctrl+I">
            <Glyph icon={Italic} />
          </Tool>
          <Tool command={toggleCode} active={is("code")} label="Code" shortcut="Ctrl+E">
            <Glyph icon={Code} />
          </Tool>
          <LinkTool />
        </div>
        <Divider />
        <div className="tool-group">
          <Tool command={wrapBulletList} label="Bullet list">
            <Glyph icon={List} />
          </Tool>
          <Tool command={wrapOrderedList} label="Numbered list">
            <Glyph icon={ListOrdered} />
          </Tool>
          <Tool command={wrapBlockquote} label="Quote">
            <Glyph icon={Quote} />
          </Tool>
          <Tool command={wrapCallout("info")} label="Callout">
            <Glyph icon={Info} />
          </Tool>
          <Tool command={insertHorizontalRule} label="Divider">
            <Glyph icon={Minus} />
          </Tool>
          <ImageTool />
          <ExtensionTools />
        </div>
        {extra && (
          <>
            <span className="toolbar-spacer" />
            {extra}
          </>
        )}
      </div>
    </div>
  );
}

/** The toolbar for people who can only comment: the comment button alone. */
export function CommentOnlyToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="toolbar-dock">
      <div className="toolbar compact" role="toolbar" aria-label="Comment">
        {children}
      </div>
    </div>
  );
}
