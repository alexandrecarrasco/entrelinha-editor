import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/inter/wght-italic.css";
import "prosemirror-view/style/prosemirror.css";
import "@entrelinha/ext-tables/tables.css";
import { App } from "./App.js";
import { startTheme } from "./theme.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import "./styles.css";

startTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
