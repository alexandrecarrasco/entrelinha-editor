/** Thin client for the server's HTTP API. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  const request: RequestInit = { ...rest, headers, credentials: "same-origin" };
  if (json !== undefined) {
    headers.set("content-type", "application/json");
    request.body = JSON.stringify(json);
  }
  const res = await fetch(path, request);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(res.status, String(body.error ?? "error"), String(body.message ?? body.error ?? res.statusText));
  }
  return body as T;
}

export function loginUrl(returnTo = location.pathname + location.search) {
  return `/api/auth/login?return_to=${encodeURIComponent(returnTo)}`;
}

export interface Me {
  id: string;
  kind: "person" | "agent";
  display_name: string;
  email: string | null;
}

export type Role = "owner" | "editor" | "commenter" | "viewer";

export interface DocumentSummary {
  id: string;
  title: string;
  updated_at: string;
  role: Role;
}

export interface Member {
  id: string;
  kind: "person" | "agent";
  display_name: string;
  email: string | null;
  role: Role;
}

/** A share waiting for its person's first login. */
export interface PendingMember {
  email: string;
  display_name: string | null;
  role: Role;
}

export interface DocumentInfo {
  id: string;
  title: string;
  role: Role;
  members: Member[];
  /** Listed for owners only. */
  pending: PendingMember[];
}

/** Someone to share with: an account (`user_id`), or a person in the directory who has not logged in yet. */
export interface PersonSuggestion {
  user_id?: string;
  directory_id?: string;
  name: string;
  email: string | null;
}

export interface Comment {
  id: string;
  user_id: string;
  body: string;
  created_at: string;
}

export interface Thread {
  id: string;
  created_by: string;
  created_at: string;
  resolved_at: string | null;
  comments: Comment[];
}

export interface NamedVersion {
  version: number;
  name: string;
  created_by: string;
  created_at: string;
}

export interface Agent {
  id: string;
  display_name: string;
  created_at: string;
}
