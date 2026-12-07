import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "prosemirror-view/style/prosemirror.css";
import "@entrelinha/ext-tables/tables.css";
import { App } from "./App.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
