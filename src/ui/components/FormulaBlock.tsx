import katex from "katex";
import { useMemo } from "react";

/** FormulaBlock のプロパティ */
export interface FormulaBlockProps {
  /** KaTeX で描画する LaTeX 数式文字列 */
  latex: string;
}

type FormulaRenderResult = { ok: true; html: string } | { ok: false };

/**
 * KaTeX による安全なブロック数式描画コンポーネント。
 * `trust: false` でスクリプト埋め込みを防ぎ、パース失敗時は生 TeX をフォールバック表示する。
 */
export function FormulaBlock({ latex }: FormulaBlockProps) {
  const rendered = useMemo<FormulaRenderResult>(() => {
    try {
      const html = katex.renderToString(latex, {
        displayMode: true,
        throwOnError: true,
        strict: "ignore",
        trust: false,
        maxExpand: 1000,
      });
      return { ok: true, html };
    } catch {
      return { ok: false };
    }
  }, [latex]);

  if (!rendered.ok) {
    return (
      <div
        data-formula-rendered="fallback"
        className="overflow-x-auto rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950"
      >
        <p className="mb-1.5 text-[11px] font-medium text-amber-800">
          数式の描画に失敗したため TeX 原文を表示しています
        </p>
        <pre className="whitespace-pre-wrap break-all font-mono text-[11px]">
          <code>{latex}</code>
        </pre>
      </div>
    );
  }

  return (
    <div
      data-formula-rendered="katex"
      className="priorgraph-formula overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900"
      // KaTeX の trust: false 出力のみをそのまま埋め込む
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  );
}
