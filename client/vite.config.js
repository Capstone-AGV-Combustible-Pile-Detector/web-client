import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// The build output (dist/) is fully static. Live data arrives over a
// WebSocket (ws(s)://<relay>/ws), which the service worker does not cache;
// only the app shell is precached so the page loads offline.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png"],
      manifest: {
        name: "Pile Watch",
        short_name: "PileWatch",
        description: "Combustible pile detection dashboard for the mecanum robot (Pi 5, Hailo-8L, YOLOv11n).",
        theme_color: "#E8EBEF",
        background_color: "#E8EBEF",
        display: "standalone",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,webmanifest}"],
        navigateFallback: "/index.html",
        // No runtimeCaching: the old /api/* and /snapshots/* REST routes are
        // gone, and WebSocket traffic is not interceptable by the SW anyway.
      },
    }),
  ],
});
