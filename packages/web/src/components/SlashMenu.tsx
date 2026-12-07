import { useEditorEffect, useEditorEventCallback, useEditorState } from "@handlewithcare/react-prosemirror";
import { Code, Heading1, Heading2, Heading3, Info, List, ListOrdered, Minus, Quote, type LucideIcon } from "lucide-react";
import type { Command } from "prosemirror-state";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  insertHorizontalRule,
  setCodeBlock,
  setHeading,
  wrapBlockquote,
  wrapBulletList,
  wrapCallout,
  wrapOrderedList,
} from "../editor/commands.js";
import { slashKeys, slashQuery } from "../editor/slashMenu.js";
import { EDITOR_EXTENSIONS, kit } from "../extensions.js";
import { ExtensionIcon } from "./Toolbar.js";

interface Entry {
  key: string;
  label: string;
  hint: string;
  words: string;
  icon: ReactNode;
  command: Command;
}

const glyph = (Icon: LucideIcon) => <Icon size={18} strokeWidth={2} aria-hidden="true" />;

const ENTRIES: Entry[] = [
  { key: "h1", label: "Heading 1", hint: "Big section heading", words: "heading 1 h1 title", icon: glyph(Heading1), command: setHeading(1) },
  { key: "h2", label: "Heading 2", hint: "Medium heading", words: "heading 2 h2", icon: glyph(Heading2), command: setHeading(2) },
  { key: "h3", label: "Heading 3", hint: "Small heading", words: "heading 3 h3", icon: glyph(Heading3), command: setHeading(3) },
  { key: "ul", label: "Bullet list", hint: "A simple list", words: "bullet list unordered", icon: glyph(List), command: wrapBulletList },
  { key: "ol", label: "Numbered list", hint: "A list with numbers", words: "numbered ordered list", icon: glyph(ListOrdered), command: wrapOrderedList },
  { key: "quote", label: "Quote", hint: "Someone's words", words: "quote blockquote", icon: glyph(Quote), command: wrapBlockquote },
  { key: "callout", label: "Callout", hint: "A note that stands out", words: "callout note info warning", icon: glyph(Info), command: wrapCallout("info") },
  { key: "code", label: "Code block", hint: "Code, kept as typed", words: "code block pre", icon: glyph(Code), command: setCodeBlock },
  { key: "hr", label: "Divider", hint: "A line between sections", words: "divider rule line hr", icon: glyph(Minus), command: insertHorizontalRule },
  // What extensions insert (their loose toolbar buttons, not their context menus).
  ...EDITOR_EXTENSIONS.flatMap((e) => e.toolbar?.(kit.schema) ?? [])
    .filter((item) => !item.menu)
    .map((item) => ({
      key: `ext-${item.key}`,
      label: item.label,
      hint: item.title,
      words: `${item.label} ${item.title}`.toLowerCase(),
      icon: item.icon ? <ExtensionIcon icon={item.icon} /> : null,
      command: item.run,
    })),
];

/** The tallest the menu gets, in pixels (matches `.slash-menu` in the stylesheet). */
const MENU_HEIGHT = 320;

/** The menu that opens when "/" is typed in an empty paragraph. Lives inside `.paper`. */
export function SlashMenu() {
  const state = useEditorState();
  const found = state ? slashQuery(state) : null;
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const [place, setPlace] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const open = found !== null && dismissedAt !== found.from;
  const entries = found ? ENTRIES.filter((e) => found.query.split(" ").every((w) => e.words.includes(w) || e.label.toLowerCase().includes(w))) : [];
  const usable = state ? entries.filter((e) => canRunAfterClearing(e.command)) : [];
  const active = Math.min(index, Math.max(0, usable.length - 1));

  /** Whether the entry would apply once the "/query" text is gone. */
  function canRunAfterClearing(command: Command) {
    if (!state || !found) return false;
    const cleared = state.apply(state.tr.delete(found.from, found.to));
    return command(cleared);
  }

  useEffect(() => {
    if (!found) setDismissedAt(null);
  }, [found === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setIndex(0), [found?.query]);

  // Arrowing past the visible part of the list brings the choice into view.
  useEffect(() => {
    if (open) root.current?.querySelector(".menu-item.current")?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const run = useEditorEventCallback((view, entry: Entry) => {
    if (!view) return;
    const query = slashQuery(view.state);
    if (!query) return;
    view.dispatch(view.state.tr.delete(query.from, query.to));
    entry.command(view.state, view.dispatch, view);
    view.focus();
  });

  // Keys go to the menu while it is open and has something to offer.
  const live = useRef({ open, usable, active, from: found?.from ?? null });
  live.current = { open, usable, active, from: found?.from ?? null };
  useEffect(() => {
    slashKeys.handler = (event) => {
      const now = live.current;
      if (!now.open) return false;
      if (event.key === "Escape") {
        setDismissedAt(now.from);
        return true;
      }
      if (now.usable.length === 0) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setIndex((now.active + step + now.usable.length) % now.usable.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        run(now.usable[now.active]!);
        return true;
      }
      return false;
    };
    return () => {
      slashKeys.handler = null;
    };
  }, [run]);

  useEditorEffect(
    (view) => {
      const paper = root.current?.closest<HTMLElement>(".paper") ?? null;
      if (!view || !open || !found || !paper) return;
      const caret = view.coordsAtPos(found.from);
      const box = paper.getBoundingClientRect();
      // Opens downwards, or upwards when the window ends too soon below the cursor.
      const up = caret.bottom + MENU_HEIGHT + 16 > window.innerHeight && caret.top > MENU_HEIGHT + 16;
      const next = {
        left: Math.round(caret.left - box.left),
        top: Math.round((up ? caret.top - 6 : caret.bottom + 6) - box.top),
        up,
      };
      setPlace((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.up === next.up ? prev : next));
    },
    [state, open],
  );

  return (
    <div ref={root} className={`slash-anchor${place?.up ? " up" : ""}`} style={open && place ? { left: place.left, top: place.top } : { display: "none" }}>
      {open && (
        <div className="popover slash-menu" role="listbox" aria-label="Insert a block">
          {usable.length === 0 ? (
            <p className="meta slash-empty">No block matches. Press Esc to keep typing.</p>
          ) : (
            usable.map((entry, i) => (
              <button
                key={entry.key}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`menu-item${i === active ? " current" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setIndex(i)}
                onClick={() => run(entry)}
              >
                <span className="menu-icon">{entry.icon}</span>
                <span className="menu-label">
                  {entry.label}
                  <small>{entry.hint}</small>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
