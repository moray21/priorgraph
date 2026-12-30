// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FormulaBlock } from "./FormulaBlock";

describe("FormulaBlock", () => {
  afterEach(() => {
    cleanup();
  });

  it("正常な LaTeX 数式を KaTeX HTML として描画する", () => {
    const { container } = render(
      <FormulaBlock latex={"\\operatorname{softmax}(z_i) = \\frac{e^{z_i}}{\\sum_j e^{z_j}}"} />,
    );

    const wrapper = container.querySelector('[data-formula-rendered="katex"]');
    expect(wrapper).not.toBeNull();
    expect(container.querySelector(".katex")).not.toBeNull();
  });

  it("不正な LaTeX ではクラッシュせず生 TeX フォールバック表示へ切り替える", () => {
    const invalidLatex = "\\frac{1}{";
    const { container } = render(<FormulaBlock latex={invalidLatex} />);

    expect(container.querySelector('[data-formula-rendered="fallback"]')).not.toBeNull();
    expect(screen.getByText(invalidLatex)).toBeTruthy();
  });

  it("trust: false により \\href{javascript:...} の危険リンクを生成しない", () => {
    const { container } = render(<FormulaBlock latex={"\\href{javascript:alert(1)}{click}"} />);
    const dangerousLinks = container.querySelectorAll('a[href^="javascript:"]');
    expect(dangerousLinks.length).toBe(0);
  });
});
