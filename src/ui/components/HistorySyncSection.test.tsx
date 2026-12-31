// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSyncHandler, useSyncStore } from "../../store/syncStore";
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
});
