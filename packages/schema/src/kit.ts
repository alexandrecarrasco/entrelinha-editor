import { MarkdownSerializer, type MarkdownSerializerState } from "prosemirror-markdown";
import { Schema, type MarkSpec, type NodeSpec, type Node as PMNode } from "prosemirror-model";
import { coreMarkdownMarks, coreMarkdownNodes } from "./markdown.js";
import { coreMarks, coreNodes } from "./schema.js";
import { checkCoreRules } from "./validate.js";

type NodeWriter = (state: MarkdownSerializerState, node: PMNode, parent: PMNode, index: number) => void;
type MarkWriter = MarkdownSerializer["marks"][string];

/**
 * A piece added to the document model from outside the core: new blocks or marks, how they
 * are written in Markdown, and rules they need. The server and the editor build the same
 * kit from the same extensions, so the server checks exactly what the editor can produce.
 */
export interface Extension {
  /** A unique name, such as "tables". The editor and the server compare these lists. */
  name: string;
  /** New nodes. A block that can stand where a paragraph can uses BLOCK_GROUP as its group. */
  nodes?: Record<string, NodeSpec>;
  marks?: Record<string, MarkSpec>;
  /** How each new node and mark is written in the Markdown export. Every one needs a writer. */
  markdown?: { nodes?: Record<string, NodeWriter>; marks?: Record<string, MarkWriter> };
  /** Rules a content expression cannot state. Throw a RangeError naming the problem. */
  validate?: (doc: PMNode) => void;
}

/** The document model of one installation: the core plus its extensions. */
export interface Kit {
  readonly schema: Schema;
  /** Names of the extensions, in the order they were given. */
  readonly extensions: readonly string[];
  /** An empty document: a blank title and one blank paragraph. */
  createEmptyDoc(title?: string): PMNode;
  /** Parses stored JSON and refuses anything the schema or an extension does not allow. */
  docFromJSON(json: unknown): PMNode;
}

interface Internals {
  validators: Array<(doc: PMNode) => void>;
  serializer: MarkdownSerializer;
}

const INTERNALS = "entrelinha.kit";
const REVIEW_MARKS = ["comment", "insertion", "deletion"];

export function createKit(extensions: readonly Extension[] = []): Kit {
  const nodes: Record<string, NodeSpec> = { ...coreNodes };
  const marks: Record<string, MarkSpec> = { ...coreMarks };
  const nodeWriters: Record<string, NodeWriter> = { ...coreMarkdownNodes };
  const markWriters: Record<string, MarkWriter> = { ...coreMarkdownMarks };
  const names: string[] = [];

  for (const ext of extensions) {
    if (names.includes(ext.name)) throw new Error(`extension "${ext.name}" given twice`);
    names.push(ext.name);
    for (const [name, spec] of Object.entries(ext.nodes ?? {})) {
      if (name in nodes) throw new Error(`extension "${ext.name}": node "${name}" already exists`);
      const writer = ext.markdown?.nodes?.[name];
      if (!writer) throw new Error(`extension "${ext.name}": node "${name}" has no Markdown writer`);
      nodes[name] = spec;
      nodeWriters[name] = writer;
    }
    for (const [name, spec] of Object.entries(ext.marks ?? {})) {
      if (name in marks) throw new Error(`extension "${ext.name}": mark "${name}" already exists`);
      const writer = ext.markdown?.marks?.[name];
      if (!writer) throw new Error(`extension "${ext.name}": mark "${name}" has no Markdown writer`);
      marks[name] = spec;
      markWriters[name] = writer;
    }
  }

  // Review marks go last, so they wrap other marks: {++**new**++}, not **{++new++}**.
  const ordered: Record<string, MarkSpec> = {};
  for (const [name, spec] of Object.entries(marks)) if (!REVIEW_MARKS.includes(name)) ordered[name] = spec;
  for (const name of REVIEW_MARKS) ordered[name] = marks[name]!;
  const schema = new Schema({ nodes, marks: ordered });
  const internals: Internals = {
    validators: extensions.flatMap((ext) => (ext.validate ? [ext.validate] : [])),
    serializer: new MarkdownSerializer(nodeWriters, markWriters),
  };
  schema.cached[INTERNALS] = internals;

  return {
    schema,
    extensions: names,
    createEmptyDoc(title = "") {
      return schema.node("doc", null, [
        schema.node("title", null, title ? [schema.text(title)] : []),
        schema.node("paragraph"),
      ]);
    },
    docFromJSON(json) {
      const doc = schema.nodeFromJSON(json);
      checkDocument(doc);
      return doc;
    },
  };
}

function internalsOf(doc: PMNode): Internals {
  const internals = doc.type.schema.cached[INTERNALS] as Internals | undefined;
  if (!internals) throw new Error("document schema was not made by createKit");
  return internals;
}

/**
 * Checks a document against its schema, the core rules and its extensions' rules.
 * Throws a RangeError naming the first problem found.
 */
export function checkDocument(doc: PMNode): void {
  doc.check();
  checkCoreRules(doc);
  for (const validate of internalsOf(doc).validators) validate(doc);
}

export function isValidDocument(doc: PMNode): boolean {
  try {
    checkDocument(doc);
    return true;
  } catch {
    return false;
  }
}

/** The document as Markdown, with the writers of the kit it was made with. */
export function toMarkdown(doc: PMNode): string {
  return internalsOf(doc).serializer.serialize(doc, { tightLists: true });
}
