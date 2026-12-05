import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

function developmentApiOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("DEV_API_ORIGIN or RENDER_API_ORIGIN must be a valid HTTP(S) origin."); }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("The API origin must contain only an HTTP(S) scheme, hostname, and optional port.");
  }
  return url.origin;
}

export default defineConfig(({ mode }) => {
  // These values configure the local proxy; they are not exposed through VITE_ variables.
  const env = loadEnv(mode, process.cwd(), ["DEV_API_ORIGIN", "RENDER_API_ORIGIN"]);
  const target = developmentApiOrigin(
    env.DEV_API_ORIGIN?.trim() || env.RENDER_API_ORIGIN?.trim() || "http://127.0.0.1:3000",
  );
  const proxy: Record<string, ProxyOptions> = {
    "^/api(?:/|$)": {
      target,
      changeOrigin: true,
      secure: true,
      // Change the upstream Host only. Keep the browser's Origin, cookies,
      // CSRF token, and account binding intact for the backend to validate.
    },
  };

  return {
    plugins: [react()],
    server: { port: 5173, strictPort: true, proxy },
    preview: { port: 4173, strictPort: true, proxy },
    build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  };
});
