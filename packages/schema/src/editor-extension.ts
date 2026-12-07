import type { Schema } from "prosemirror-model";
import type { Command, EditorState, Plugin } from "prosemirror-state";
import type { Extension } from "./kit.js";

/** A button an extension adds to the editor's toolbar. */
export interface ToolbarItem {
  key: string;
  /** Short text or symbol shown on the button. */
  label: string;
  /** Tooltip and accessible name. */
  title: string;
  run: Command;
  /** Shown as pressed when true. */
  active?: (state: EditorState) => boolean;
  /** Hide the button where `run` cannot apply, instead of greying it out. */
  hideWhenUnavailable?: boolean;
}

/**
 * The editor half of an extension: what the browser needs on top of the model.
 * Only types live here, so the server never loads editor code.
 */
export interface EditorExtension {
  /** The model half, shared with the server. */
  extension: Extension;
  /** Plugins: keys, input rules, behaviour. They run before the core ones. */
  plugins?: (schema: Schema) => Plugin[];
  toolbar?: (schema: Schema) => ToolbarItem[];
}
