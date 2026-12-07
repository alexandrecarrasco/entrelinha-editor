import { useEditorEffect, useEditorState } from "@handlewithcare/react-prosemirror";
import { Bold, Code, Italic } from "lucide-react";
import { TextSelection } from "prosemirror-state";
import { useRef, useState, type ReactNode } from "react";
import { markActive, toggleCode, toggleEm, toggleStrong } from "../editor/commands.js";
import { Tool } from "./Toolbar.js";

/**
 * A small bar that floats above selected text: formatting for people who can edit, and
 * whatever `children` adds (the comment button). Lives inside `.paper`.
 */
export function SelectionBubble({ canFormat, children }: { canFormat: boolean; children?: ReactNode }) {
  const state = useEditorState();
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const selection = state?.selection;
  const show = Boolean(selection && selection instanceof TextSelection && !selection.empty && selection.$from.parent.type.name !== "code_block");

  useEditorEffect(
    (view) => {
      const paper = root.current?.closest<HTMLElement>(".paper") ?? null;
      if (!view || !show || !paper) return;
      const { from, to } = view.state.selection;
      const start = view.coordsAtPos(from);
      const end = view.coordsAtPos(to, -1);
      const box = paper.getBoundingClientRect();
      const sameLine = Math.abs(start.top - end.top) < 4;
      const centre = sameLine ? (start.left + end.right) / 2 : (box.left + box.right) / 2;
      const next = {
        left: Math.round(Math.min(Math.max(centre - box.left, 90), box.width - 90)),
        top: Math.round(start.top - box.top - 46),
      };
      setPlace((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
    },
    [state, show],
  );

  const is = (name: string) => (state ? markActive(state, name) : false);
  return (
    <div ref={root} className="bubble-anchor" style={show && place ? { left: place.left, top: place.top } : { display: "none" }}>
      {show && (
        <div className="bubble" role="toolbar" aria-label="Selection">
          {canFormat && (
            <>
              <Tool command={toggleStrong} active={is("strong")} label="Bold selection">
                <Bold size={16} strokeWidth={2.4} aria-hidden="true" />
              </Tool>
              <Tool command={toggleEm} active={is("em")} label="Italic selection">
                <Italic size={16} strokeWidth={2.4} aria-hidden="true" />
              </Tool>
              <Tool command={toggleCode} active={is("code")} label="Code selection">
                <Code size={16} strokeWidth={2.4} aria-hidden="true" />
              </Tool>
            </>
          )}
          {children}
        </div>
      )}
    </div>
  );
}
