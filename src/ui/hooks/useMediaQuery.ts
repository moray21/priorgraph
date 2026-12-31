import { useCallback, useSyncExternalStore } from "react";

/** Tailwind CSS の `md` ブレークポイント（768px）と揃えたモバイル判定クエリ */
export const MOBILE_MEDIA_QUERY = "(max-width: 767px)";

function getMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia(query);
}

/**
 * 指定メディアクエリの適合状態を購読するフック。
 * `window.matchMedia` 未対応環境（jsdom / SSR）では安全に `false` を返す。
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const mql = getMatchMedia(query);
      if (mql === null || typeof mql.addEventListener !== "function") {
        return () => {};
      }
      mql.addEventListener("change", onStoreChange);
      return () => {
        mql.removeEventListener("change", onStoreChange);
      };
    },
    [query],
  );

  const getSnapshot = useCallback(() => getMatchMedia(query)?.matches ?? false, [query]);

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
