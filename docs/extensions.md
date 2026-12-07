# Building on entrelinha

> Status: experimental. These APIs will change until someone outside this repository
> builds on them. Pin exact versions.

entrelinha is split so its parts can be used without the rest:

| Package | Use it for |
| --- | --- |
| `@entrelinha/schema` | The document model: `createKit`, validation, Markdown export, suggestion mode (`suggestSteps`, `suggestEdits`, `resolveSuggestions`), permissions. No server, no browser needed. |
| `@entrelinha/ext-tables` | Tables, as an extension. Also the worked example of how to write one. |
| `@entrelinha/server` | The HTTP and WebSocket server: steps authority, login, comments, versions, agents. |
| `@entrelinha/web` | The editor application (React). |

[`examples/agent-review`](../examples/agent-review) uses only the first two: it defines
its own extension, has a stand-in AI agent propose edits, and decides which to keep.

## The kit

A kit is the document model of one installation: the core blocks and marks, plus
extensions.

```ts
import { createKit, toMarkdown } from "@entrelinha/schema";
import { tables } from "@entrelinha/ext-tables";

const kit = createKit([tables]);
const doc = kit.docFromJSON(json); // throws if the document breaks any rule
console.log(toMarkdown(doc));
```

Functions that take a document (`toMarkdown`, `checkDocument`, `suggestSteps`, …) find
its kit through the document's schema, so they need no kit argument. Documents from
different kits do not mix.

The server and the editor must build their kits from the same extensions, in the same
order. The server sends its list when an editor connects; the editor refuses to open the
document if the lists differ.

## Writing an extension

An extension has a model half (loaded by the server and the editor) and, optionally, an
editor half (loaded only in the browser).

### Model half: `Extension`

```ts
import { BLOCK_GROUP, type Extension } from "@entrelinha/schema";

export const highlight: Extension = {
  name: "highlight",
  marks: {
    highlight: { parseDOM: [{ tag: "mark" }], toDOM: () => ["mark", 0] },
  },
  markdown: { marks: { highlight: { open: "==", close: "==", mixable: true } } },
  validate(doc) {
    // Rules a content expression cannot state. Throw a RangeError to refuse the document.
  },
};
```

- `nodes` and `marks` are ProseMirror specs. A block that may stand where a paragraph can
  uses `BLOCK_GROUP` as its group.
- Every node and mark needs a Markdown writer, so export never fails. A block whose
  content must stay on one line (like a table cell) writes it inside `writeOnOneLine`.
- Validate attributes: the server builds documents from what clients send. An attribute
  `validate` function throws for a bad value (see the span checks in `ext-tables`).
- Review marks (comments and suggestions) always wrap other marks, whatever order
  extensions are given in.

### Editor half: `EditorExtension`

```ts
import type { EditorExtension } from "@entrelinha/schema";

export const tablesEditor: EditorExtension = {
  extension: tables,
  plugins: (schema) => [tableEditing(), keymap({ Tab: goToNextCell(1) })],
  toolbar: (schema) => [
    { key: "table", label: "Table", title: "Insert table", icon: TABLE_ICON, run: insertTable() },
    { key: "row", label: "Add row below", title: "Add row below", run: addRowAfter, menu: "Table", hideWhenUnavailable: true },
  ],
};
```

- Plugins run before the core ones, so an extension's keys win where it applies.
- A toolbar item with `hideWhenUnavailable` shows only where its command can run.
- `icon` draws the button: SVG elements on a 24×24 grid, as `[tag, attributes]` pairs, the
  format of [Lucide](https://lucide.dev) icons. Without one, the button shows `label`.
- Items with the same `menu` go in one dropdown with that name (tables put their row and
  column commands in a "Table" menu that appears inside a table).
- CSS ships as a file in the package (`@entrelinha/ext-tables/tables.css`); the
  application imports it.

### Installing it

Two lists, which must match:

- `packages/server/src/extensions.ts`: the model halves.
- `packages/web/src/extensions.ts`: the editor halves, and the CSS import in `main.tsx`.

Adding an extension is safe. Removing one makes every document that uses it fail to load.

### Suggestion mode

Suggestions cover text. Typing inside an extension's blocks (a table cell, for example)
works as a suggestion with nothing extra to do. Structural changes (adding a table row)
cannot be suggested; in Suggesting mode the editor refuses them and says so.

## What adding tables changed in the core

Tables were added from outside, then every change the core needed was recorded. This is
the list to shrink.

| Needed by tables | Change in the core |
| --- | --- |
| New nodes without editing the schema file | The fixed schema became `createKit(extensions)` |
| Cells written on one Markdown line | `writeOnOneLine`: escapes `\|`, turns line breaks into `<br>` |
| Editor commands working with any schema | Commands look node and mark types up by name in the state's schema |
| Cell selections | The click-then-type fix only acts on plain text selections |
| Toolbar buttons | `ToolbarItem`: icons, buttons that appear only where they apply, dropdown menus |
| Server and editor agreeing | The extension list is sent on connect and compared |
| Readable suggestion Markdown inside other marks | Review marks are ranked last |

Not done yet:

- **Node views from extensions.** Blocks with their own controls (like the callout's
  kind menu) still need code in the application.
- **The editor as a component.** It only exists inside the application today.
- **Published packages.** Nothing is on npm; use this repository as a workspace.
