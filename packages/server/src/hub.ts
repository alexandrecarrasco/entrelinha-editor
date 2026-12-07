import { canComment, isRole, type Kit, type Role } from "@entrelinha/schema";
import type http from "node:http";
import pg from "pg";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { authenticate, type User } from "./auth.js";
import { Authority, NotFoundError, type StepRecord } from "./authority.js";
import type { Pool } from "./db.js";
import { isUuid } from "./http.js";

/*
 * WebSocket protocol (JSON messages):
 *
 *   client → server  join      { document_id, version? }   version: resume from there
 *   server → client  init      { doc, version, role, presence[] }
 *   client → server  steps     { version, steps[], client_id }
 *   server → client  steps     { version, steps: [{ step, client_id, user_id }] }  version: before them
 *   server → client  rejected  { version }                 wait for the missing steps, then resend
 *   both             presence  { anchor, head } / { client_id, user, anchor, head }
 *   server → client  left      { client_id }
 *   server → client  threads   {}                          comment threads changed: refetch
 *   server → client  error     { message, fatal? }
 */

interface Peer {
  socket: WebSocket;
  user: User;
  clientId: string | undefined;
  documentId: string | undefined;
  role: Role | undefined;
  presence: { anchor: number; head: number } | undefined;
}

export interface Hub {
  handleUpgrade(req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void;
  /** Tells every instance's clients of a document that its comment threads changed. */
  threadsChanged(documentId: string): Promise<void>;
  close(): Promise<void>;
}

const COLORS = ["#d1242f", "#0969da", "#1a7f37", "#8250df", "#bf8700", "#bc4c00", "#1b7c83", "#cf222e"];

export function userColor(userId: string) {
  let h = 0;
  for (const c of userId) h = (h * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length]!;
}

export function createHub(pool: Pool, databaseUrl: string, kit: Kit): { hub: Hub; authority: Authority } {
  const rooms = new Map<string, Set<Peer>>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 5 * 1024 * 1024 });

  const authority = new Authority(pool, kit, {
    notify: true,
    onCommitted(documentId, records) {
      broadcast(documentId, stepsMessage(records));
    },
  });

  function stepsMessage(records: StepRecord[]) {
    return {
      type: "steps",
      version: records[0]!.version - 1,
      steps: records.map((r) => ({ step: r.step, client_id: r.clientId, user_id: r.userId })),
    };
  }

  function send(peer: Peer, message: unknown) {
    if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(JSON.stringify(message));
  }

  function broadcast(documentId: string, message: unknown, except?: Peer) {
    const room = rooms.get(documentId);
    if (!room) return;
    const data = JSON.stringify(message);
    for (const peer of room) {
      if (peer !== except && peer.socket.readyState === WebSocket.OPEN) peer.socket.send(data);
    }
  }

  async function roleOf(documentId: string, userId: string): Promise<Role | undefined> {
    const { rows } = await pool.query<{ role: string }>(
      "SELECT role FROM document_members WHERE document_id = $1 AND user_id = $2",
      [documentId, userId],
    );
    const role = rows[0]?.role;
    return isRole(role) ? role : undefined;
  }

  function publicPresence(peer: Peer) {
    return {
      client_id: peer.clientId,
      user: { id: peer.user.id, name: peer.user.displayName, color: userColor(peer.user.id) },
      anchor: peer.presence?.anchor ?? null,
      head: peer.presence?.head ?? null,
    };
  }

  async function onJoin(peer: Peer, msg: Record<string, unknown>) {
    const documentId = msg.document_id;
    if (!isUuid(documentId) || peer.documentId) return send(peer, { type: "error", message: "bad join", fatal: true });
    const role = await roleOf(documentId, peer.user.id);
    if (!role) return send(peer, { type: "error", message: "no access to this document", fatal: true });
    peer.documentId = documentId;
    peer.role = role;
    peer.clientId = typeof msg.client_id === "string" ? msg.client_id.slice(0, 64) : crypto.randomUUID();

    let room = rooms.get(documentId);
    if (!room) rooms.set(documentId, (room = new Set()));
    room.add(peer);

    const presence = [...room].filter((p) => p !== peer && p.presence).map(publicPresence);
    const { doc, version } = await authority.current(documentId);
    const since = msg.version;
    if (typeof since === "number" && Number.isInteger(since) && since >= 0 && since <= version) {
      // Resuming: send only what the client missed, so its unconfirmed steps can rebase.
      const missed = await authority.stepsSince(documentId, since);
      send(peer, { type: "resume", version: since, role, presence });
      if (missed.length > 0) send(peer, stepsMessage(missed));
    } else {
      // The editor compares the extension list with its own: a mismatch means documents it
      // cannot show, or edits the server will refuse.
      send(peer, { type: "init", doc: doc.toJSON(), version, role, presence, extensions: kit.extensions });
    }
  }

  async function onSteps(peer: Peer, msg: Record<string, unknown>) {
    const documentId = peer.documentId;
    if (!documentId) return send(peer, { type: "error", message: "join first" });
    const { version, steps, client_id } = msg;
    if (typeof version !== "number" || !Array.isArray(steps) || steps.length === 0 || steps.length > 1000) {
      return send(peer, { type: "error", message: "bad steps message" });
    }
    if (peer.user.kind === "agent") {
      return send(peer, { type: "error", message: "agents make suggestions through the API" });
    }
    // Roles can change while a document is open: check every time.
    const role = await roleOf(documentId, peer.user.id);
    if (!role || !canComment(role)) {
      peer.role = role;
      return send(peer, { type: "error", message: "your role does not allow changes", fatal: !role });
    }
    peer.role = role;
    const clientId = typeof client_id === "string" ? client_id.slice(0, 64) : peer.clientId!;
    const result = await authority.submit(documentId, { id: peer.user.id, role }, version, steps, clientId);
    if (!result.ok) {
      if (result.reason === "version") send(peer, { type: "rejected", version: result.version });
      else send(peer, { type: "error", message: result.message });
    }
  }

  function onPresence(peer: Peer, msg: Record<string, unknown>) {
    if (!peer.documentId) return;
    const { anchor, head } = msg;
    if (!Number.isInteger(anchor) || !Number.isInteger(head)) return;
    peer.presence = { anchor: anchor as number, head: head as number };
    broadcast(peer.documentId, { type: "presence", ...publicPresence(peer) }, peer);
  }

  function onClose(peer: Peer) {
    const documentId = peer.documentId;
    if (!documentId) return;
    const room = rooms.get(documentId);
    room?.delete(peer);
    broadcast(documentId, { type: "left", client_id: peer.clientId });
    if (room && room.size === 0) {
      rooms.delete(documentId);
      void authority.flush(documentId).then(() => {
        if (!rooms.has(documentId)) authority.evict(documentId);
      });
    }
  }

  wss.on("connection", (socket: WebSocket, user: User) => {
    const peer: Peer = { socket, user, clientId: undefined, documentId: undefined, role: undefined, presence: undefined };
    let queue = Promise.resolve();
    socket.on("message", (data: RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return send(peer, { type: "error", message: "messages are JSON" });
      }
      // Handle one message at a time per connection, in order.
      queue = queue
        .then(async () => {
          if (msg.type === "join") await onJoin(peer, msg);
          else if (msg.type === "steps") await onSteps(peer, msg);
          else if (msg.type === "presence") onPresence(peer, msg);
          else if (msg.type === "ping") send(peer, { type: "pong" });
        })
        .catch((error: unknown) => {
          if (error instanceof NotFoundError) return send(peer, { type: "error", message: "document not found", fatal: true });
          console.error("websocket message failed:", error);
          send(peer, { type: "error", message: "server error" });
        });
    });
    socket.on("close", () => onClose(peer));
    socket.on("error", () => socket.terminate());
  });

  // Other server instances commit steps too; PostgreSQL tells us which documents moved.
  const listener = listen(databaseUrl, (event) => {
    if (event.kind === "steps") void authority.catchUp(event.documentId);
    if (event.kind === "threads") broadcast(event.documentId, { type: "threads" });
  });

  const hub: Hub = {
    handleUpgrade(req, socket, head) {
      authenticate(pool, req)
        .then((user) => {
          if (!user) {
            socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
            return;
          }
          wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, user));
        })
        .catch(() => socket.end("HTTP/1.1 500 Internal Server Error\r\n\r\n"));
    },
    async threadsChanged(documentId) {
      await pool.query("SELECT pg_notify('entrelinha_events', $1)", [JSON.stringify({ kind: "threads", documentId })]);
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
      await listener.close();
    },
  };
  return { hub, authority };
}

interface HubEvent {
  kind: "steps" | "threads";
  documentId: string;
}

/** A dedicated connection that LISTENs for entrelinha_events and reconnects when dropped. */
function listen(databaseUrl: string, onEvent: (event: HubEvent) => void) {
  let client: pg.Client | undefined;
  let closed = false;
  let retry: NodeJS.Timeout | undefined;

  async function connect() {
    if (closed) return;
    const c = new pg.Client({ connectionString: databaseUrl });
    c.on("error", () => reconnect());
    c.on("end", () => reconnect());
    c.on("notification", (n) => {
      try {
        const event = JSON.parse(n.payload ?? "") as HubEvent;
        if (isUuid(event.documentId)) onEvent(event);
      } catch {
        // Ignore malformed notifications.
      }
    });
    try {
      await c.connect();
      await c.query("LISTEN entrelinha_events");
      client = c;
    } catch {
      c.end().catch(() => {});
      reconnect();
    }
  }

  function reconnect() {
    if (closed || retry) return;
    client = undefined;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, 2000);
  }

  void connect();
  return {
    async close() {
      closed = true;
      clearTimeout(retry);
      await client?.end().catch(() => {});
    },
  };
}
