import { readConfig } from "./config.js";
import { createApp } from "./app.js";
import { createDatabase } from "./db.js";

const config = readConfig(process.env);
const db = createDatabase(config.databaseUrl);
const server = createApp({ db, staticDir: config.staticDir });

server.listen(config.port, () => {
  console.log(`margin server listening on port ${config.port}`);
});

function shutdown() {
  server.close(() => {
    db.end().finally(() => process.exit(0));
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
