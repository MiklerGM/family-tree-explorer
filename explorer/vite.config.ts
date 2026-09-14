import { defineConfig } from "vite";

// The API is served by the Gramps Web stack in docker-compose; PORT there must
// match. Proxying keeps the browser on one origin, so no CORS and no token in
// the bundle.
export default defineConfig({
  server: {
    proxy: {
      "/api": { target: "http://localhost:8080", changeOrigin: true },
    },
  },
});
