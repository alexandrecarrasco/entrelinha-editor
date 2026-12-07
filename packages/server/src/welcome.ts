import { newUuid, type Kit } from "@entrelinha/schema";
import type { Pool } from "pg";
import { transaction } from "./db.js";

/**
 * The welcome document: on a new installation, each person's first login gives them a
 * document that shows what entrelinha does, with a suggestion and a comment already in it.
 * Both come from "entrelinha guide", an agent nobody can log in as.
 */

/** Marks the guide's row. Real agent tokens are stored as SHA-256 hex, which never matches. */
const GUIDE_TOKEN_HASH = "unusable:entrelinha-guide";
export const GUIDE_NAME = "entrelinha guide";

interface Ids {
  guideId: string;
  threadId: string;
  suggestionId: string;
  createdAt: string;
}

const text = (value: string, marks?: object[]) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const item = (...content: object[]) => ({ type: "list_item", content: [paragraph(...content)] });
const strong = [{ type: "strong" }];

/** The document's content. The table appears only where the tables extension is installed. */
export function welcomeDocumentJSON(ids: Ids, extensions: readonly string[]): object {
  const suggestion = { suggestion_id: ids.suggestionId, author_id: ids.guideId, created_at: ids.createdAt };
  const accounts = [
    ["alice@example.com", "Owner of this document: share it with the others"],
    ["bob@example.com", "Editor: types, suggests, accepts"],
    ["carol@example.com", "Commenter or viewer: sees what each role can do"],
  ];
  const cell = (type: string, value: string) => ({ type, content: [paragraph(text(value))] });
  const table = {
    type: "table",
    content: [
      { type: "table_row", content: [cell("table_header", "Test account"), cell("table_header", "Try it as")] },
      ...accounts.map(([who, what]) => ({ type: "table_row", content: [cell("table_cell", who!), cell("table_cell", what!)] })),
    ],
  };

  return {
    type: "doc",
    content: [
      { type: "title", content: [text("Welcome to entrelinha")] },
      paragraph(
        text("This is a shared document. Everything you type here is saved and sent to everyone who has it open."),
      ),
      { type: "heading", attrs: { level: 1 }, content: [text("Review comes first")] },
      paragraph(
        text("The guide suggested a change in this sentence: entrelinha makes reviewing "),
        text("hard", [{ type: "deletion", attrs: suggestion }]),
        text("easy", [{ type: "insertion", attrs: suggestion }]),
        text(". Accept or reject it in the margin."),
      ),
      paragraph(
        text("Select some text and press "),
        text("Comment", strong),
        text(" to start a thread, like the one "),
        text("on these words", [{ type: "comment", attrs: { thread_id: ids.threadId } }]),
        text("."),
      ),
      { type: "heading", attrs: { level: 1 }, content: [text("Things to try")] },
      {
        type: "bullet_list",
        content: [
          item(text("Switch to "), text("Suggesting", strong), text(" at the top, then type: your edits become suggestions.")),
          item(text("Open "), text("History", strong), text(" to name a version, compare it with now, or restore it.")),
          item(text("Open "), text("Share", strong), text(" to invite people, or to create an AI agent that can only suggest.")),
          item(
            text("At the start of a line, type "),
            text("##", [{ type: "code" }]),
            text(" and a space for a heading, "),
            text("-", [{ type: "code" }]),
            text(" for a list, "),
            text(":::", [{ type: "code" }]),
            text(" for a callout."),
          ),
        ],
      },
      ...(extensions.includes("tables") ? [table] : []),
      {
        type: "callout",
        attrs: { kind: "info" },
        content: [
          paragraph(
            text("The test accounts all use the password "),
            text("password", [{ type: "code" }]),
            text(". Replace them before letting anyone else in."),
          ),
        ],
      },
    ],
  };
}

export const WELCOME_COMMENT = "Comments stay attached to their words while people edit around them. Reply here, or resolve the thread.";

/** Creates the welcome document for `userId`, who becomes its owner. */
export async function createWelcomeDocument(pool: Pool, kit: Kit, userId: string): Promise<string> {
  const { rows: guide } = await pool.query<{ id: string }>(
    `INSERT INTO users (kind, display_name, token_hash) VALUES ('agent', $1, $2)
     ON CONFLICT (token_hash) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
    [GUIDE_NAME, GUIDE_TOKEN_HASH],
  );
  const ids: Ids = {
    guideId: guide[0]!.id,
    threadId: newUuid(),
    suggestionId: newUuid(),
    createdAt: new Date().toISOString(),
  };
  const doc = kit.docFromJSON(welcomeDocumentJSON(ids, kit.extensions));
  const title = doc.firstChild!.textContent;

  return transaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO documents (title, created_by) VALUES ($1, $2) RETURNING id",
      [title, userId],
    );
    const documentId = rows[0]!.id;
    await client.query("INSERT INTO document_members (document_id, user_id, role) VALUES ($1, $2, 'owner')", [
      documentId,
      userId,
    ]);
    await client.query("INSERT INTO snapshots (document_id, version, doc) VALUES ($1, 0, $2)", [
      documentId,
      JSON.stringify(doc.toJSON()),
    ]);
    await client.query("INSERT INTO comment_threads (id, document_id, created_by) VALUES ($1, $2, $3)", [
      ids.threadId,
      documentId,
      ids.guideId,
    ]);
    await client.query("INSERT INTO comments (thread_id, user_id, body) VALUES ($1, $2, $3)", [
      ids.threadId,
      ids.guideId,
      WELCOME_COMMENT,
    ]);
    return documentId;
  });
}
