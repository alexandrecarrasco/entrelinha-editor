/**
 * The organisation's directory: the people who could log in, including those who have not
 * yet. Used to pick who to share a document with.
 *
 * With Microsoft Entra ID this is Microsoft Graph, read with the application's own
 * credentials. It needs the application permission `User.ReadBasic.All` with admin consent
 * (see docs/entra-id.md); without it every call fails and sharing falls back to the people
 * who have already logged in.
 */

export interface DirectoryPerson {
  /** The directory's id for the account (Entra's object id). */
  id: string;
  name: string;
  /** The address they are known by: their mailbox, or else their sign-in name. */
  email: string | null;
}

export interface Directory {
  /** People whose name or address starts with `query`. */
  search(query: string, limit?: number): Promise<DirectoryPerson[]>;
  get(id: string): Promise<DirectoryPerson | null>;
}

export class DirectoryUnavailable extends Error {}

interface GraphUser {
  id: string;
  displayName?: string | null;
  mail?: string | null;
  userPrincipalName?: string | null;
}

const GRAPH = "https://graph.microsoft.com/v1.0";
const FIELDS = "id,displayName,mail,userPrincipalName";
const looksLikeEmail = (value: unknown): value is string => typeof value === "string" && /^[^@\s]+@[^@\s]+$/.test(value);

export function createEntraDirectory(
  settings: { tenant: string; clientId: string; clientSecret: string },
  fetchImpl: typeof fetch = fetch,
): Directory {
  let token: { value: string; expires: number } | undefined;

  async function accessToken(): Promise<string> {
    if (token && token.expires > Date.now() + 60_000) return token.value;
    const res = await fetchImpl(`https://login.microsoftonline.com/${settings.tenant}/oauth2/v2.0/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        scope: "https://graph.microsoft.com/.default",
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !body.access_token) throw new DirectoryUnavailable(`no directory token: ${body.error ?? res.status}`);
    token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 300) * 1000 };
    return token.value;
  }

  async function graph<T>(path: string): Promise<T | null> {
    const res = await fetchImpl(GRAPH + path, { headers: { authorization: `Bearer ${await accessToken()}` } });
    if (res.status === 404) return null;
    if (!res.ok) {
      // 403: the permission is missing or not consented.
      throw new DirectoryUnavailable(`directory answered ${res.status}`);
    }
    return (await res.json()) as T;
  }

  const person = (user: GraphUser): DirectoryPerson => {
    const email = looksLikeEmail(user.mail) ? user.mail : looksLikeEmail(user.userPrincipalName) ? user.userPrincipalName : null;
    return { id: user.id, name: user.displayName || email || user.id, email };
  };

  return {
    async search(query, limit = 8) {
      // A quote inside an OData string is written twice.
      const q = query.replace(/'/g, "''");
      const filter = ["displayName", "givenName", "surname", "mail", "userPrincipalName"]
        .map((field) => `startswith(${field},'${q}')`)
        .join(" or ");
      const params = new URLSearchParams({ $filter: filter, $select: FIELDS, $top: String(limit) });
      const found = await graph<{ value: GraphUser[] }>(`/users?${params}`);
      return (found?.value ?? []).map(person);
    },
    async get(id) {
      const user = await graph<GraphUser>(`/users/${encodeURIComponent(id)}?$select=${FIELDS}`);
      return user ? person(user) : null;
    },
  };
}
