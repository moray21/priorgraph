// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOBILE_MEDIA_QUERY, useMediaQuery } from "./useMediaQuery";

describe("useMediaQuery", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("matchMedia 未対応環境でも安全に false を返す", () => {
    const original = window.matchMedia;
    // @ts-expect-error テスト用に未定義環境を再現する
    delete window.matchMedia;
    try {
      const { result } = renderHook(() => useMediaQuery(MOBILE_MEDIA_QUERY));
      expect(result.current).toBe(false);
    } finally {
      window.matchMedia = original;
    }
  });

  it("matchMedia の初期値と change イベントに追従する", () => {
    let matches = true;
    const listeners = new Set<() => void>();

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: (_event: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_event: string, cb: () => void) => listeners.delete(cb),
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));

    const { result } = renderHook(() => useMediaQuery(MOBILE_MEDIA_QUERY));
    expect(result.current).toBe(true);

    act(() => {
      matches = false;
      for (const listener of listeners) {
        listener();
      }
    });
    expect(result.current).toBe(false);
  });
});
