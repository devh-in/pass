import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const BACKEND = process.env.PASS_DEV_BACKEND || "http://127.0.0.1:18903"

// Dev: `bun run dev` (proxies /api and /auth to the Rust backend).
// Prod: `bun run build` -> dist/, embedded by the backend.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // the vault engine is shared with the browser extension
      "@core": path.resolve(import.meta.dirname, "../extension/lib"),
      "hash-wasm": path.resolve(import.meta.dirname, "./node_modules/hash-wasm"),
    },
  },
  base: "/",
  server: {
    proxy: {
      "/api": { target: BACKEND, changeOrigin: true },
      "/auth": { target: BACKEND, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
})
