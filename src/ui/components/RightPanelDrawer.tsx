import { useUiStore } from "../../store/uiStore";
import { HistoryKnownPanel } from "./HistoryKnownPanel";
import { NodeDetailPanel } from "./NodeDetailPanel";

/** RightPanelDrawer のプロパティ */
export interface RightPanelDrawerProps {
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

/**
 * トップヘッダー直下から全高で開く右側フルハイト排他ドロワー。
 * 「過去履歴・既知辞書サイドバー」と「ノード詳細パネル」が同時表示されない不変条件を担保する。
 */
export function RightPanelDrawer({ onAnnounce }: RightPanelDrawerProps) {
  const rightPanel = useUiStore((state) => state.rightPanel);
  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const closeRightPanel = useUiStore((state) => state.closeRightPanel);

  if (rightPanel === "closed") {
    return null;
  }

  const isHistory = rightPanel === "history";
  const contentKey = isHistory ? "history" : `nodeDetail:${selectedNodeId ?? "none"}`;

  return (
    <>
      <div
        className="absolute inset-0 z-20 bg-slate-900/25 md:hidden"
        aria-hidden="true"
        onClick={closeRightPanel}
      />
      <aside
        id="priorgraph-right-panel"
        aria-label={isHistory ? "履歴パネル" : "ノード詳細パネル"}
        className="priorgraph-drawer-enter absolute inset-y-0 right-0 z-30 flex h-full w-full max-w-sm flex-col border-l border-slate-200 bg-white shadow-xl md:static md:z-auto md:w-96 md:max-w-none md:shrink-0 md:shadow-none"
      >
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
