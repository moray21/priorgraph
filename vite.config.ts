import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// GitHub Pages 公開用のベースパス
const BASE_PATH = "/priorgraph/";
const PDFJS_CMAPS_SRC_DIR = resolve(__dirname, "node_modules/pdfjs-dist/cmaps");
const PDFJS_CMAPS_SUBDIR = "pdfjs/cmaps";

/**
 * pdfjs-dist の日本語 PDF 用 CMap（.bcmap）を dev 配信・build 出力先へコピーする。
 * バイナリを Git 管理せず、CDN にも依存しないセルフホスト構成にする。
 */
function pdfjsCmapsPlugin(): Plugin {
  const urlPrefix = `${BASE_PATH}${PDFJS_CMAPS_SUBDIR}/`;
  let outDir = resolve(__dirname, "dist");

  return {
    name: "priorgraph-pdfjs-cmaps",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? "";
        const pathname = rawUrl.split("?", 1)[0] ?? "";
        if (!pathname.startsWith(urlPrefix)) {
          next();
          return;
        }
        const relativeFile = pathname.slice(urlPrefix.length);
        if (!relativeFile || relativeFile.includes("\0")) {
          res.statusCode = 400;
          res.end();
          return;
        }
        let decodedFile: string;
        try {
          decodedFile = decodeURIComponent(relativeFile);
        } catch {
          res.statusCode = 400;
          res.end();
          return;
        }
        if (decodedFile.includes("\0")) {
          res.statusCode = 400;
          res.end();
          return;
        }
        const filePath = resolve(PDFJS_CMAPS_SRC_DIR, decodedFile);
        if (!filePath.startsWith(`${PDFJS_CMAPS_SRC_DIR}${sep}`)) {
          res.statusCode = 403;
          res.end();
          return;
        }
        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/octet-stream");
        createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      if (!existsSync(PDFJS_CMAPS_SRC_DIR)) {
        return;
      }
      const targetDir = resolve(outDir, PDFJS_CMAPS_SUBDIR);
      cpSync(PDFJS_CMAPS_SRC_DIR, targetDir, { recursive: true, force: true });
    },
  };
}

// Vite ビルド設定（React 19 + Tailwind CSS v4 + PWA）
export default defineConfig({
  base: BASE_PATH,
  plugins: [
    react(),
    tailwindcss(),
    pdfjsCmapsPlugin(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: [
        "favicon.svg",
        "apple-touch-icon-180x180.png",
        "pwa-192x192.png",
        "pwa-512x512.png",
        "pwa-maskable-512x512.png",
      ],
      manifest: {
        name: "PriorGraph",
        short_name: "PriorGraph",
        description: "論文・技術書の前提知識を DAG 化し、予習ルートを作るツール",
        theme_color: "#0f172a",
        background_color: "#ffffff",
        display: "standalone",
        lang: "ja",
        scope: BASE_PATH,
        start_url: BASE_PATH,
        // 静的ホスティング（GitHub Pages）のため v0.1 は GET 共有のみ対応（POST は v0.2 以降）
        share_target: {
          action: BASE_PATH,
          method: "GET",
          params: {
            title: "title",
            text: "text",
            url: "url",
          },
        },
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        // モダンブラウザ向けの KaTeX woff2 のみ追加 precache し、大容量の woff/ttf は除外する
        // （アイコン・manifest は includeAssets / VitePWA 既定登録と重複しないよう glob から外す）
        globPatterns: ["**/*.{js,css,html,woff2}"],
        // Worker 非対応環境向けフォールバックの重複 elkjs チャンクは初回 precache から除外する
        globIgnores: ["**/layoutEngine-*.js"],
        runtimeCaching: [
          {
            // Workbox が関数を文字列化して sw.js へ出力するため、外部変数クロージャを参照しない
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              url.pathname.startsWith("/priorgraph/assets/") &&
              url.pathname.includes("pdf.worker") &&
              url.pathname.endsWith(".mjs"),
            handler: "CacheFirst",
            options: {
              cacheName: "priorgraph-pdf-worker",
              expiration: {
                maxEntries: 4,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith("/priorgraph/pdfjs/cmaps/"),
            handler: "CacheFirst",
            options: {
              cacheName: "priorgraph-pdf-cmaps",
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 90,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) {
            return undefined;
          }
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) {
            return "react-vendor";
          }
          if (/[\\/]node_modules[\\/](@xyflow|d3-)/.test(id)) {
            return "xyflow-vendor";
          }
          if (/[\\/]node_modules[\\/]katex[\\/]/.test(id)) {
            return "katex-vendor";
          }
          if (/[\\/]node_modules[\\/](dexie|zod|zustand|zundo)[\\/]/.test(id)) {
            return "data-vendor";
          }
          return undefined;
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
});
