import {
  AlertCircle,
  BookOpen,
  ChevronRight,
  Compass,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  Trash2,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { GraphMode } from "../../domain/schema";
import type { OpenAlexRateLimitInfo } from "../../infra/openalexClient";
import {
  clearOpenAlexApiKey,
  loadOpenAlexApiKey,
  saveOpenAlexApiKey,
} from "../../infra/openAlexSettings";
import {
  buildArticleMapPipeline,
  buildBookMapPipeline,
  buildConceptMapPipeline,
  buildPaperMapPipeline,
  formatResetDuration,
  PipelineError,
  type PipelineDependencies,
  type PipelineGraphResult,
  type PipelineProgress,
  type WikipediaLang,
} from "../../infra/pipeline";
import { useGraphStore } from "../../store/graphStore";
import { useUiStore, type NewMapPrefill } from "../../store/uiStore";
import { applyCanonicalPromotions, showPipelineToast } from "./pipelineActions";

/** NewMapModal のプロパティ */
export interface NewMapModalProps {
  /** 操作結果を単一ライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
  /** テスト・拡張用のパイプライン依存差し替え */
  pipelineDeps?: PipelineDependencies;
  /** テスト用の API キー保存ストレージ差し替え */
  openAlexStorage?: Storage | null;
}

const MODE_ORDER: readonly GraphMode[] = ["concept", "paper", "article", "book"];

const MODE_TAB_META: Record<GraphMode, { label: string; description: string }> = {
  concept: {
    label: "概念",
    description: "Wikipedia のリンク構造と RefD スコアから前提概念 DAG を作成します。",
  },
  paper: {
    label: "論文",
    description: "DOI / arXiv ID / URL / PDF から OpenAlex の引用論文 DAG を作成します。",
  },
  article: {
    label: "記事",
    description: "Web 記事 URL または貼り付けテキストから前提概念を抽出します。",
  },
  book: {
    label: "書籍",
    description: "書籍の目次テキストから章順序 Prior 付き前提 DAG を作成します。",
  },
};

function renderModeIcon(mode: GraphMode) {
  switch (mode) {
    case "concept":
      return <Compass className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "paper":
      return <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "article":
      return <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "book":
      return <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function formatUsd(value: number): string {
  return `$${value.toFixed(value < 0.01 ? 4 : 2)}`;
}

/**
 * 4 モード（concept / paper / article / book）対応の新規マップ作成ネイティブ `<dialog>` モーダル。
 * - ネイティブ `showModal()` のトップレイヤー・フォーカス封じ込め・ESC 閉じを利用
 * - 進行中の進捗表示・AbortController キャンセル・CORS/PDF/429 エラー案内をモーダル内へ集約
 * - 完了通知および部分失敗警告はモーダル閉鎖後に `ToastViewport` へ表示
 */
export function NewMapModal({ onAnnounce, pipelineDeps, openAlexStorage }: NewMapModalProps) {
  const isNewMapModalOpen = useUiStore((state) => state.isNewMapModalOpen);
  const newMapPrefill = useUiStore((state) => state.newMapPrefill);
  const clearNewMapPrefill = useUiStore((state) => state.clearNewMapPrefill);
  const closeNewMapModal = useUiStore((state) => state.closeNewMapModal);
  const createGraph = useGraphStore((state) => state.createGraph);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const tabRefs = useRef<Record<GraphMode, HTMLButtonElement | null>>({
    concept: null,
    paper: null,
    article: null,
    book: null,
  });
  const conceptInputRef = useRef<HTMLInputElement>(null);
  const articleTextRef = useRef<HTMLTextAreaElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const pressedOutsideRef = useRef(false);

  const [activeMode, setActiveMode] = useState<GraphMode>("concept");
  const [wikiLang, setWikiLang] = useState<WikipediaLang>("ja");
  const [resolveWikipedia, setResolveWikipedia] = useState(true);

  // 各モードの入力状態
  const [conceptKeyword, setConceptKeyword] = useState("");
  const [paperIdentifier, setPaperIdentifier] = useState("");
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [articleInputKind, setArticleInputKind] = useState<"url" | "text">("url");
  const [articleUrl, setArticleUrl] = useState("");
  const [articleTitle, setArticleTitle] = useState("");
  const [articleText, setArticleText] = useState("");
  const [bookTitle, setBookTitle] = useState("");
  const [bookToc, setBookToc] = useState("");

  // OpenAlex 任意 API キー（端末ローカル localStorage 専用）
  const [savedApiKey, setSavedApiKey] = useState<string>(() =>
    openAlexStorage !== undefined
      ? (loadOpenAlexApiKey(openAlexStorage) ?? "")
      : (loadOpenAlexApiKey() ?? ""),
  );
  const [apiKeyDraft, setApiKeyDraft] = useState<string>(savedApiKey);
  const [showApiKey, setShowApiKey] = useState(false);
  const [apiKeyNotice, setApiKeyNotice] = useState<string | null>(null);
  const [rateLimitInfo, setRateLimitInfo] = useState<OpenAlexRateLimitInfo | null>(null);

  // 実行状態
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState<PipelineProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [recommendedFallback, setRecommendedFallback] = useState<"text" | "pdf" | null>(null);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== "undefined" && typeof navigator.onLine === "boolean"
      ? !navigator.onLine
      : false,
  );

  // ブラウザのオンライン/オフライン状態を監視してモーダル内案内バナーを更新する
  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const [appliedPrefill, setAppliedPrefill] = useState<NewMapPrefill | null>(null);

  // Web Share Target 等の事前入力データを一度だけフォームへ反映する（render 中調整で多重描画を回避）
  if (isNewMapModalOpen && newMapPrefill !== null && newMapPrefill !== appliedPrefill) {
    setAppliedPrefill(newMapPrefill);
    setErrorMessage(null);
    setRecommendedFallback(null);
    setCancelNotice(null);
    if (newMapPrefill.mode === "paper") {
      setActiveMode("paper");
      setPaperIdentifier(newMapPrefill.paperIdentifier);
      setPdfFile(null);
    } else if (newMapPrefill.articleInputKind === "url") {
      setActiveMode("article");
      setArticleInputKind("url");
      setArticleUrl(newMapPrefill.articleUrl);
    } else {
      setActiveMode("article");
      setArticleInputKind("text");
      setArticleTitle(newMapPrefill.articleTitle ?? "");
      setArticleText(newMapPrefill.articleText);
    }
  }

  // 適用済みの事前入力データを外部ストアから解放する
  useEffect(() => {
    if (isNewMapModalOpen && newMapPrefill !== null && newMapPrefill === appliedPrefill) {
      clearNewMapPrefill();
    }
  }, [isNewMapModalOpen, newMapPrefill, appliedPrefill, clearNewMapPrefill]);

  // 開閉時にネイティブ dialog の top-layer 状態を同期する
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }

    if (isNewMapModalOpen) {
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") {
          dialog.showModal();
        } else {
          // jsdom など showModal 未実装環境向けフォールバック
          dialog.setAttribute("open", "");
        }
      }
      return;
    }

    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (dialog.open) {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }
  }, [isNewMapModalOpen]);

  // Safari など closedby 非対応ブラウザ向けの light-dismiss フォールバック
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype) {
      return;
    }

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutside(event) && !isGenerating) {
        closeNewMapModal();
      }
      pressedOutsideRef.current = false;
    };

    dialog.addEventListener("pointerdown", handlePointerDown);
    dialog.addEventListener("pointerup", handlePointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", handlePointerDown);
      dialog.removeEventListener("pointerup", handlePointerUp);
    };
  }, [isGenerating, closeNewMapModal]);

  // アンマウント時に進行中リクエストを確実に中断する
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const clearFeedback = () => {
    setErrorMessage(null);
    setRecommendedFallback(null);
    setCancelNotice(null);
  };

  const handleCancelGeneration = () => {
    if (!abortControllerRef.current) {
      return;
    }
    abortControllerRef.current.abort();
    abortControllerRef.current = null;
    setIsGenerating(false);
    setProgress(null);
    setCancelNotice("マップ生成をキャンセルしました。");
    onAnnounce?.("マップ生成をキャンセルしました");
  };

  const handleRequestClose = () => {
    if (isGenerating) {
      handleCancelGeneration();
      return;
    }
    clearFeedback();
    closeNewMapModal();
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = MODE_ORDER.indexOf(activeMode);
    if (currentIndex === -1) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % MODE_ORDER.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + MODE_ORDER.length) % MODE_ORDER.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = MODE_ORDER.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    event.preventDefault();
    const nextMode = MODE_ORDER[nextIndex];
    setActiveMode(nextMode);
    clearFeedback();
    tabRefs.current[nextMode]?.focus();
  };

  const handlePdfChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setPdfFile(file);
    clearFeedback();
  };

  const handleSaveApiKey = () => {
    const trimmed = apiKeyDraft.trim();
    const ok =
      openAlexStorage !== undefined
        ? saveOpenAlexApiKey(trimmed, openAlexStorage)
        : saveOpenAlexApiKey(trimmed);
    if (!ok) {
      setApiKeyNotice("このブラウザ環境では localStorage に保存できませんでした。");
      return;
    }
    setSavedApiKey(trimmed);
    setApiKeyDraft(trimmed);
    setApiKeyNotice(
      trimmed.length > 0
        ? "OpenAlex API キーをこの端末に保存しました（Drive 同期対象外）。"
        : "OpenAlex API キーを削除しました。",
    );
  };

  const handleClearApiKey = () => {
    const ok =
      openAlexStorage !== undefined ? clearOpenAlexApiKey(openAlexStorage) : clearOpenAlexApiKey();
    if (!ok) {
      setApiKeyNotice("API キーの削除に失敗しました。");
      return;
    }
    setSavedApiKey("");
    setApiKeyDraft("");
    setApiKeyNotice("OpenAlex API キーを削除しました。");
  };

  const handleFallbackSwitch = (target: "text" | "pdf") => {
    clearFeedback();
    if (target === "text") {
      setActiveMode("article");
      setArticleInputKind("text");
      requestAnimationFrame(() => {
        articleTextRef.current?.focus();
      });
      return;
    }
    setActiveMode("paper");
    requestAnimationFrame(() => {
      pdfInputRef.current?.focus();
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isGenerating) {
      return;
    }

    clearFeedback();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);
    setProgress({ phase: "detecting", message: "入力内容を確認中..." });

    const isActiveRequest = () =>
      abortControllerRef.current === controller && !controller.signal.aborted;

    const deps: PipelineDependencies = {
      ...pipelineDeps,
      signal: controller.signal,
      openAlexApiKey:
        pipelineDeps?.openAlexApiKey ?? (savedApiKey.length > 0 ? savedApiKey : undefined),
      onProgress: (info) => {
        if (!isActiveRequest()) {
          return;
        }
        setProgress(info);
        pipelineDeps?.onProgress?.(info);
      },
      onRateLimitInfo: (info) => {
        if (!isActiveRequest()) {
          return;
        }
        setRateLimitInfo(info);
        pipelineDeps?.onRateLimitInfo?.(info);
      },
    };

    try {
      let result: PipelineGraphResult;

      if (activeMode === "concept") {
        result = await buildConceptMapPipeline(
          {
            keyword: conceptKeyword,
            lang: wikiLang,
          },
          deps,
        );
      } else if (activeMode === "paper") {
        const pdfPayload = pdfFile
          ? { name: pdfFile.name, data: await pdfFile.arrayBuffer() }
          : undefined;
        if (!isActiveRequest()) {
          return;
        }
        result = await buildPaperMapPipeline(
          {
            identifier: paperIdentifier,
            pdfFile: pdfPayload,
            lang: wikiLang,
          },
          deps,
        );
      } else if (activeMode === "article") {
        result = await buildArticleMapPipeline(
          {
            inputKind: articleInputKind,
            url: articleUrl,
            text: articleText,
            title: articleTitle,
            lang: wikiLang,
            resolveWikipedia,
          },
          deps,
        );
      } else {
        result = await buildBookMapPipeline(
          {
            title: bookTitle,
            tocText: bookToc,
            lang: wikiLang,
            resolveWikipedia,
          },
          deps,
        );
      }

      if (!isActiveRequest()) {
        return;
      }

      if (result.rateLimitInfo) {
        setRateLimitInfo(result.rateLimitInfo);
      }

      await applyCanonicalPromotions(result.promotions);
      if (!isActiveRequest()) {
        return;
      }

      const created = await createGraph(result.graphInput);
      if (!isActiveRequest()) {
        return;
      }

      setIsGenerating(false);
      setProgress(null);
      abortControllerRef.current = null;
      closeNewMapModal();

      if (result.warnings.length > 0) {
        showPipelineToast({
          message: `「${created.title}」を作成しました（${result.warnings[0]}）`,
          variant: "warning",
          onAnnounce,
        });
      } else {
        showPipelineToast({
          message: `「${created.title}」を作成しました（${created.nodes.length} ノード）`,
          variant: "success",
          onAnnounce,
        });
      }
    } catch (error) {
      if (isAbortError(error) || !isActiveRequest()) {
        return;
      }
      if (error instanceof PipelineError) {
        if (error.rateLimitInfo) {
          setRateLimitInfo(error.rateLimitInfo);
        }
        setErrorMessage(error.message);
        setRecommendedFallback(error.recommendedMode ?? null);
        onAnnounce?.(error.message);
      } else {
        const message =
          error instanceof Error && error.message.length > 0
            ? error.message
            : "マップ生成中に予期しないエラーが発生しました。";
        setErrorMessage(message);
        onAnnounce?.(message);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsGenerating(false);
        setProgress(null);
      }
    }
  };

  const dialogClosedByAttr = {
    closedby: isGenerating ? "none" : "any",
  } as Record<string, string>;

  const showRateLimit =
    rateLimitInfo !== null &&
    (rateLimitInfo.dailyRemainingUsd !== undefined ||
      rateLimitInfo.dailyBudgetUsd !== undefined ||
      rateLimitInfo.resetInSeconds !== undefined);

  return (
    <dialog
      ref={dialogRef}
      {...dialogClosedByAttr}
      aria-labelledby="new-map-modal-title"
      onCancel={(event) => {
        event.preventDefault();
        handleRequestClose();
      }}
      onClose={() => {
        if (!isGenerating) {
          clearFeedback();
          closeNewMapModal();
        }
      }}
      className="m-auto w-[min(36rem,calc(100vw-1.5rem))] max-h-[90dvh] rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/40"
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="flex max-h-[90dvh] flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 id="new-map-modal-title" className="text-base font-semibold text-slate-900">
            新規マップを作成
          </h2>
          <button
            type="button"
            onClick={handleRequestClose}
            aria-label="モーダルを閉じる"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="マップ生成モード"
          onKeyDown={handleTabKeyDown}
          className="flex shrink-0 border-b border-slate-200 bg-slate-50/70 px-3"
        >
          {MODE_ORDER.map((mode) => {
            const isSelected = activeMode === mode;
            return (
              <button
                key={mode}
                ref={(el) => {
                  tabRefs.current[mode] = el;
                }}
                id={`new-map-tab-${mode}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`new-map-tabpanel-${mode}`}
                tabIndex={isSelected ? 0 : -1}
                disabled={isGenerating}
                onClick={() => {
                  setActiveMode(mode);
                  clearFeedback();
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 px-2 py-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50 ${
                  isSelected
                    ? "border-indigo-600 text-indigo-700"
                    : "border-transparent text-slate-600 hover:text-slate-900"
                }`}
              >
                {renderModeIcon(mode)}
                <span>{MODE_TAB_META[mode].label}</span>
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {isOffline && (
            <div
              role="note"
              className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950"
            >
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <p>
                オフライン中です。保存済みマップの閲覧・既知切替・ローカル編集は利用できます。概念・論文・URL
                からの新規生成はオンライン復帰後に実行してください（Wikipedia
                照合オフの目次・貼り付けテキストはオフラインでも作成できます）。
              </p>
            </div>
          )}

          <p className="text-xs leading-relaxed text-slate-600">
            {MODE_TAB_META[activeMode].description}
          </p>

          {/* 概念モード */}
          <div
            id="new-map-tabpanel-concept"
            role="tabpanel"
            aria-labelledby="new-map-tab-concept"
            hidden={activeMode !== "concept"}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="concept-keyword-input"
                className="block text-xs font-semibold text-slate-800"
              >
                概念キーワード
              </label>
              <input
                ref={conceptInputRef}
                id="concept-keyword-input"
                type="text"
                autoFocus
                disabled={isGenerating}
                value={conceptKeyword}
                onChange={(event) => setConceptKeyword(event.target.value)}
                placeholder="例: トランスフォーマー (機械学習) / Fourier transform"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
              />
            </div>

            <div className="flex items-center gap-3">
              <label htmlFor="concept-wiki-lang" className="text-xs font-medium text-slate-700">
                Wikipedia 言語
              </label>
              <select
                id="concept-wiki-lang"
                disabled={isGenerating}
                value={wikiLang}
                onChange={(event) => setWikiLang(event.target.value as WikipediaLang)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                <option value="ja">日本語（ja）</option>
                <option value="en">英語（en）</option>
              </select>
            </div>
          </div>

          {/* 論文モード */}
          <div
            id="new-map-tabpanel-paper"
            role="tabpanel"
            aria-labelledby="new-map-tab-paper"
            hidden={activeMode !== "paper"}
            className="space-y-3.5"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="paper-identifier-input"
                className="block text-xs font-semibold text-slate-800"
              >
                DOI / arXiv ID / 論文 URL
              </label>
              <input
                id="paper-identifier-input"
                type="text"
                disabled={isGenerating || pdfFile !== null}
                value={paperIdentifier}
                onChange={(event) => setPaperIdentifier(event.target.value)}
                placeholder="例: 10.48550/arXiv.1706.03762 / 1706.03762 / https://arxiv.org/abs/..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="paper-pdf-input" className="text-xs font-semibold text-slate-800">
                  または PDF ファイルを選択
                </label>
                {pdfFile && (
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => {
                      setPdfFile(null);
                      if (pdfInputRef.current) {
                        pdfInputRef.current.value = "";
                      }
                    }}
                    className="text-[11px] font-medium text-rose-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    選択解除
                  </button>
                )}
              </div>
              <label
                htmlFor="paper-pdf-input"
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 transition-colors hover:border-indigo-400 hover:bg-indigo-50/40"
              >
                <Upload className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">
                  {pdfFile
                    ? pdfFile.name
                    : "PDF を選択（DOI / arXiv 自動検出・未検出時は記事抽出へ切替）"}
                </span>
                <input
                  ref={pdfInputRef}
                  id="paper-pdf-input"
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={isGenerating}
                  onChange={handlePdfChange}
                  className="sr-only"
                />
              </label>
            </div>

            <details className="group rounded-lg border border-slate-200 bg-slate-50/60">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600">
                <ChevronRight
                  className="h-3.5 w-3.5 text-slate-500 transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
                <KeyRound className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <span>詳細設定（OpenAlex API キー・任意）</span>
                {savedApiKey.length > 0 && (
                  <span className="ml-auto rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    設定済み
                  </span>
                )}
              </summary>
              <div className="space-y-2.5 border-t border-slate-200 px-3 py-2.5">
                <p className="text-[11px] leading-relaxed text-slate-600">
                  キーなしでも利用できます。設定した API キーはこの端末の <code>localStorage</code>{" "}
                  のみに保存され、Google Drive 同期や <code>apiCache</code> には含まれません。
                </p>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <input
                      id="openalex-api-key-input"
                      type={showApiKey ? "text" : "password"}
                      value={apiKeyDraft}
                      disabled={isGenerating}
                      autoComplete="off"
                      aria-label="OpenAlex API キー"
                      onChange={(event) => setApiKeyDraft(event.target.value)}
                      placeholder="OpenAlex API キー（任意）"
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((prev) => !prev)}
                      aria-label={showApiKey ? "API キーを隠す" : "API キーを表示"}
                      className="absolute inset-y-0 right-1 inline-flex items-center px-1 text-slate-500 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-indigo-600"
                    >
                      {showApiKey ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={handleSaveApiKey}
                    className="inline-flex min-h-8 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    保存
                  </button>
                  {savedApiKey.length > 0 && (
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={handleClearApiKey}
                      aria-label="保存済み API キーを削除"
                      className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                {apiKeyNotice && <p className="text-[11px] text-slate-700">{apiKeyNotice}</p>}
              </div>
            </details>

            {showRateLimit && (
              <p className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 tabular-nums">
                OpenAlex 利用枠:
                {rateLimitInfo.dailyRemainingUsd !== undefined && (
                  <span> 残り {formatUsd(rateLimitInfo.dailyRemainingUsd)}</span>
                )}
                {rateLimitInfo.dailyBudgetUsd !== undefined && (
                  <span> / {formatUsd(rateLimitInfo.dailyBudgetUsd)}</span>
                )}
                {rateLimitInfo.resetInSeconds !== undefined && (
                  <span>
                    （約 {formatResetDuration(rateLimitInfo.resetInSeconds)} 後にリセット）
                  </span>
                )}
              </p>
            )}
          </div>

          {/* 記事モード */}
          <div
            id="new-map-tabpanel-article"
            role="tabpanel"
            aria-labelledby="new-map-tab-article"
            hidden={activeMode !== "article"}
            className="space-y-3"
          >
            <div
              className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
              role="group"
              aria-label="記事の入力方式"
            >
              <button
                type="button"
                aria-pressed={articleInputKind === "url"}
                disabled={isGenerating}
                onClick={() => {
                  setArticleInputKind("url");
                  clearFeedback();
                }}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-indigo-600 ${
                  articleInputKind === "url"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                URL から取得
              </button>
              <button
                type="button"
                aria-pressed={articleInputKind === "text"}
                disabled={isGenerating}
                onClick={() => {
                  setArticleInputKind("text");
                  clearFeedback();
                }}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-indigo-600 ${
                  articleInputKind === "text"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                テキストを貼付
              </button>
            </div>

            {articleInputKind === "url" ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="article-url-input"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Web 記事 URL
                </label>
                <input
                  id="article-url-input"
                  type="url"
                  disabled={isGenerating}
                  value={articleUrl}
                  onChange={(event) => setArticleUrl(event.target.value)}
                  placeholder="https://example.com/article"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
                />
                <p className="text-[11px] text-slate-500">
                  doi.org / arxiv.org の URL は自動的に論文モードへ切り替わります。CORS
                  で取得できないサイトはテキスト貼付へ誘導します。
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label
                    htmlFor="article-title-input"
                    className="block text-xs font-semibold text-slate-800"
                  >
                    タイトル（任意）
                  </label>
                  <input
                    id="article-title-input"
                    type="text"
                    disabled={isGenerating}
                    value={articleTitle}
                    onChange={(event) => setArticleTitle(event.target.value)}
                    placeholder="例: Attention 機構入門記事"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="article-text-input"
                    className="block text-xs font-semibold text-slate-800"
                  >
                    本文テキスト
                  </label>
                  <textarea
                    ref={articleTextRef}
                    id="article-text-input"
                    rows={5}
                    disabled={isGenerating}
                    value={articleText}
                    onChange={(event) => setArticleText(event.target.value)}
                    placeholder="技術記事やドキュメントの本文を貼り付けてください..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
                  />
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={resolveWikipedia}
                disabled={isGenerating}
                onChange={(event) => setResolveWikipedia(event.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              />
              <span>抽出した概念を Wikipedia で照合して前提順序を補強する</span>
            </label>
          </div>

          {/* 書籍モード */}
          <div
            id="new-map-tabpanel-book"
            role="tabpanel"
            aria-labelledby="new-map-tab-book"
            hidden={activeMode !== "book"}
            className="space-y-3"
          >
            <div className="space-y-1">
              <label
                htmlFor="book-title-input"
                className="block text-xs font-semibold text-slate-800"
              >
                書籍タイトル（任意）
              </label>
              <input
                id="book-title-input"
                type="text"
                disabled={isGenerating}
                value={bookTitle}
                onChange={(event) => setBookTitle(event.target.value)}
                placeholder="例: パターン認識と機械学習"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="book-toc-input"
                className="block text-xs font-semibold text-slate-800"
              >
                目次テキスト
              </label>
              <textarea
                id="book-toc-input"
                rows={6}
                disabled={isGenerating}
                value={bookToc}
                onChange={(event) => setBookToc(event.target.value)}
                placeholder={
                  "第1章 線形代数\n1.1 ベクトル空間\n1.2 固有値分解\n第2章 確率と統計\n2.1 ベイズの定理"
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600 disabled:bg-slate-100"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={resolveWikipedia}
                disabled={isGenerating}
                onChange={(event) => setResolveWikipedia(event.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              />
              <span>目次の章・節を Wikipedia で照合する（オフで即時・0 リクエスト生成）</span>
            </label>
          </div>

          {/* 進捗インジケーター（モーダル内インライン） */}
          {isGenerating && progress !== null && (
            <div className="flex items-start gap-2.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs text-indigo-900">
              <Loader2
                className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-indigo-600"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium">{progress.message}</p>
                {progress.current !== undefined && progress.total !== undefined && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-indigo-200/80">
                    <div
                      className="h-full rounded-full bg-indigo-600 transition-all"
                      style={{
                        width: `${Math.min(100, Math.round((progress.current / Math.max(1, progress.total)) * 100))}%`,
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* キャンセル通知 */}
          {!isGenerating && cancelNotice && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              {cancelNotice}
            </p>
          )}

          {/* エラー・CORS/PDF フォールバック案内 */}
          {!isGenerating && errorMessage && (
            <div
              role="alert"
              className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                <p className="leading-relaxed">{errorMessage}</p>
              </div>
              {recommendedFallback === "text" && (
                <button
                  type="button"
                  onClick={() => handleFallbackSwitch("text")}
                  className="inline-flex min-h-7 items-center rounded-md border border-rose-300 bg-white px-2.5 text-xs font-medium text-rose-900 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  テキスト貼付へ切り替える
                </button>
              )}
              {recommendedFallback === "pdf" && (
                <button
                  type="button"
                  onClick={() => handleFallbackSwitch("pdf")}
                  className="inline-flex min-h-7 items-center rounded-md border border-rose-300 bg-white px-2.5 text-xs font-medium text-rose-900 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  PDF 選択へ切り替える
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={handleRequestClose}
            className="inline-flex min-h-9 items-center rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            {isGenerating ? "キャンセル" : "閉じる"}
          </button>
          <button
            type="submit"
            disabled={isGenerating}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-indigo-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isGenerating && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            <span>{isGenerating ? "生成中..." : "マップを作成"}</span>
          </button>
        </div>
      </form>
    </dialog>
  );
}
