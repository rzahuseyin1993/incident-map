import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
    host: true,
    proxy: {
      "/api": {
        target: "https://scg-api.eztraksoftware.com",
        changeOrigin: true
      }
    }
  },
});
