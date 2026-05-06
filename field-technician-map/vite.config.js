import path from "path";
import { fileURLToPath } from "url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export default defineConfig({
  plugins: [react()],
  envDir: rootDir,
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"]
    },
    host: true,
    proxy: {
      "/api": {
        target: "https://scg-api.eztraksoftware.com",
        changeOrigin: true
      }
    }
  }
});
