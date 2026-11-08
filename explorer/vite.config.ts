import { defineConfig } from "vite";

// The API is served by the Gramps Web stack in docker-compose; PORT there must
// match. Proxying keeps the browser on one origin, so no CORS and no token in
// the bundle.
export default defineConfig({
  // Caddy serves the explorer under this prefix and Gramps Web owns the
  // rest of the origin; asset URLs have to carry it.
  base: "/tree/",
  server: {
    proxy: {
      "/api": { target: "http://localhost:8080", changeOrigin: true },
    },
  },
});
