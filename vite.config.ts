import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// Vite ビルド設定（React 19 + Tailwind CSS v4 + PWA）
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "PriorGraph",
        short_name: "PriorGraph",
        description: "論文・技術書の前提知識を DAG 化し、予習ルートを作るツール",
        theme_color: "#0f172a",
        background_color: "#ffffff",
        display: "standalone",
        lang: "ja",
      },
    }),
  ],
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
});
