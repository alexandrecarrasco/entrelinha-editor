import type { Extension } from "@entrelinha/schema";
import { tables } from "@entrelinha/ext-tables";

/**
 * The extensions this installation's documents use. The editor loads the editor half of
 * the same extensions (packages/web/src/extensions.ts); it refuses to open documents when
 * the two lists differ.
 *
 * Removing an extension makes every document that uses it fail to load. Add, don't remove.
 */
export const EXTENSIONS: Extension[] = [tables];
