import { createKit } from "@entrelinha/schema";
import { createApp } from "./app.js";
import { deleteExpiredSessions, OidcLogin } from "./auth.js";
import { readConfig } from "./config.js";
import { createPool } from "./db.js";
import { createEntraDirectory } from "./directory.js";
import { createHub } from "./hub.js";
import { migrate } from "./migrations.js";
import { createRouter } from "./routes.js";
import { createWelcomeDocument } from "./welcome.js";
import { EXTENSIONS } from "./extensions.js";

const config = readConfig(process.env);
const pool = createPool(config.databaseUrl);

const applied = await migrate(pool);
if (applied.length) console.log(`applied migrations: ${applied.join(", ")}`);

const kit = createKit(EXTENSIONS);
const { hub, authority } = createHub(pool, config.databaseUrl, kit, { publicUrl: config.publicUrl });
const login = new OidcLogin(
  pool,
  config,
  config.welcomeDocument ? (userId) => createWelcomeDocument(pool, kit, userId) : undefined,
);
if (!login.enabled) console.warn("OIDC_ISSUER is not set: nobody can log in");
const api = createRouter({
  pool,
  authority,
  hub,
  login,
  assetsDir: config.assetsDir,
  publicUrl: config.publicUrl,
  uploadQuotaBytes: config.uploadQuotaBytes,
  sessionDays: config.sessionDays,
  directory: config.oidc?.entraTenant
    ? createEntraDirectory({ tenant: config.oidc.entraTenant, clientId: config.oidc.clientId, clientSecret: config.oidc.clientSecret })
    : undefined,
});
const server = createApp({ db: pool, staticDir: config.staticDir, api, upgrade: hub.handleUpgrade });

server.listen(config.port, () => {
  console.log(`entrelinha server listening on port ${config.port}; extensions: ${kit.extensions.join(", ") || "none"}`);
});

// Sessions that have ended log nobody in; clear them out now and then.
const tidy = () => deleteExpiredSessions(pool).catch((error: unknown) => console.error("session cleanup failed:", error));
void tidy();
setInterval(tidy, 60 * 60 * 1000).unref();

// A promise nobody waited for that fails is a bug, but not a reason to disconnect everyone.
process.on("unhandledRejection", (error) => console.error("unhandled rejection:", error));

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  void hub
    .close()
    .then(() => pool.end())
    .finally(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
