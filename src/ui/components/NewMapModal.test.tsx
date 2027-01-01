// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalId } from "../../domain/schema";
import { OPENALEX_API_KEY_STORAGE_KEY } from "../../infra/openAlexSettings";
import { OpenAlexApiError, type OpenAlexClient } from "../../infra/openalexClient";
import type { WikipediaClient, WikipediaPageData } from "../../infra/wikipediaClient";
import { db } from "../../store/db";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import { NewMapModal } from "./NewMapModal";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function makeWikiClient(pages: Record<string, WikipediaPageData>): WikipediaClient {
  return {
    async fetchPageMetas() {
      return new Map();
    },
    async fetchPageLinks() {
      return new Map();
    },
    async fetchPages(titles) {
      const map = new Map<string, WikipediaPageData>();
      for (const title of titles) {
        map.set(
          title,
          pages[title] ?? {
            status: "missing",
            requestedTitle: title,
            title,
            lang: "ja",
            summary: "",
            leadLinks: [],
            bodyLinks: [],
          },
        );
      }
      return map;
    },
    async searchTitles() {
      return [];
    },
  };
}

function makeOpenAlexClient(overrides: Partial<OpenAlexClient> = {}): OpenAlexClient {
  return {
    fetchWorkById: vi.fn(async () => null),
    fetchWorkByDoi: vi.fn(async () => null),
    fetchWorkByArxivId: vi.fn(async () => null),
    fetchWorksByIds: vi.fn(async () => new Map()),
    buildCitationGraphFromDoi: vi.fn(async () => null),
    buildCitationGraphFromArxivId: vi.fn(async () => null),
    buildCitationGraphFromWorkId: vi.fn(async () => null),
    ...overrides,
  };
}

describe("NewMapModal", () => {
  beforeEach(async () => {
    await db.graphs.clear();
    await db.knownConcepts.clear();
    await db.apiCache.clear();
    await db.syncState.clear();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("4 モードタブが roving tabIndex と矢印キーで切り替わる", () => {
    useUiStore.getState().openNewMapModal();
    render(<NewMapModal openAlexStorage={createMemoryStorage()} />);

    const conceptTab = screen.getByRole("tab", { name: "概念" });
    const paperTab = screen.getByRole("tab", { name: "論文" });
    const bookTab = screen.getByRole("tab", { name: "書籍" });

    expect(conceptTab.getAttribute("aria-selected")).toBe("true");
    expect(conceptTab.getAttribute("tabindex")).toBe("0");
    expect(paperTab.getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(conceptTab, { key: "ArrowRight" });
    expect(paperTab.getAttribute("aria-selected")).toBe("true");
    expect(paperTab.getAttribute("tabindex")).toBe("0");

    fireEvent.keyDown(paperTab, { key: "End" });
    expect(bookTab.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(bookTab, { key: "Home" });
    expect(conceptTab.getAttribute("aria-selected")).toBe("true");
  });

  it("概念モードでマップを作成するとストア保存・モーダル閉鎖・成功トースト表示が行われる", async () => {
    const wikiClient = makeWikiClient({
      線形代数: {
        status: "ok",
        requestedTitle: "線形代数",
        title: "線形代数",
        lang: "ja",
        wikidataQid: "Q82571",
        canonicalId: "wd:Q82571",
        summary: "ベクトル空間と線形写像の理論",
        sourceUrl: "https://ja.wikipedia.org/wiki/%E7%B7%9A%E5%BD%A2%E4%BB%A3%E6%95%B0",
        leadLinks: ["行列"],
        bodyLinks: ["行列"],
      },
      行列: {
        status: "ok",
        requestedTitle: "行列",
        title: "行列",
        lang: "ja",
        wikidataQid: "Q44337",
        canonicalId: "wd:Q44337",
        summary: "数を矩形に並べたもの",
        sourceUrl: "https://ja.wikipedia.org/wiki/%E8%A1%8C%E5%88%97",
        leadLinks: [],
        bodyLinks: [],
      },
    });

    const onAnnounce = vi.fn();
    useUiStore.getState().openNewMapModal();
    render(
      <NewMapModal
        onAnnounce={onAnnounce}
        openAlexStorage={createMemoryStorage()}
        pipelineDeps={{ createWikipediaClient: () => wikiClient }}
      />,
    );

    fireEvent.change(screen.getByLabelText("概念キーワード"), { target: { value: "線形代数" } });
    fireEvent.click(screen.getByRole("button", { name: "マップを作成" }));

    await waitFor(() => {
      expect(useUiStore.getState().isNewMapModalOpen).toBe(false);
    });
    expect(useGraphStore.getState().activeGraph?.title).toBe("線形代数");
    expect(useGraphStore.getState().graphs).toHaveLength(1);
    expect(useUiStore.getState().toast?.variant).toBe("success");
    expect(onAnnounce).toHaveBeenCalled();
  });

  it("記事 URL の CORS フォールバック時にワンクリックでテキスト貼付タブへ切り替わる", async () => {
    useUiStore.getState().openNewMapModal();
    render(
      <NewMapModal
        openAlexStorage={createMemoryStorage()}
        pipelineDeps={{
          extractUrl: async () => ({
            kind: "cors_fallback",
            url: "https://example.com/post",
            reason: "cors",
            recommendedMode: "text",
            message: "CORS のため取得できません。テキスト貼付に切り替えてください。",
          }),
        }}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "記事" }));
    fireEvent.change(screen.getByLabelText("Web 記事 URL"), {
      target: { value: "https://example.com/post" },
    });
    fireEvent.click(screen.getByRole("button", { name: "マップを作成" }));

    const switchButton = await screen.findByRole("button", { name: "テキスト貼付へ切り替える" });
    fireEvent.click(switchButton);

    expect(screen.getByLabelText("本文テキスト")).toBeDefined();
  });

  it("OpenAlex API キーを端末ローカル保存でき、apiCache に混入しない", async () => {
    const storage = createMemoryStorage();
    useUiStore.getState().openNewMapModal();
    render(
      <NewMapModal
        openAlexStorage={storage}
        pipelineDeps={{
          openAlexClient: makeOpenAlexClient({
            buildCitationGraphFromDoi: vi.fn(async () => {
              throw new OpenAlexApiError({
                message: "budget exhausted",
                status: 429,
                code: "daily_budget",
                retryable: false,
                rateLimit: { dailyRemainingUsd: 0, dailyBudgetUsd: 1, resetInSeconds: 1200 },
              });
            }),
          }),
        }}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "論文" }));
    const summary = screen.getByText("詳細設定（OpenAlex API キー・任意）");
    fireEvent.click(summary);

    fireEvent.change(screen.getByLabelText("OpenAlex API キー"), {
      target: { value: "my-local-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(storage.getItem(OPENALEX_API_KEY_STORAGE_KEY)).toBe("my-local-key");
    expect(await db.apiCache.count()).toBe(0);

    fireEvent.change(screen.getByLabelText("DOI / arXiv ID / 論文 URL"), {
      target: { value: "10.1000/test-doi" },
    });
    fireEvent.click(screen.getByRole("button", { name: "マップを作成" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("日次利用枠");
    expect(screen.getByText(/残り \$0\.0000/)).toBeDefined();
    expect(alert.textContent).not.toContain("my-local-key");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "保存済み API キーを削除" }));
    });
    expect(storage.getItem(OPENALEX_API_KEY_STORAGE_KEY)).toBeNull();
  });

  it("ESC / cancel イベントでモーダルを閉じられる", () => {
    useUiStore.getState().openNewMapModal();
    const { container } = render(<NewMapModal openAlexStorage={createMemoryStorage()} />);
    const dialog = container.querySelector("dialog");
    expect(dialog).not.toBeNull();

    fireEvent(dialog as HTMLDialogElement, new Event("cancel", { cancelable: true }));
    expect(useUiStore.getState().isNewMapModalOpen).toBe(false);
  });

  it("論文モードで未対応の DOI を入力してもモーダル内エラー表示に収まり閉じない", async () => {
    useUiStore.getState().openNewMapModal();
    render(
      <NewMapModal
        openAlexStorage={createMemoryStorage()}
        pipelineDeps={{
          openAlexClient: makeOpenAlexClient({
            buildCitationGraphFromDoi: vi.fn(async () => ({
              targetNodeId: "openalex:W1" as CanonicalId,
              nodes: [],
              edges: [],
              removedCycleEdges: [],
              removedTransitiveEdges: [],
              seedConcepts: [],
            })),
          }),
        }}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "論文" }));
    fireEvent.change(screen.getByLabelText("DOI / arXiv ID / 論文 URL"), {
      target: { value: "invalid-identifier" },
    });
    fireEvent.click(screen.getByRole("button", { name: "マップを作成" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("有効な DOI または arXiv ID");
    expect(useUiStore.getState().isNewMapModalOpen).toBe(true);
  });

  it("キャンセル直後に再送信しても、1 回目の遅延終了が 2 回目のローディング状態を消さない", async () => {
    const deferreds: Array<{
      resolve: (value: Map<string, WikipediaPageData>) => void;
    }> = [];
    const wikiClient: WikipediaClient = {
      async fetchPageMetas() {
        return new Map();
      },
      async fetchPageLinks() {
        return new Map();
      },
      fetchPages() {
        return new Promise((resolve) => {
          deferreds.push({ resolve });
        });
      },
      async searchTitles() {
        return [];
      },
    };

    useUiStore.getState().openNewMapModal();
    render(
      <NewMapModal
        openAlexStorage={createMemoryStorage()}
        pipelineDeps={{ createWikipediaClient: () => wikiClient }}
      />,
    );

    fireEvent.change(screen.getByLabelText("概念キーワード"), { target: { value: "初回概念" } });
    fireEvent.click(screen.getByRole("button", { name: "マップを作成" }));
    expect(screen.getByRole("button", { name: "生成中..." }).hasAttribute("disabled")).toBe(true);
    expect(deferreds).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(screen.getByRole("button", { name: "マップを作成" })).toBeDefined();

    fireEvent.change(screen.getByLabelText("概念キーワード"), { target: { value: "再送概念" } });
    fireEvent.click(screen.getByRole("button", { name: "マップを作成" }));
    expect(deferreds).toHaveLength(2);

    // 1 回目のリクエストが遅れて完了しても 2 回目のローディング表示が維持されること
    await act(async () => {
      deferreds[0]?.resolve(
        new Map([
          [
            "初回概念",
            {
              status: "ok",
              requestedTitle: "初回概念",
              title: "初回概念",
              lang: "ja",
              wikidataQid: "Q1",
              canonicalId: "wd:Q1",
              summary: "old",
              leadLinks: [],
              bodyLinks: [],
            },
          ],
        ]),
      );
      await Promise.resolve();
    });

    expect(screen.getByRole("button", { name: "生成中..." }).hasAttribute("disabled")).toBe(true);
    expect(useUiStore.getState().isNewMapModalOpen).toBe(true);

    // 2 回目が完了したらマップが保存されてモーダルが閉じる
    await act(async () => {
      deferreds[1]?.resolve(
        new Map([
          [
            "再送概念",
            {
              status: "ok",
              requestedTitle: "再送概念",
              title: "再送概念",
              lang: "ja",
              wikidataQid: "Q2",
              canonicalId: "wd:Q2",
              summary: "new",
              leadLinks: [],
              bodyLinks: [],
            },
          ],
        ]),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useUiStore.getState().isNewMapModalOpen).toBe(false);
    });
    expect(useGraphStore.getState().activeGraph?.title).toBe("再送概念");
  });

  it("Web Share Target 等の事前入力を各モードのフォームへ一度だけ反映する", async () => {
    useUiStore.getState().openNewMapModalWithPrefill({
      mode: "paper",
      paperIdentifier: "1706.03762",
    });
    render(<NewMapModal openAlexStorage={createMemoryStorage()} />);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "論文" }).getAttribute("aria-selected")).toBe("true");
    });
    expect((screen.getByLabelText("DOI / arXiv ID / 論文 URL") as HTMLInputElement).value).toBe(
      "1706.03762",
    );
    expect(useUiStore.getState().newMapPrefill).toBeNull();

    // 記事テキスト共有も反映される
    act(() => {
      useUiStore.getState().openNewMapModalWithPrefill({
        mode: "article",
        articleInputKind: "text",
        articleTitle: "共有タイトル",
        articleText: "共有本文テキスト",
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "記事" }).getAttribute("aria-selected")).toBe("true");
    });
    expect((screen.getByLabelText("タイトル（任意）") as HTMLInputElement).value).toBe(
      "共有タイトル",
    );
    expect((screen.getByLabelText("本文テキスト") as HTMLTextAreaElement).value).toBe(
      "共有本文テキスト",
    );
  });

  it("オフライン状態と online/offline イベントに連動して案内バナーを表示する", () => {
    const onLineSpy = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    useUiStore.getState().openNewMapModal();
    render(<NewMapModal openAlexStorage={createMemoryStorage()} />);

    expect(screen.queryByRole("note")).toBeNull();

    act(() => {
      onLineSpy.mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByRole("note").textContent).toContain("オフライン中です");

    act(() => {
      onLineSpy.mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.queryByRole("note")).toBeNull();
  });
});
