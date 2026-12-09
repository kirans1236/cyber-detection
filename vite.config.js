import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the API runs on :5000 and Vite proxies /api to it, so the
// frontend can always use relative URLs (same code works in production).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://localhost:5000", changeOrigin: true } },
  },
});
