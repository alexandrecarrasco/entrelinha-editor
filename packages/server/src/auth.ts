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
}

const SESSION_COOKIE = "entrelinha_session";
const LOGIN_COOKIE = "entrelinha_login";
const SESSION_DAYS = 30;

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
      "SELECT id, kind, display_name, email FROM users WHERE token_hash = $1 AND kind = 'agent'",
      [hashToken(bearer)],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }
  const session = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
  if (!session) return null;
  const { rows } = await pool.query(
    `SELECT u.id, u.kind, u.display_name, u.email
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
    [hashToken(session)],
  );
  return rows[0] ? toUser(rows[0]) : null;
}

function toUser(row: { id: string; kind: "person" | "agent"; display_name: string; email: string | null }): User {
  return { id: row.id, kind: row.kind, displayName: row.display_name, email: row.email };
}

/** Starts a session for `userId` and returns the Set-Cookie header value. */
export async function createSession(pool: Pool, userId: string, secure: boolean): Promise<string> {
  const token = newToken();
  await pool.query(
    `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`,
    [hashToken(token), userId],
  );
  return cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure });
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

  /** The provider accounts are created under; people are found by email only within it. */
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
      this.configuration = oidc
        .discovery(new URL(settings.issuer), settings.clientId, settings.clientSecret, undefined, options)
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

  async finish(req: http.IncomingMessage, res: http.ServerResponse) {
    const configuration = await this.discover();
    const raw = parseCookies(req.headers.cookie).get(LOGIN_COOKIE);
    if (!raw) throw new HttpError(400, "login_expired", "login took too long; try again");
    const pending = parsePending(raw);

    const current = new URL(req.url ?? "", this.config.publicUrl);
    const tokens = await oidc.authorizationCodeGrant(configuration, current, {
      pkceCodeVerifier: pending.verifier,
      expectedState: pending.state,
    });
    const claims = tokens.claims();
    if (!claims) throw new HttpError(502, "login_failed", "provider returned no ID token");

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
    if (rows[0]!.created && this.onFirstLogin) {
      await this.onFirstLogin(rows[0]!.id).catch((error: unknown) => console.error("first-login setup failed:", error));
    }
    const session = await createSession(this.pool, rows[0]!.id, this.secure);
    redirect(res, pending.returnTo, {
      "set-cookie": [session, cookie(LOGIN_COOKIE, "", { maxAge: 0, secure: this.secure, path: "/api/auth" })],
    });
  }

  async logout(req: http.IncomingMessage, res: http.ServerResponse) {
    const session = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
    if (session) await this.pool.query("DELETE FROM sessions WHERE id = $1", [hashToken(session)]);
    res.writeHead(204, { "set-cookie": cookie(SESSION_COOKIE, "", { maxAge: 0, secure: this.secure }) });
    res.end();
  }

  private get redirectUri() {
    return new URL("/api/auth/callback", this.config.publicUrl).href;
  }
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
