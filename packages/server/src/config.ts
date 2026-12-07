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
  oidc:
    | {
        issuer: string;
        clientId: string;
        clientSecret: string;
        /** Address the server uses for the provider when it differs from the issuer. */
        internalUrl: string | undefined;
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
  if (env.OIDC_ISSUER) {
    if (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) {
      throw new Error("OIDC_ISSUER needs OIDC_CLIENT_ID and OIDC_CLIENT_SECRET");
    }
    oidc = {
      issuer: env.OIDC_ISSUER.replace(/\/$/, ""),
      clientId: env.OIDC_CLIENT_ID,
      clientSecret: env.OIDC_CLIENT_SECRET,
      internalUrl: env.OIDC_INTERNAL_URL?.replace(/\/$/, "") || undefined,
    };
  }

  return {
    port,
    databaseUrl,
    publicUrl,
    staticDir: env.STATIC_DIR || undefined,
    assetsDir: env.ASSETS_DIR || "./data/assets",
    welcomeDocument: /^(1|true|yes)$/i.test(env.WELCOME_DOCUMENT ?? ""),
    oidc,
  };
}
