import { useEffect, useState } from "react";
import { api, ApiError, loginUrl, type Me } from "./api.js";
import { DocumentPage } from "./pages/DocumentPage.js";
import { DocumentsPage } from "./pages/DocumentsPage.js";
import { navigate, usePath } from "./router.js";

type Session = { status: "loading" } | { status: "anonymous" } | { status: "error"; message: string } | { status: "in"; me: Me };

export function App() {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const path = usePath();

  useEffect(() => {
    api<Me>("/api/me").then(
      (me) => setSession({ status: "in", me }),
      (e: unknown) =>
        setSession(e instanceof ApiError && e.status === 401 ? { status: "anonymous" } : { status: "error", message: String(e) }),
    );
  }, []);

  if (session.status === "loading") return <main className="page-message">Loading…</main>;
  if (session.status === "error") return <main className="page-message error">{session.message}</main>;
  if (session.status === "anonymous") {
    return (
      <main className="login">
        <h1>entrelinha</h1>
        <p>Collaborative documents with review at the centre.</p>
        <a className="button primary" href={loginUrl()}>
          Log in
        </a>
      </main>
    );
  }

  const documentMatch = /^\/d\/([0-9a-f-]{36})$/.exec(path);
  return (
    <>
      <nav className="appbar">
        <a
          href="/"
          className="brand"
          onClick={(e) => {
            e.preventDefault();
            navigate("/");
          }}
        >
          entrelinha
        </a>
        <span className="spacer" />
        <span className="meta">{session.me.display_name}</span>
        <button
          type="button"
          onClick={() => void api("/api/auth/logout", { method: "POST" }).then(() => location.assign("/"))}
        >
          Log out
        </button>
      </nav>
      {documentMatch ? <DocumentPage key={documentMatch[1]} documentId={documentMatch[1]!} me={session.me} /> : <DocumentsPage />}
    </>
  );
}
