import { useEffect, useState } from "react";
import { api, ApiError } from "../api.js";
import { ask } from "../ask.js";

interface PersonalAgent {
  active: boolean;
  name: string | null;
  expires_at: string | null;
  mcp_url: string | null;
}

/**
 * Connects an AI assistant (Claude, or any other MCP client) as the person's own agent:
 * it sees their documents, and can suggest and comment under "<their name> · Agent".
 */
export function AssistantDialog({ onClose }: { onClose: () => void }) {
  const [agent, setAgent] = useState<PersonalAgent | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      setAgent(await api<PersonalAgent>("/api/personal-agent"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
    }
  }
  useEffect(() => {
    void run(async () => {});
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function connect() {
    if (agent?.active) {
      const yes = await ask({
        title: "Make a new token?",
        body: "The assistant connected now stops working until you give it the new token.",
        confirm: "New token",
      });
      if (!yes) return;
    }
    await run(async () => setToken((await api<{ token: string }>("/api/personal-agent/token", { method: "POST" })).token));
  }

  async function disconnect() {
    const yes = await ask({
      title: "Disconnect your assistant?",
      body: "Its token stops working at once. What it already suggested or commented stays.",
      confirm: "Disconnect",
      danger: true,
    });
    if (!yes) return;
    await run(async () => {
      await api("/api/personal-agent", { method: "DELETE" });
      setToken(null);
    });
  }

  const url = agent?.mcp_url ?? `${location.origin}/api/mcp`;
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label="Connect an AI assistant" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Connect an AI assistant</h2>
          <button type="button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <p className="meta">
          Connect Claude, or any other assistant that speaks MCP, to your documents. It reads what you can read, and
          proposes changes and comments as <strong>{agent?.name ?? "your agent"}</strong>. It can never change text
          directly: you and your colleagues accept or reject what it suggests.
        </p>
        {agent && (
          <div className="row assistant-state">
            <span>
              {agent.active ? "Connected" : "Not connected"}
              {agent.active && agent.expires_at && (
                <span className="meta"> · the token works until {new Date(agent.expires_at).toLocaleDateString()}, and each time you log in adds to that</span>
              )}
            </span>
            <span className="actions">
              {agent.active && (
                <button type="button" onClick={() => void disconnect()}>
                  Disconnect
                </button>
              )}
              <button type="button" className="primary" onClick={() => void connect()}>
                {agent.active ? "New token" : "Create token"}
              </button>
            </span>
          </div>
        )}
        {token && (
          <div className="token">
            <p>Copy the token now; it will not be shown again.</p>
            <p className="meta">Server address</p>
            <code>{url}</code>
            <p className="meta">Token</p>
            <code>{token}</code>
            <p className="meta">Claude Code</p>
            <pre>{`claude mcp add --transport http entrelinha ${url} \\
  --header "Authorization: Bearer ${token}"`}</pre>
            <p className="meta">
              Other assistants: add a remote (HTTP) MCP server with the address above, and the header{" "}
              <code className="inline">Authorization: Bearer &lt;token&gt;</code>.
            </p>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
