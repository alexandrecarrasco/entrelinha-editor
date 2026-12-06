import { useEffect, useState } from "react";
import { api, type DocumentSummary } from "../api.js";
import { shortTime } from "../components/Margin.js";
import { navigate } from "../router.js";

export function DocumentsPage() {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<DocumentSummary[]>("/api/documents").then(setDocs, (e: Error) => setError(e.message));
  }, []);

  async function create() {
    const { id } = await api<{ id: string }>("/api/documents", { method: "POST", json: { title: "" } });
    navigate(`/d/${id}`);
  }

  return (
    <main className="documents">
      <div className="documents-head">
        <h1>Documents</h1>
        <button type="button" className="primary" onClick={() => void create()}>
          New document
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {docs?.length === 0 && <p className="empty">No documents yet.</p>}
      <ul className="document-list">
        {docs?.map((d) => (
          <li key={d.id}>
            <a
              href={`/d/${d.id}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/d/${d.id}`);
              }}
            >
              <strong>{d.title || "Untitled"}</strong>
              <span className="meta">
                {d.role} · {shortTime(d.updated_at)}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}
