export interface Config {
  port: number;
  databaseUrl: string;
  /** Folder with the built web app; when unset, the server serves only the API. */
  staticDir: string | undefined;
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
  return { port, databaseUrl, staticDir: env.STATIC_DIR || undefined };
}
