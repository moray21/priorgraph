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
      },
    }),
  ],
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
});
