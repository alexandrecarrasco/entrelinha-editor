import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type Agent, type Member, type PendingMember, type PersonSuggestion, type Role } from "../api.js";
import { ask } from "../ask.js";

const ROLES: Role[] = ["owner", "editor", "commenter", "viewer"];

interface Props {
  documentId: string;
  members: Member[];
  /** Shares waiting for their person's first login. */
  pending: PendingMember[];
  meId: string;
  onChanged: () => void;
  onClose: () => void;
}

/** People and AI agents with access to the document, and their roles. */
export function ShareDialog({ documentId, members, pending, meId, onChanged, onClose }: Props) {
  // What is typed in the box, the people it suggests, and the one picked from them (if any).
  const [email, setEmail] = useState("");
  const [suggestions, setSuggestions] = useState<PersonSuggestion[]>([]);
  const [picked, setPicked] = useState<PersonSuggestion | null>(null);
  const [directory, setDirectory] = useState(false);
  const lookup = useRef(0);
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

  /** Runs a change and shows why it failed, if it did; returns whether it worked. */
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      return false;
    }
  }

  const setMember = (body: Record<string, unknown>) =>
    run(() => api(`/api/documents/${documentId}/members`, { method: "PUT", json: body }));

  // Suggest people as the name or address is typed, a moment after the last key.
  useEffect(() => {
    const q = email.trim();
    const turn = ++lookup.current;
    if (picked || q.length < 2) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ people: PersonSuggestion[]; directory: boolean }>(`/api/people?q=${encodeURIComponent(q)}`).then(
        (found) => {
          if (turn !== lookup.current) return; // an answer to an earlier spelling
          const already = new Set(members.map((m) => m.id));
          setSuggestions(found.people.filter((p) => !p.user_id || !already.has(p.user_id)));
          setDirectory(found.directory);
        },
        () => {},
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [email, picked, members]);

  function pick(person: PersonSuggestion) {
    setPicked(person);
    setEmail(person.email ? `${person.name} (${person.email})` : person.name);
    setSuggestions([]);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const who = picked?.user_id
      ? { user_id: picked.user_id }
      : picked?.directory_id
        ? { directory_id: picked.directory_id }
        : { email: email.trim() };
    if (!picked && !email.includes("@")) {
      setError("Pick someone from the list, or type their email address.");
      return;
    }
    // The server refuses what cannot be (an owner who has never logged in) and says why:
    // what was typed stays, to pick another role.
    if (!(await setMember({ ...who, role }))) return;
    setEmail("");
    setPicked(null);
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

  /** Ends an agent for good: its token stops working everywhere. */
  async function revokeAgent(agent: Agent) {
    const yes = await ask({
      title: `Revoke ${agent.display_name}?`,
      body: "Its token stops working at once and it is removed from every document. What it already suggested stays.",
      confirm: "Revoke",
      danger: true,
    });
    if (!yes) return;
    await run(async () => {
      await api(`/api/agents/${agent.id}`, { method: "DELETE" });
      if (token?.name === agent.display_name) setToken(null);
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
                // Your own role: only to step down, once someone else is an owner too.
                disabled={m.id === meId && !members.some((o) => o.id !== meId && o.role === "owner")}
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

        {pending.length > 0 && (
          <ul className="members pending" aria-label="Invited">
            {pending.map((p) => (
              <li key={p.email}>
                <span>
                  {p.display_name ?? p.email}
                  {p.display_name && <span className="meta"> {p.email}</span>}{" "}
                  <span className="badge">Invited · {p.role}</span>
                  <span className="meta"> gets access at their first login</span>
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${p.email}`}
                  onClick={() => void run(() => api(`/api/documents/${documentId}/pending?email=${encodeURIComponent(p.email)}`, { method: "DELETE" }))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={add} className="row people-picker">
          <input
            type="text"
            required
            role="combobox"
            aria-expanded={suggestions.length > 0}
            aria-controls="people-suggestions"
            aria-autocomplete="list"
            autoComplete="off"
            placeholder={directory ? "Name or email of anyone in your organisation" : "Name or email"}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setPicked(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && suggestions.length > 0) {
                e.stopPropagation();
                setSuggestions([]);
              } else if (e.key === "Enter" && !picked && suggestions.length === 1) {
                e.preventDefault();
                pick(suggestions[0]!);
              }
            }}
          />
          {suggestions.length > 0 && (
            <ul id="people-suggestions" className="people-suggestions" role="listbox" aria-label="People">
              {suggestions.map((p) => (
                <li key={p.user_id ?? p.directory_id} role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
                  <span>{p.name}</span>
                  {p.email && <span className="meta"> {p.email}</span>}
                  {p.directory_id && <span className="badge">Not logged in yet</span>}
                </li>
              ))}
            </ul>
          )}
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
          {agents.map((a) => (
            <li key={a.id}>
              <span>{a.display_name}</span>
              {!memberIds.has(a.id) && (
                <button type="button" onClick={() => void setMember({ user_id: a.id, role: "commenter" })}>
                  Add to document
                </button>
              )}
              <button type="button" aria-label={`Revoke ${a.display_name}`} onClick={() => void revokeAgent(a)}>
                Revoke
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
