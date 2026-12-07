/**
 * The WebSocket link to the server's authority for one document.
 * Reconnects with backoff; on reconnect it resumes from the editor's current version so
 * unconfirmed local steps can be rebased instead of lost.
 */

export interface RemotePresence {
  client_id: string;
  user: { id: string; name: string; color: string };
  anchor: number | null;
  head: number | null;
}

export interface StepsMessage {
  version: number;
  steps: Array<{ step: unknown; client_id: string; user_id: string }>;
}

export type ConnectionStatus = "connecting" | "online" | "offline";

export interface ConnectionHandlers {
  /** A full document (first join, or a resume that the server could not serve). */
  init(doc: unknown, version: number, role: string, presence: RemotePresence[], extensions: string[]): void;
  /** The server will now send the steps after `version`. */
  resume(version: number, role: string, presence: RemotePresence[]): void;
  steps(message: StepsMessage): void;
  rejected(version: number): void;
  presence(p: RemotePresence): void;
  left(clientId: string): void;
  threads(): void;
  /** The owner changed this person's role while the document is open. */
  role(role: string): void;
  status(status: ConnectionStatus): void;
  /** `refused`: the server did not store the steps last sent. */
  error(message: string, fatal: boolean, refused: boolean): void;
}

export class CollabConnection {
  private socket: WebSocket | undefined;
  private attempts = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly documentId: string,
    readonly clientId: string,
    private readonly handlers: ConnectionHandlers,
    /** The version to resume from, or null to ask for the whole document. */
    private readonly currentVersion: () => number | null,
  ) {}

  open() {
    this.closed = false;
    this.connect();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.pingTimer);
    this.socket?.close();
  }

  /** Drops the link and joins again (used when steps arrive with a gap). */
  reconnect() {
    this.socket?.close();
  }

  sendSteps(version: number, steps: unknown[]) {
    this.send({ type: "steps", version, steps, client_id: this.clientId });
  }

  sendPresence(anchor: number, head: number) {
    this.send({ type: "presence", anchor, head });
  }

  private send(message: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private connect() {
    this.handlers.status("connecting");
    const url = new URL("/api/ws", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.socket = socket;

    socket.onopen = () => {
      this.attempts = 0;
      const version = this.currentVersion();
      socket.send(
        JSON.stringify({ type: "join", document_id: this.documentId, client_id: this.clientId, ...(version === null ? {} : { version }) }),
      );
      this.pingTimer = setInterval(() => this.send({ type: "ping" }), 25_000);
    };

    socket.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as Record<string, any>;
      switch (msg.type) {
        case "init":
          this.handlers.status("online");
          this.handlers.init(msg.doc, msg.version, msg.role, msg.presence, Array.isArray(msg.extensions) ? msg.extensions : []);
          break;
        case "resume":
          this.handlers.status("online");
          this.handlers.resume(msg.version, msg.role, msg.presence);
          break;
        case "steps":
          this.handlers.steps(msg as unknown as StepsMessage);
          break;
        case "rejected":
          this.handlers.rejected(msg.version);
          break;
        case "presence":
          this.handlers.presence(msg as unknown as RemotePresence);
          break;
        case "left":
          this.handlers.left(msg.client_id);
          break;
        case "threads":
          this.handlers.threads();
          break;
        case "role":
          this.handlers.role(msg.role);
          break;
        case "error":
          this.handlers.error(msg.message, Boolean(msg.fatal), Boolean(msg.refused));
          if (msg.fatal) this.close();
          break;
      }
    };

    socket.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.socket !== socket) return;
      this.handlers.status("offline");
      if (this.closed) return;
      const delay = Math.min(10_000, 500 * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }
}
