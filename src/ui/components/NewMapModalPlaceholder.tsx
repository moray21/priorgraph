import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useUiStore } from "../../store/uiStore";

/**
 * Issue #12 本実装まで用いる新規マップ作成モーダル（ネイティブ dialog）のプレースホルダ。
 */
export function NewMapModalPlaceholder() {
  const isNewMapModalOpen = useUiStore((state) => state.isNewMapModalOpen);
  const closeNewMapModal = useUiStore((state) => state.closeNewMapModal);
  const dialogRef = useRef<HTMLDialogElement>(null);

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

    if (dialog.open) {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }
  }, [isNewMapModalOpen]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="new-map-modal-title"
      onCancel={(event) => {
        event.preventDefault();
        closeNewMapModal();
      }}
      onClose={closeNewMapModal}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          closeNewMapModal();
        }
      }}
      className="m-auto w-full max-w-md rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/40"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
        <h2 id="new-map-modal-title" className="text-base font-semibold text-slate-900">
          新規マップを作成
        </h2>
        <button
          type="button"
          onClick={closeNewMapModal}
          aria-label="モーダルを閉じる"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-3 px-5 py-4 text-sm leading-relaxed text-slate-600">
        <p>
          概念キーワード・論文 DOI・Web 記事 URL・書籍目次から前提知識 DAG を自動生成するモーダルは{" "}
          <strong>#12</strong> で接続予定です。
        </p>
        <p className="text-xs text-slate-500">
          現在は同梱のサンプルマップで階層描画・枝刈り・Undo/Redo を確認できます。
        </p>
      </div>

      <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
        <button
          type="button"
          onClick={closeNewMapModal}
          className="inline-flex min-h-8 items-center rounded-md bg-slate-900 px-3 text-xs font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          閉じる
        </button>
      </div>
    </dialog>
  );
}
