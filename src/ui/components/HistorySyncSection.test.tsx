// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSyncAuthHandlers, registerSyncHandler, useSyncStore } from "../../store/syncStore";
import { HistorySyncSection } from "./HistorySyncSection";

describe("HistorySyncSection", () => {
  beforeEach(() => {
    useSyncStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    useSyncStore.getState().reset();
  });

  it("未連携時はローカル保存表示となり、auth_required 時は再認証導線を表示して triggerSync を呼ぶ", () => {
    render(<HistorySyncSection />);
    expect(screen.getByRole("region", { name: "Google Drive 同期" })).toBeTruthy();
    expect(screen.getByText("ローカル保存")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Google Drive と同期する" })).toBeTruthy();

    const syncHandler = vi.fn(async () => {});
    registerSyncHandler(syncHandler);
    act(() => {
      useSyncStore.setState({
        isSignedIn: true,
        status: "auth_required",
        dirtyKnown: true,
        dirtyGraphIds: ["g-1"],
        lastSyncAt: "2026-12-30T10:00:00.000Z",
      });
    });

    expect(screen.getByText("再認証が必要")).toBeTruthy();
    expect(screen.getByText("未同期: 2 件")).toBeTruthy();
    expect(screen.getByText(/最終同期:/)).toBeTruthy();

    const reauthButton = screen.getByRole("button", { name: "Google Drive を再認証する" });
    expect(reauthButton.textContent).toBe("再認証する");
    fireEvent.click(reauthButton);
    expect(syncHandler).toHaveBeenCalledTimes(1);
  });

  it("syncing 中は操作ボタンを無効化する", () => {
    useSyncStore.setState({
      isSignedIn: true,
      status: "syncing",
    });
    render(<HistorySyncSection />);
    const button = screen.getByRole("button", {
      name: "Google Drive と同期する",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("同期中...");
  });

  it("連携済み時は連携解除ボタンを表示して disconnectSync を呼び、Client ID 未設定時は案内を表示する", () => {
    const { rerender } = render(<HistorySyncSection />);
    expect(screen.getByText(/Google Client ID 未設定/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Google Drive 連携を解除する" })).toBeNull();

    const disconnectSpy = vi.fn(async () => {
      useSyncStore.getState().setSignedIn(false);
    });
    registerSyncAuthHandlers({
      connect: vi.fn(async () => {}),
      disconnect: disconnectSpy,
    });
    act(() => {
      useSyncStore.setState({
        isSignedIn: true,
        status: "synced",
      });
    });
    rerender(<HistorySyncSection />);
    const disconnectBtn = screen.getByRole("button", { name: "Google Drive 連携を解除する" });
    fireEvent.click(disconnectBtn);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });

  it("未サインイン時の error 状態で再試行を押すと triggerSync ではなく connectSync を呼ぶ", () => {
    const syncHandler = vi.fn(async () => {});
    const connectSpy = vi.fn(async () => {});
    registerSyncHandler(syncHandler);
    registerSyncAuthHandlers({
      connect: connectSpy,
      disconnect: vi.fn(async () => {}),
    });

    useSyncStore.setState({
      isSignedIn: false,
      status: "error",
      errorMessage: "スクリプトの読み込みに失敗しました",
    });

    render(<HistorySyncSection />);
    const retryButton = screen.getByRole("button", { name: "Google Drive と同期する" });
    expect(retryButton.textContent).toBe("再試行");
    fireEvent.click(retryButton);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(syncHandler).not.toHaveBeenCalled();
  });
});
