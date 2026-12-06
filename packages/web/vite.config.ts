import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    // During development the API runs separately; forward its routes.
    proxy: { "/api": process.env.API_URL ?? "http://localhost:3000" },
  },
});
