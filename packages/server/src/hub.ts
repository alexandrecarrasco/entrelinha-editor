import { canComment, isRole, type Kit, type Role } from "@entrelinha/schema";
import type http from "node:http";
import pg from "pg";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { accessSubject, authenticate, effectiveRole, type User } from "./auth.js";
import { Authority, NotFoundError, type StepRecord } from "./authority.js";
import type { Pool } from "./db.js";
import { isUuid } from "./http.js";

/*
 * WebSocket protocol (JSON messages):
 *
 *   client → server  join      { document_id, client_id?, version? }   version: resume from there
 *                                                           client_id: "<own user id>:<anything>"
 *   server → client  init      { doc, version, role, presence[], client_id }   client_id: this connection's
 *   client → server  steps     { version, steps[] }
 *   server → client  steps     { version, steps: [{ step, client_id, user_id }] }  version: before them
 *   server → client  rejected  { version }                 wait for the missing steps, then resend
 *   both             presence  { anchor, head } / { client_id, user, anchor, head }
 *   server → client  left      { client_id }
 *   server → client  threads   {}                          comment threads changed: refetch
 *   server → client  role      { role }                    the owner changed this person's role
 *   server → client  error     { message, fatal?, refused? }  refused: the last steps were not stored
 */

interface Peer {
  socket: WebSocket;
  user: User;
  /** Whether the login or token this connection was opened with still works. */
  stillValid: () => Promise<boolean>;
  clientId: string | undefined;
  documentId: string | undefined;
  role: Role | undefined;
  presence: { anchor: number; head: number } | undefined;
}

export interface Hub {
  handleUpgrade(req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void;
  /** Tells every instance's clients of a document that its comment threads changed. */
  threadsChanged(documentId: string): Promise<void>;
  /** Tells every instance that a document's members changed: connections are checked again. */
  membersChanged(documentId: string): Promise<void>;
  /**
   * Tells every instance that a login or token of this user ended: connections opened with
   * it are closed. Those opened with another that still works stay.
   */
  accessChanged(userId: string): Promise<void>;
  close(): Promise<void>;
}

/** How often open connections are checked for a login or token that has expired. */
const ACCESS_CHECK_MS = 60_000;

const COLORS = ["#d1242f", "#0969da", "#1a7f37", "#8250df", "#bf8700", "#bc4c00", "#1b7c83", "#cf222e"];

export function userColor(userId: string) {
  let h = 0;
  for (const c of userId) h = (h * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length]!;
}

export interface HubOptions {
  /**
   * Where people open entrelinha. Browsers send the page's origin with a WebSocket request
   * (and the login cookie, whatever page asks); a request from any other origin is refused.
   */
  publicUrl?: string;
  /** How often to look for connections whose login or token expired; for tests. */
  accessCheckMs?: number;
}

export function createHub(
  pool: Pool,
  databaseUrl: string,
  kit: Kit,
  options: HubOptions = {},
): { hub: Hub; authority: Authority } {
  const allowedOrigin = options.publicUrl ? new URL(options.publicUrl).origin : undefined;
  const rooms = new Map<string, Set<Peer>>();
  const peers = new Set<Peer>();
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

  async function roleOf(documentId: string, user: User): Promise<Role | undefined> {
    const { rows } = await pool.query<{ role: string }>(
      "SELECT role FROM document_members WHERE document_id = $1 AND user_id = $2",
      [documentId, accessSubject(user)],
    );
    const role = rows[0]?.role;
    return isRole(role) ? effectiveRole(user, role) : undefined;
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
    const [role, valid] = await Promise.all([roleOf(documentId, peer.user), peer.stillValid()]);
    if (!valid) return endAccess(peer);
    if (!role) return send(peer, { type: "error", message: "no access to this document", fatal: true });
    // Editors recognise their own steps by client id, so nobody may send steps under
    // another person's: an id starts with its user's id, and is fixed for the connection.
    const own = `${peer.user.id}:`;
    const given = msg.client_id;
    if (given !== undefined && (typeof given !== "string" || given.length > 128 || !given.startsWith(own))) {
      return send(peer, { type: "error", message: "bad join: client_id must start with your user id", fatal: true });
    }
    // Closed while we were looking: it must not enter the room, which it would never leave.
    if (peer.socket.readyState !== WebSocket.OPEN) return;
    peer.documentId = documentId;
    peer.role = role;
    peer.clientId = given ?? own + crypto.randomUUID();

    let room = rooms.get(documentId);
    if (!room) {
      rooms.set(documentId, (room = new Set()));
      authority.retain(documentId);
    }
    room.add(peer);

    const presence = [...room].filter((p) => p !== peer && p.presence).map(publicPresence);
    const { doc, version } = await authority.current(documentId);
    const since = msg.version;
    if (typeof since === "number" && Number.isInteger(since) && since >= 0 && since <= version) {
      // Resuming: send only what the client missed, so its unconfirmed steps can rebase.
      const missed = await authority.stepsSince(documentId, since);
      send(peer, { type: "resume", version: since, role, presence, client_id: peer.clientId });
      if (missed.length > 0) send(peer, stepsMessage(missed));
    } else {
      // The editor compares the extension list with its own: a mismatch means documents it
      // cannot show, or edits the server will refuse.
      send(peer, { type: "init", doc: doc.toJSON(), version, role, presence, extensions: kit.extensions, client_id: peer.clientId });
    }
  }

  async function onSteps(peer: Peer, msg: Record<string, unknown>) {
    const documentId = peer.documentId;
    if (!documentId) return send(peer, { type: "error", message: "join first" });
    const { version, steps } = msg;
    if (typeof version !== "number" || !Array.isArray(steps) || steps.length === 0 || steps.length > 1000) {
      return send(peer, { type: "error", message: "bad steps message" });
    }
    if (peer.user.kind === "agent") {
      return send(peer, { type: "error", message: "agents make suggestions through the API" });
    }
    // Roles can change while a document is open: check every time.
    const [role, valid] = await Promise.all([roleOf(documentId, peer.user), peer.stillValid()]);
    if (!valid) return endAccess(peer);
    if (!role || !canComment(role)) {
      peer.role = role;
      if (role) send(peer, { type: "role", role });
      return send(peer, { type: "error", message: "your role does not allow changes", fatal: !role, refused: true });
    }
    peer.role = role;
    const result = await authority.submit(documentId, { id: peer.user.id, role }, version, steps, peer.clientId!);
    if (!result.ok) {
      if (result.reason === "version") send(peer, { type: "rejected", version: result.version });
      else send(peer, { type: "error", message: result.message, refused: true });
    }
  }

  function onPresence(peer: Peer, msg: Record<string, unknown>) {
    if (!peer.documentId) return;
    const { anchor, head } = msg;
    if (!Number.isInteger(anchor) || !Number.isInteger(head)) return;
    peer.presence = { anchor: anchor as number, head: head as number };
    broadcast(peer.documentId, { type: "presence", ...publicPresence(peer) }, peer);
  }

  /** After a member change: disconnect people who lost access, tell the others their role. */
  async function recheckMembers(documentId: string) {
    const room = rooms.get(documentId);
    if (!room) return;
    for (const peer of [...room]) {
      const role = await roleOf(documentId, peer.user);
      if (!role) {
        send(peer, { type: "error", message: "you no longer have access to this document", fatal: true });
        peer.socket.close();
        onClose(peer);
      } else if (role !== peer.role) {
        peer.role = role;
        send(peer, { type: "role", role });
      }
    }
  }

  /** The login or token behind a connection has ended, and the connection with it. */
  function endAccess(peer: Peer) {
    send(peer, { type: "error", message: "your access has ended; log in again", fatal: true });
    peer.socket.close();
    onClose(peer);
  }

  /** Closes the connections (all, or one user's) whose login or token no longer works. */
  async function recheckAccess(userId?: string) {
    for (const peer of [...peers]) {
      if (userId !== undefined && peer.user.id !== userId) continue;
      if (!(await peer.stillValid())) endAccess(peer);
    }
  }
  const checkAccess = (userId?: string) =>
    void recheckAccess(userId).catch((error: unknown) => console.error("access recheck failed:", error));
  // Nothing announces that a login or token has run out, so look now and then.
  const accessTimer = setInterval(() => checkAccess(), options.accessCheckMs ?? ACCESS_CHECK_MS);
  accessTimer.unref();

  function onClose(peer: Peer) {
    peers.delete(peer);
    const documentId = peer.documentId;
    if (!documentId) return;
    peer.documentId = undefined; // closing twice (recheck, then the socket event) is harmless
    const room = rooms.get(documentId);
    room?.delete(peer);
    broadcast(documentId, { type: "left", client_id: peer.clientId });
    if (room && room.size === 0) {
      rooms.delete(documentId);
      authority.release(documentId).catch((error: unknown) => console.error("closing a document failed:", error));
    }
  }

  wss.on("connection", (socket: WebSocket, user: User, stillValid: () => Promise<boolean>) => {
    const peer: Peer = { socket, user, stillValid, clientId: undefined, documentId: undefined, role: undefined, presence: undefined };
    peers.add(peer);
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
  const listener = listen(databaseUrl, onEvent, () => {
    // Notifications sent while we were not listening are lost: refresh every open document.
    for (const documentId of rooms.keys()) onEvent({ kind: "steps", documentId });
    for (const documentId of rooms.keys()) onEvent({ kind: "threads", documentId });
    for (const documentId of rooms.keys()) onEvent({ kind: "members", documentId });
    checkAccess();
  });
  function onEvent(event: HubEvent) {
    if (event.kind === "access") return checkAccess(event.userId);
    // A failure here (the database was away) must not take the server down: the document
    // catches up at the next notification, or when the next step is refused as out of date.
    if (event.kind === "steps") {
      authority.catchUp(event.documentId).catch((error: unknown) => console.error("catching up failed:", error));
    }
    if (event.kind === "threads") broadcast(event.documentId, { type: "threads" });
    if (event.kind === "members") {
      recheckMembers(event.documentId).catch((error: unknown) => console.error("member recheck failed:", error));
    }
  }

  const hub: Hub = {
    handleUpgrade(req, socket, head) {
      const origin = req.headers.origin;
      if (allowedOrigin && origin && origin !== allowedOrigin) {
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      authenticate(pool, req)
        .then((user) => {
          if (!user) {
            socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
            return;
          }
          const stillValid = async () => (await authenticate(pool, req))?.id === user.id;
          wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, user, stillValid));
        })
        .catch(() => socket.end("HTTP/1.1 500 Internal Server Error\r\n\r\n"));
    },
    async threadsChanged(documentId) {
      await pool.query("SELECT pg_notify('entrelinha_events', $1)", [JSON.stringify({ kind: "threads", documentId })]);
    },
    async membersChanged(documentId) {
      await pool.query("SELECT pg_notify('entrelinha_events', $1)", [JSON.stringify({ kind: "members", documentId })]);
    },
    async accessChanged(userId) {
      await pool.query("SELECT pg_notify('entrelinha_events', $1)", [JSON.stringify({ kind: "access", userId })]);
    },
    async close() {
      clearInterval(accessTimer);
      for (const client of wss.clients) client.terminate();
      wss.close();
      await listener.close();
    },
  };
  return { hub, authority };
}

type HubEvent = { kind: "steps" | "threads" | "members"; documentId: string } | { kind: "access"; userId: string };

/**
 * A dedicated connection that LISTENs for entrelinha_events and reconnects when dropped.
 * `onReconnect` runs after each reconnection (not the first connection).
 */
function listen(databaseUrl: string, onEvent: (event: HubEvent) => void, onReconnect: () => void) {
  let client: pg.Client | undefined;
  let closed = false;
  let connectedBefore = false;
  let retry: NodeJS.Timeout | undefined;

  async function connect() {
    if (closed) return;
    const c = new pg.Client({ connectionString: databaseUrl });
    c.on("error", () => reconnect());
    c.on("end", () => reconnect());
    c.on("notification", (n) => {
      try {
        const event = JSON.parse(n.payload ?? "") as HubEvent;
        if (isUuid(event.kind === "access" ? event.userId : event.documentId)) onEvent(event);
      } catch {
        // Ignore malformed notifications.
      }
    });
    try {
      await c.connect();
      await c.query("LISTEN entrelinha_events");
      client = c;
      if (connectedBefore) onReconnect();
      connectedBefore = true;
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
