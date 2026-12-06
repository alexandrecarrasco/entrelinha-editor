import { MarkdownSerializer, type MarkdownSerializerState } from "prosemirror-markdown";
import type { Mark, Node as PMNode } from "prosemirror-model";
import { assetUrl } from "./schema.js";

/**
 * Markdown export. Pending suggestions are kept, written in CriticMarkup
 * ({++inserted++} and {--deleted--}), so nothing under review is lost.
 * Comments are not exported.
 */
const serializer = new MarkdownSerializer(
  {
    title(state, node) {
      state.write("# ");
      state.renderInline(node);
      state.closeBlock(node);
    },
    paragraph(state, node) {
      state.renderInline(node);
      state.closeBlock(node);
    },
    heading(state, node) {
      // The title is the only level-1 heading in the export.
      state.write("#".repeat((node.attrs.level as number) + 1) + " ");
      state.renderInline(node);
      state.closeBlock(node);
    },
    blockquote(state, node) {
      state.wrapBlock("> ", null, node, () => state.renderContent(node));
    },
    callout(state, node) {
      state.wrapBlock("> ", `> [!${String(node.attrs.kind).toUpperCase()}]\n> `, node, () =>
        state.renderContent(node),
      );
    },
    code_block(state, node) {
      const fence = node.textContent.includes("```") ? "~~~~" : "```";
      state.write(fence + (node.attrs.language as string) + "\n");
      state.text(node.textContent, false);
      state.ensureNewLine();
      state.write(fence);
      state.closeBlock(node);
    },
    bullet_list(state, node) {
      state.renderList(node, "  ", () => "- ");
    },
    ordered_list(state, node) {
      const start = node.attrs.start as number;
      const width = String(start + node.childCount - 1).length;
      state.renderList(node, " ".repeat(width + 2), (i) => {
        const n = String(start + i);
        return " ".repeat(width - n.length) + n + ". ";
      });
    },
    list_item(state, node) {
      state.renderContent(node);
    },
    image(state, node) {
      const { asset_id, alt, caption } = node.attrs as { asset_id: string; alt: string; caption: string };
      const title = caption ? ` "${caption.replace(/"/g, '\\"')}"` : "";
      state.write(`![${state.esc(alt)}](${assetUrl(asset_id)}${title})`);
      state.closeBlock(node);
    },
    horizontal_rule(state, node) {
      state.write("---");
      state.closeBlock(node);
    },
    hard_break(state, node, parent, index) {
      for (let i = index + 1; i < parent.childCount; i++) {
        if (parent.child(i).type !== node.type) {
          // Through text(), not write(): write() bypasses the inline buffer and
          // lands before the text already rendered in this paragraph.
          state.text("\\\n", false);
          return;
        }
      }
    },
    text(state, node) {
      state.text(node.text ?? "");
    },
  },
  {
    em: { open: "*", close: "*", mixable: true, expelEnclosingWhitespace: true },
    strong: { open: "**", close: "**", mixable: true, expelEnclosingWhitespace: true },
    link: {
      open: "[",
      close: (_state: MarkdownSerializerState, mark: Mark) => `](${String(mark.attrs.href)})`,
    },
    code: { open: "`", close: "`", escape: false },
    comment: { open: "", close: "" },
    insertion: { open: "{++", close: "++}" },
    deletion: { open: "{--", close: "--}" },
  },
);

export function toMarkdown(doc: PMNode): string {
  return serializer.serialize(doc, { tightLists: true });
}
