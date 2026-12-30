import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xyflow/react/style.css";
import "katex/dist/katex.min.css";
import "./index.css";
import { App } from "./ui/App";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("ルート要素 (#root) が見つかりません。");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
