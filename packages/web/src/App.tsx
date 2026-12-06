import { useEffect, useState } from "react";
import { schema } from "@margin/schema";

type Health = "checking" | "ok" | "unavailable";

export function App() {
  const [health, setHealth] = useState<Health>("checking");

  useEffect(() => {
    fetch("/api/health")
      .then((res) => res.json() as Promise<{ database: string }>)
      .then((body) => setHealth(body.database === "ok" ? "ok" : "unavailable"))
      .catch(() => setHealth("unavailable"));
  }, []);

  return (
    <main className="app">
      <h1>margin</h1>
      <p>Collaborative documents with review at the centre.</p>
      <dl className="status">
        <dt>Database</dt>
        <dd data-state={health}>{health}</dd>
        <dt>Schema nodes</dt>
        <dd>{Object.keys(schema.nodes).length}</dd>
      </dl>
    </main>
  );
}
