import { createKit, type EditorExtension } from "@entrelinha/schema";
import { tablesEditor } from "@entrelinha/ext-tables/editor";

/**
 * The extensions this editor loads: the editor half of the server's list
 * (packages/server/src/extensions.ts), in the same order. Their CSS is imported in main.tsx.
 */
export const EDITOR_EXTENSIONS: EditorExtension[] = [tablesEditor];

/** The document model, identical to the server's. */
export const kit = createKit(EDITOR_EXTENSIONS.map((e) => e.extension));
