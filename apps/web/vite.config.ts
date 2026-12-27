import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "apps/web",
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api/agent": "http://127.0.0.1:3003",
      "/api": "http://127.0.0.1:3001",
      "/mcp": "http://127.0.0.1:3002",
    },
  },
});
