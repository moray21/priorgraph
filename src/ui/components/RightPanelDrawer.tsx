import { useEffect, useRef } from "react";
import { useUiStore, type RightPanelMode } from "../../store/uiStore";
import { HistoryKnownPanel } from "./HistoryKnownPanel";
import { NodeDetailPanel } from "./NodeDetailPanel";

/** RightPanelDrawer のプロパティ */
export interface RightPanelDrawerProps {
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

/**
 * トップヘッダー直下から全高で開く右側フルハイト排他ドロワー。
 * モバイル幅（768px 未満）では履歴＝全幅フルハイトドロワー、ノード詳細＝ボトムシートとして描画し、
 * 「過去履歴・既知辞書サイドバー」と「ノード詳細パネル」が同時表示されない不変条件を担保する。
 */
export function RightPanelDrawer({ onAnnounce }: RightPanelDrawerProps) {
  const rightPanel = useUiStore((state) => state.rightPanel);
  const closeRightPanel = useUiStore((state) => state.closeRightPanel);

  const panelRef = useRef<HTMLElement>(null);
  const previousModeRef = useRef<RightPanelMode>("closed");
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // パネル開閉時のフォーカス遷移・閉鎖時のトリガー要素へのフォーカス復帰を管理する
  useEffect(() => {
    const prev = previousModeRef.current;
    previousModeRef.current = rightPanel;

    if (prev === "closed" && rightPanel !== "closed") {
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
      ) {
        returnFocusRef.current = document.activeElement;
      }
      // 閉じボタン等へ即移動せずパネル領域へ静かにフォーカスし、キーボード操作の迷子を防ぐ
      panelRef.current?.focus({ preventScroll: true });
      return;
    }

    if (prev !== "closed" && rightPanel === "closed") {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      if (target?.isConnected) {
        target.focus({ preventScroll: true });
      }
    }
  }, [rightPanel]);

  if (rightPanel === "closed") {
    return null;
  }

  const isHistory = rightPanel === "history";
  const contentKey = isHistory ? "history" : "nodeDetail";

  return (
    <>
      <div
        className="absolute inset-0 z-20 bg-slate-900/30 md:hidden"
        aria-hidden="true"
        onClick={closeRightPanel}
      />
      <aside
        ref={panelRef}
        id="priorgraph-right-panel"
        tabIndex={-1}
        aria-label={isHistory ? "履歴パネル" : "ノード詳細パネル"}
        className={
          isHistory
            ? "priorgraph-drawer-enter absolute inset-y-0 right-0 z-30 flex h-full w-full flex-col border-l border-slate-200 bg-white shadow-xl focus:outline-none md:static md:z-auto md:w-96 md:shrink-0 md:shadow-none"
            : "priorgraph-sheet-enter absolute inset-x-0 bottom-0 z-30 flex max-h-[85dvh] w-full flex-col rounded-t-2xl border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-2xl focus:outline-none md:static md:z-auto md:h-full md:max-h-none md:w-96 md:shrink-0 md:rounded-none md:border-t-0 md:border-l md:pb-0 md:shadow-none"
        }
      >
        {!isHistory && (
          <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
            <span className="h-1 w-10 rounded-full bg-slate-300" />
          </div>
        )}
        <div
          key={contentKey}
          className="priorgraph-panel-content-enter flex min-h-0 flex-1 flex-col"
        >
          {isHistory ? (
            <HistoryKnownPanel onClose={closeRightPanel} onAnnounce={onAnnounce} />
          ) : (
            <NodeDetailPanel onClose={closeRightPanel} onAnnounce={onAnnounce} />
          )}
        </div>
      </aside>
    </>
  );
}
