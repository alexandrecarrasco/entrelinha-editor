import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type Agent, type Member, type Role } from "../api.js";

const ROLES: Role[] = ["owner", "editor", "commenter", "viewer"];

interface Props {
  documentId: string;
  members: Member[];
  meId: string;
  onChanged: () => void;
  onClose: () => void;
}

/** People and AI agents with access to the document, and their roles. */
export function ShareDialog({ documentId, members, meId, onChanged, onClose }: Props) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentName, setAgentName] = useState("");
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAgents() {
    setAgents(await api<Agent[]>("/api/agents"));
  }
  useEffect(() => {
    void loadAgents();
  }, []);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  const setMember = (body: Record<string, unknown>) =>
    run(() => api(`/api/documents/${documentId}/members`, { method: "PUT", json: body }));

  async function add(e: FormEvent) {
    e.preventDefault();
    await setMember({ email, role });
    setEmail("");
  }

  async function createAgent(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const created = await api<{ id: string; display_name: string; token: string }>("/api/agents", {
        method: "POST",
        json: { name: agentName },
      });
      await api(`/api/documents/${documentId}/members`, { method: "PUT", json: { user_id: created.id, role: "commenter" } });
      setToken({ name: created.display_name, token: created.token });
      setAgentName("");
      await loadAgents();
    });
  }

  const memberIds = new Set(members.map((m) => m.id));

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label="Share" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Share</h2>
          <button type="button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <ul className="members">
          {members.map((m) => (
            <li key={m.id}>
              <span>
                {m.display_name}
                {m.kind === "agent" && <span className="badge">AI agent</span>}
                {m.email && <span className="meta"> {m.email}</span>}
              </span>
              <select
                aria-label={`Role of ${m.display_name}`}
                value={m.role}
                disabled={m.id === meId}
                onChange={(e) => void setMember({ user_id: m.id, role: e.target.value })}
              >
                {ROLES.filter((r) => m.kind === "person" || r !== "owner").map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              {m.id !== meId && (
                <button
                  type="button"
                  aria-label={`Remove ${m.display_name}`}
                  onClick={() => void run(() => api(`/api/documents/${documentId}/members/${m.id}`, { method: "DELETE" }))}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>

        <form onSubmit={add} className="row">
          <input type="email" required placeholder="Email of someone who has logged in" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
            {ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <button type="submit">Add</button>
        </form>

        <h3>AI agents</h3>
        <p className="meta">
          An agent has its own identity and can only make suggestions, which people accept or reject.
        </p>
        <ul className="members">
          {agents
            .filter((a) => !memberIds.has(a.id))
            .map((a) => (
              <li key={a.id}>
                <span>{a.display_name}</span>
                <button type="button" onClick={() => void setMember({ user_id: a.id, role: "commenter" })}>
                  Add to document
                </button>
              </li>
            ))}
        </ul>
        <form onSubmit={createAgent} className="row">
          <input required placeholder="New agent name" value={agentName} onChange={(e) => setAgentName(e.target.value)} maxLength={100} />
          <button type="submit">Create agent</button>
        </form>
        {token && (
          <div className="token">
            <p>
              Token for <strong>{token.name}</strong>. Copy it now; it will not be shown again.
            </p>
            <code>{token.token}</code>
            <pre>{`curl -X POST ${location.origin}/api/documents/${documentId}/suggestions \\
  -H "Authorization: Bearer ${token.token}" \\
  -H "Content-Type: application/json" \\
  -d '{"edits":[{"find":"old text","replace":"new text"}]}'`}</pre>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
