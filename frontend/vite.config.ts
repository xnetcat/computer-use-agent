import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig(({ mode }) => {
  // Load env from parent directory (monorepo root)
  const env = loadEnv(mode, "../", "");

  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: {
      port: 3000,
      proxy: {
        "/api": {
          target: env.VITE_API_URL || "http://localhost:8000",
          changeOrigin: true,
        },
        "/static": {
          target: "http://127.0.0.1:8000",
          changeOrigin: true,
        },
        "/auth": {
          target: env.VITE_API_URL || "http://localhost:8000",
          changeOrigin: true,
        },
      },
    },
    define: {
      // Default to localhost:8000 for local development if not set
      "import.meta.env.VITE_API_URL": JSON.stringify(
        env.VITE_API_URL || "http://localhost:8000"
      ),
      "import.meta.env.VITE_WS_URL": JSON.stringify(
        env.VITE_WS_URL || "ws://localhost:8000"
      ),
    },
  };
});
