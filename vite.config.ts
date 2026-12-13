import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "path";

/**
 * Fills in the app-shell list `public/sw.js` is written against. The worker precaches only the
 * entry (so the app starts offline) and caches the rest on request, when a book is taken offline.
 * VERSION is the hash of the file list, so every build gets a fresh cache and drops the old one.
 */
function serviceWorkerShell(): Plugin {
  const EXTRA = ["/index.html", "/manifest.webmanifest", "/favicon.svg", "/icon-192.png", "/icon-512.png"];
  return {
    name: "lexmatches-sw-shell",
    apply: "build",
    writeBundle(options, bundle) {
      const outDir = options.dir ?? "dist";
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) throw new Error("public/sw.js is missing: the app would have no offline shell");

      const all: string[] = [];
      const core: string[] = [...EXTRA];
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (!/\.(js|css|woff2?)$/.test(fileName)) continue;
        all.push("/" + fileName);
        // The entry chunk, its static imports and every stylesheet: enough to boot the app offline.
        if (chunk.type === "chunk" && chunk.isEntry) core.push("/" + fileName, ...chunk.imports.map((f) => "/" + f));
        if (fileName.endsWith(".css")) core.push("/" + fileName);
      }
      const coreList = [...new Set(core)];
      const allList = [...new Set([...all, ...EXTRA])];
      const version = createHash("sha256").update(allList.sort().join("|")).digest("hex").slice(0, 12);

      const source = fs
        .readFileSync(swPath, "utf8")
        .replace("__SHELL_VERSION__", version)
        .replace("self.__SHELL_CORE__", JSON.stringify(coreList))
        .replace("self.__SHELL_ALL__", JSON.stringify(allList));
      if (source.includes("__SHELL_VERSION__")) throw new Error("sw.js placeholders were not substituted");
      fs.writeFileSync(swPath, source);
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    host: "::",
    port: 5173,
    // `npm run dev` talks to the API started by docker compose (host port 8100)
    proxy: {
      "/api": { target: process.env.VITE_API_PROXY ?? "http://localhost:8100", changeOrigin: true },
    },
  },
  plugins: [react(), serviceWorkerShell()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
