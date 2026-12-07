import { FilePlus2, FileText, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, type DocumentSummary } from "../api.js";
import { ask } from "../ask.js";
import { shortTime } from "../components/Margin.js";
import { notify } from "../notify.js";
import { navigate } from "../router.js";

const ROLE_LABELS: Record<string, string> = { owner: "Owner", editor: "Can edit", commenter: "Can comment", viewer: "Can view" };

export function DocumentsPage() {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    api<DocumentSummary[]>("/api/documents").then(setDocs, (e: Error) => setError(e.message));
  }, []);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (docs ?? []).filter((d) => words.every((w) => (d.title || "untitled").toLowerCase().includes(w)));
  }, [docs, query]);

  async function create() {
    try {
      const { id } = await api<{ id: string }>("/api/documents", { method: "POST", json: { title: "" } });
      navigate(`/d/${id}`);
    } catch (e) {
      notify((e as Error).message, "error");
    }
  }

  async function remove(doc: DocumentSummary) {
    const yes = await ask({
      title: `Delete "${doc.title || "Untitled"}"?`,
      body: "The document, its comments and its whole history are deleted for everyone. This cannot be undone.",
      confirm: "Delete",
      danger: true,
    });
    if (!yes) return;
    try {
      await api(`/api/documents/${doc.id}`, { method: "DELETE" });
      setDocs((list) => (list ?? []).filter((d) => d.id !== doc.id));
      notify("Document deleted.");
    } catch (e) {
      notify((e as Error).message, "error");
    }
  }

  return (
    <main className="documents">
      <div className="documents-head">
        <h1>Documents</h1>
        <button type="button" className="primary" onClick={() => void create()}>
          <FilePlus2 size={16} strokeWidth={2.2} aria-hidden="true" />
          New document
        </button>
      </div>
      {docs && docs.length > 5 && (
        <label className="search">
          <Search size={16} strokeWidth={2.2} aria-hidden="true" />
          <input type="search" placeholder="Search by title" aria-label="Search documents" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}
      {error && <p className="error">{error}</p>}
      {docs?.length === 0 && (
        <div className="empty-state">
          <FileText size={32} strokeWidth={1.5} aria-hidden="true" />
          <p>No documents yet.</p>
          <p className="meta">Create one, or ask someone to share theirs with you.</p>
        </div>
      )}
      {docs && docs.length > 0 && shown.length === 0 && <p className="empty">No document matches "{query}".</p>}
      <ul className="document-list">
        {shown.map((d) => (
          <li key={d.id}>
            <a
              href={`/d/${d.id}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/d/${d.id}`);
              }}
            >
              <FileText className="document-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
              <strong>{d.title || "Untitled"}</strong>
              <span className="meta">
                {ROLE_LABELS[d.role] ?? d.role} · edited {shortTime(d.updated_at)}
              </span>
            </a>
            {d.role === "owner" && (
              <button type="button" className="tool row-action" aria-label={`Delete ${d.title || "Untitled"}`} data-tip="Delete" onClick={() => void remove(d)}>
                <Trash2 size={16} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
