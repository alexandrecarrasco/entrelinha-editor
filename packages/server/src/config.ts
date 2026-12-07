export interface Config {
  port: number;
  databaseUrl: string;
  /** Address browsers use to reach this server, e.g. http://localhost:8080. */
  publicUrl: string;
  /** Folder with the built web app; when unset, the server serves only the API. */
  staticDir: string | undefined;
  /** Folder where uploaded images are kept. */
  assetsDir: string;
  /** Give each person a welcome document on their first login (WELCOME_DOCUMENT=true). */
  welcomeDocument: boolean;
  /** How long a login lasts (SESSION_DAYS). */
  sessionDays: number;
  /** How many bytes of images one person may keep on the server (UPLOAD_QUOTA_MB); 0 for no limit. */
  uploadQuotaBytes: number;
  oidc:
    | {
        issuer: string;
        clientId: string;
        clientSecret: string;
        /** Address the server uses for the provider when it differs from the issuer. */
        internalUrl: string | undefined;
        /** The tenant's id when the provider is Microsoft Entra ID: its directory can be searched. */
        entraTenant: string | undefined;
      }
    | undefined;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const port = Number(env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  }
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, "");

  let oidc: Config["oidc"];
  if (env.ENTRA_TENANT_ID) {
    // Microsoft Entra ID in three values; the rest follows from the tenant.
    const tenant = env.ENTRA_TENANT_ID.trim().toLowerCase();
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(tenant)) {
      throw new Error("ENTRA_TENANT_ID must be the tenant's ID (a GUID like 11111111-2222-3333-4444-555555555555), not its name");
    }
    if (!env.ENTRA_CLIENT_ID || !env.ENTRA_CLIENT_SECRET) {
      throw new Error("ENTRA_TENANT_ID needs ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET");
    }
    oidc = {
      issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
      clientId: env.ENTRA_CLIENT_ID.trim(),
      clientSecret: env.ENTRA_CLIENT_SECRET.trim(),
      internalUrl: undefined,
      entraTenant: tenant,
    };
  } else if (env.OIDC_ISSUER) {
    if (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) {
      throw new Error("OIDC_ISSUER needs OIDC_CLIENT_ID and OIDC_CLIENT_SECRET");
    }
    oidc = {
      issuer: env.OIDC_ISSUER.replace(/\/$/, ""),
      clientId: env.OIDC_CLIENT_ID,
      clientSecret: env.OIDC_CLIENT_SECRET,
      internalUrl: env.OIDC_INTERNAL_URL?.replace(/\/$/, "") || undefined,
      entraTenant: undefined,
    };
  }

  const sessionDays = wholeNumber(env, "SESSION_DAYS", 30, 1, 365);
  const uploadQuotaBytes = wholeNumber(env, "UPLOAD_QUOTA_MB", 1024, 0, 1_000_000) * 1024 * 1024;

  return {
    port,
    databaseUrl,
    publicUrl,
    staticDir: env.STATIC_DIR || undefined,
    assetsDir: env.ASSETS_DIR || "./data/assets",
    welcomeDocument: /^(1|true|yes)$/i.test(env.WELCOME_DOCUMENT ?? ""),
    sessionDays,
    uploadQuotaBytes,
    oidc,
  };
}

function wholeNumber(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return value;
}
