import type { Role } from "@entrelinha/schema";
import { createHash, randomBytes } from "node:crypto";
import type http from "node:http";
import * as oidc from "openid-client";
import type { Config } from "./config.js";
import type { Pool } from "./db.js";
import { cookie, HttpError, parseCookies, redirect } from "./http.js";

export interface User {
  id: string;
  kind: "person" | "agent";
  displayName: string;
  email: string | null;
  /** For a person's own agent: that person's id. */
  personalOf: string | null;
}

/** How a personal agent is called: after its person, so everyone sees whose it is. */
export const personalAgentName = (personName: string) => `${personName} · Agent`;

/**
 * Whose document access counts for `user`. A personal agent has no access of its own: it
 * goes where its person goes.
 */
export const accessSubject = (user: User) => user.personalOf ?? user.id;

/**
 * What `user` may do with a document on which the access subject has `role`. A personal
 * agent never gets more than a commenter does (read, suggest through the API, comment),
 * whatever its person may do.
 */
export const effectiveRole = (user: User, role: Role): Role => (user.personalOf && role !== "viewer" ? "commenter" : role);

const SESSION_COOKIE = "entrelinha_session";
const LOGIN_COOKIE = "entrelinha_login";
const DEFAULT_SESSION_DAYS = 30;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Who is making this request: a session cookie (people) or a bearer token (agents). */
export async function authenticate(pool: Pool, req: http.IncomingMessage): Promise<User | null> {
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (bearer) {
    const { rows } = await pool.query(
      `SELECT id, kind, display_name, email, personal_of FROM users
        WHERE token_hash = $1 AND kind = 'agent' AND revoked_at IS NULL
          AND (token_expires_at IS NULL OR token_expires_at > now())`,
      [hashToken(bearer)],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }
  const session = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
  if (!session) return null;
  const { rows } = await pool.query(
    `SELECT u.id, u.kind, u.display_name, u.email, u.personal_of
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
    [hashToken(session)],
  );
  return rows[0] ? toUser(rows[0]) : null;
}

function toUser(row: { id: string; kind: "person" | "agent"; display_name: string; email: string | null; personal_of: string | null }): User {
  return { id: row.id, kind: row.kind, displayName: row.display_name, email: row.email, personalOf: row.personal_of };
}

/**
 * Makes (or renews) `person`'s own agent and returns its new token, shown once. Any earlier
 * token stops working. The token lasts `days` from now, and each login of the person renews it.
 */
export async function issuePersonalAgentToken(pool: Pool, person: User, days: number): Promise<string> {
  const token = newToken();
  await pool.query(
    `INSERT INTO users (kind, display_name, token_hash, created_by, personal_of, token_expires_at)
     VALUES ('agent', $1, $2, $3, $3, now() + make_interval(days => $4))
     ON CONFLICT (personal_of) WHERE personal_of IS NOT NULL DO UPDATE
       SET token_hash = EXCLUDED.token_hash, display_name = EXCLUDED.display_name,
           token_expires_at = EXCLUDED.token_expires_at, revoked_at = NULL`,
    [personalAgentName(person.displayName), hashToken(token), person.id, days],
  );
  return token;
}

/**
 * The person logged in: their agent keeps their name, and its token lives on. Someone who
 * can no longer log in (blocked at the provider) so loses their agent `days` later at most.
 */
export async function renewPersonalAgent(pool: Pool, personId: string, personName: string, days: number): Promise<void> {
  await pool.query(
    "UPDATE users SET display_name = $2, token_expires_at = now() + make_interval(days => $3) WHERE personal_of = $1",
    [personId, personalAgentName(personName), days],
  );
}

/** Starts a session for `userId` and returns the Set-Cookie header value. */
export async function createSession(pool: Pool, userId: string, secure: boolean, days = DEFAULT_SESSION_DAYS): Promise<string> {
  const token = newToken();
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [
    hashToken(token),
    userId,
    days,
  ]);
  return cookie(SESSION_COOKIE, token, { maxAge: days * 86400, secure });
}

/** Removes sessions that have ended; returns how many. They no longer log anyone in either way. */
export async function deleteExpiredSessions(pool: Pool): Promise<number> {
  const { rowCount } = await pool.query("DELETE FROM sessions WHERE expires_at <= now()");
  return rowCount ?? 0;
}

/**
 * OpenID Connect login against any provider (authorization code flow with PKCE).
 * The provider is discovered on first use, so the server can start before it.
 */
export class OidcLogin {
  private configuration: Promise<oidc.Configuration> | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly config: Config,
    /** Runs once, when someone logs in for the first time. A failure is logged, not shown. */
    private readonly onFirstLogin?: (userId: string) => Promise<unknown>,
  ) {}

  /**
   * The provider accounts are created under; people are found by email only within it.
   * Without a final "/", which the provider's own name for itself (and so the accounts) may
   * have: compare the two without it.
   */
  get issuer(): string | undefined {
    return this.config.oidc?.issuer;
  }

  get enabled() {
    return Boolean(this.config.oidc);
  }

  private get secure() {
    return this.config.publicUrl.startsWith("https:");
  }

  private discover(): Promise<oidc.Configuration> {
    const settings = this.config.oidc;
    if (!settings) throw new HttpError(503, "login_unavailable", "no identity provider configured");
    if (!this.configuration) {
      const insecure = settings.issuer.startsWith("http:");
      const options: oidc.DiscoveryRequestOptions = {};
      if (insecure) options.execute = [oidc.allowInsecureRequests];
      // Inside a container network the provider may answer on another address than the one
      // browsers use. Requests go to the internal address; the issuer stays the public one.
      if (settings.internalUrl) {
        const internal = settings.internalUrl;
        const rewrite: oidc.CustomFetch = (url, init) =>
          fetch(url.startsWith(settings.issuer) ? internal + url.slice(settings.issuer.length) : url, init as RequestInit);
        options[oidc.customFetch] = rewrite;
      }
      const discover = (issuer: string) =>
        oidc.discovery(new URL(issuer), settings.clientId, settings.clientSecret, undefined, options);
      // Some providers end their issuer in "/", which the settings leave out. On a bare
      // host the two are the same address; with a path, try the other one as well.
      this.configuration = discover(settings.issuer)
        .catch((error: unknown) =>
          new URL(settings.issuer).pathname === "/"
            ? Promise.reject(error)
            : discover(`${settings.issuer}/`).catch(() => Promise.reject(error)),
        )
        .then((configuration) => {
          if (settings.internalUrl) configuration[oidc.customFetch] = options[oidc.customFetch]!;
          return configuration;
        });
      this.configuration.catch(() => (this.configuration = undefined));
    }
    return this.configuration;
  }

  async start(res: http.ServerResponse, returnTo: string) {
    const configuration = await this.discover().catch((error: unknown) => {
      if (error instanceof HttpError) throw error;
      console.error("identity provider unreachable:", error);
      throw new HttpError(503, "login_unavailable", "identity provider unreachable");
    });
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const url = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: this.redirectUri,
      scope: "openid email profile",
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
    });
    const pending = JSON.stringify({ verifier, state, returnTo: safeReturnTo(returnTo) });
    redirect(res, url.href, {
      "set-cookie": cookie(LOGIN_COOKIE, pending, { maxAge: 600, secure: this.secure, path: "/api/auth" }),
    });
  }

  /**
   * The provider sent the person back. A login that did not work out (cancelled, refused by
   * the provider, took too long) returns them to the first page with the reason in
   * `login_error`, which the page explains; they are in a browser, not reading JSON.
   */
  async finish(req: http.IncomingMessage, res: http.ServerResponse) {
    const failed = (reason: string) =>
      redirect(res, `/?login_error=${encodeURIComponent(reason)}`, {
        "set-cookie": cookie(LOGIN_COOKIE, "", { maxAge: 0, secure: this.secure, path: "/api/auth" }),
      });

    const raw = parseCookies(req.headers.cookie).get(LOGIN_COOKIE);
    let pending: ReturnType<typeof parsePending>;
    try {
      if (!raw) throw new Error("no login in progress");
      pending = parsePending(raw);
    } catch {
      return failed("expired");
    }

    let claims: oidc.IDToken | undefined;
    try {
      const configuration = await this.discover();
      const current = new URL(req.url ?? "", this.config.publicUrl);
      const tokens = await oidc.authorizationCodeGrant(configuration, current, {
        pkceCodeVerifier: pending.verifier,
        expectedState: pending.state,
      });
      claims = tokens.claims();
    } catch (error) {
      if (error instanceof HttpError) return failed("unavailable");
      console.error("login failed:", error);
      return failed(loginErrorCode(error));
    }
    if (!claims) return failed("failed");

    const email = emailFromClaims(claims);
    const name =
      (typeof claims.name === "string" && claims.name) ||
      (typeof claims.preferred_username === "string" && claims.preferred_username) ||
      email ||
      claims.sub;
    const { rows } = await this.pool.query<{ id: string; created: boolean }>(
      `INSERT INTO users (oidc_issuer, oidc_subject, email, display_name)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (oidc_issuer, oidc_subject)
       DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name
       RETURNING id, (xmax = 0) AS created`,
      [claims.iss, claims.sub, email, name],
    );
    await renewPersonalAgent(this.pool, rows[0]!.id, name, this.config.sessionDays).catch((error: unknown) =>
      console.error("renewing the personal agent failed:", error),
    );
    const oid = isEntraTenant(claims.iss) && typeof claims.oid === "string" ? claims.oid : null;
    await claimPendingShares(this.pool, rows[0]!.id, claims.iss, email, oid).catch((error: unknown) =>
      console.error("claiming pending shares failed:", error),
    );
    if (rows[0]!.created && this.onFirstLogin) {
      await this.onFirstLogin(rows[0]!.id).catch((error: unknown) => console.error("first-login setup failed:", error));
    }
    const session = await createSession(this.pool, rows[0]!.id, this.secure, this.config.sessionDays);
    redirect(res, pending.returnTo, {
      "set-cookie": [session, cookie(LOGIN_COOKIE, "", { maxAge: 0, secure: this.secure, path: "/api/auth" })],
    });
  }

  /** Ends the session; returns whose it was, if there was one. */
  async logout(req: http.IncomingMessage, res: http.ServerResponse): Promise<string | undefined> {
    const session = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
    const ended = session
      ? await this.pool.query<{ user_id: string }>("DELETE FROM sessions WHERE id = $1 RETURNING user_id", [hashToken(session)])
      : undefined;
    res.writeHead(204, { "set-cookie": cookie(SESSION_COOKIE, "", { maxAge: 0, secure: this.secure }) });
    res.end();
    return ended?.rows[0]?.user_id;
  }

  private get redirectUri() {
    return new URL("/api/auth/callback", this.config.publicUrl).href;
  }
}

/**
 * Documents shared with this person before they had an account become theirs to open.
 * They are recognised by the address the provider vouches for (see emailFromClaims) or by
 * their directory id, and only within the provider the share was made under.
 * Returns the documents gained.
 */
export async function claimPendingShares(
  pool: Pool,
  userId: string,
  issuer: string,
  email: string | null,
  directoryId: string | null,
): Promise<string[]> {
  const { rows } = await pool.query<{ document_id: string }>(
    `WITH claimed AS (
       DELETE FROM pending_members
        WHERE rtrim(oidc_issuer, '/') = rtrim($2, '/') AND (email = lower($3) OR directory_id = $4)
        RETURNING document_id, role
     )
     INSERT INTO document_members (document_id, user_id, role)
     SELECT DISTINCT ON (document_id) document_id, $1, role FROM claimed
     ON CONFLICT (document_id, user_id) DO NOTHING
     RETURNING document_id`,
    [userId, issuer, email, directoryId],
  );
  return rows.map((r) => r.document_id);
}

/** Microsoft's own tenant for personal accounts: not an organisation's directory. */
const MICROSOFT_CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

/** Whether the issuer is one organisation's Microsoft Entra ID directory (not the shared sign-in). */
function isEntraTenant(issuer: unknown): boolean {
  const match = typeof issuer === "string" && /^https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})\/v2\.0$/i.exec(issuer);
  return Boolean(match) && (match as RegExpExecArray)[1]!.toLowerCase() !== MICROSOFT_CONSUMER_TENANT;
}

const looksLikeEmail = (value: unknown): value is string => typeof value === "string" && /^[^@\s]+@[^@\s]+$/.test(value);

/**
 * The address others can find this person by when sharing, or null.
 *
 * Sharing looks people up by email, so an address is kept only when something vouches for
 * it: the standard `email_verified`, Microsoft's `xms_edov` (the domain owner is verified),
 * or the issuer being one organisation's Entra ID directory. In that last case the
 * directory's administrator sets every address, and sharing never looks outside the
 * current issuer, so the sign-in name stands in when the account has no mailbox.
 */
export function emailFromClaims(claims: Record<string, unknown>): string | null {
  const email = looksLikeEmail(claims.email) ? claims.email : null;
  if (email && (claims.email_verified === true || claims.xms_edov === true)) return email;
  if (isEntraTenant(claims.iss)) return email ?? (looksLikeEmail(claims.preferred_username) ? claims.preferred_username : null);
  return null;
}

/**
 * Only paths on this site, so the login cannot be used to bounce people elsewhere.
 * Browsers read `/\\host` as `//host` and drop tabs and line breaks, so those are refused
 * too, and whatever is left must still resolve to this origin.
 */
export function safeReturnTo(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(value)) return "/";
  const base = "http://entrelinha.invalid";
  try {
    const url = new URL(value, base);
    return url.origin === base ? url.pathname + url.search + url.hash : "/";
  } catch {
    return "/";
  }
}

/**
 * A short code for why a login failed: the provider's own (`access_denied` when the person
 * cancels or is not allowed in), or `failed`. Only the code reaches the page, never the
 * provider's free text.
 */
export function loginErrorCode(error: unknown): string {
  const code = (error as { error?: unknown } | null)?.error;
  return typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? code : "failed";
}

function parsePending(raw: string): { verifier: string; state: string; returnTo: string } {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value.verifier === "string" && typeof value.state === "string" && typeof value.returnTo === "string") {
      return { verifier: value.verifier, state: value.state, returnTo: safeReturnTo(value.returnTo) };
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, "login_expired", "login took too long; try again");
}
