import { useEffect, useState } from "react";
import { api, ApiError, loginUrl, type Me } from "./api.js";
import { AskDialog } from "./components/Ask.js";
import { Notices } from "./components/Notices.js";
import { AccountMenu } from "./components/People.js";
import { DocumentPage } from "./pages/DocumentPage.js";
import { DocumentsPage } from "./pages/DocumentsPage.js";
import { navigate, usePath } from "./router.js";

/** Why a login did not work, from the code the server puts in `login_error`. */
function loginError(): string | null {
  const code = new URLSearchParams(location.search).get("login_error");
  if (code === null) return null;
  if (code === "access_denied") return "Login was cancelled, or your account is not allowed to use this site.";
  if (code === "expired") return "Login took too long. Try again.";
  if (code === "unavailable") return "The login service cannot be reached right now. Try again in a moment.";
  return `Login did not work (${/^[a-z_]{1,40}$/.test(code) ? code : "failed"}). Try again; if it keeps happening, tell whoever runs this site.`;
}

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
        <h1 className="brand">
          entre<span>l</span>inha
        </h1>
        <p className="tagline">Write together. Review everything. AI suggests, people decide.</p>
        {loginError() && (
          <p className="error" role="alert">
            {loginError()}
          </p>
        )}
        <a className="button primary large" href={loginUrl(location.search.includes("login_error") ? "/" : undefined)}>
          Log in
        </a>
      </main>
    );
  }

  const documentMatch = /^\/d\/([0-9a-f-]{36})$/.exec(path);
  return (
    <>
      {!documentMatch && (
        <nav className="appbar">
          <a
            href="/"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              navigate("/");
            }}
          >
            entre<span>l</span>inha
          </a>
          <span className="spacer" />
          <AccountMenu me={session.me} />
        </nav>
      )}
      {documentMatch ? <DocumentPage key={documentMatch[1]} documentId={documentMatch[1]!} me={session.me} /> : <DocumentsPage />}
      <Notices />
      <AskDialog />
    </>
  );
}
