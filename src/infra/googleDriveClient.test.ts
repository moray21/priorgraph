import { describe, expect, it, vi } from "vitest";
import {
  DRIVE_APP_PROPERTY_KEY,
  DRIVE_APP_PROPERTY_VALUE,
  DRIVE_GRAPH_ID_PROPERTY_KEY,
  DRIVE_KIND_PROPERTY_KEY,
  createGoogleDriveClient,
  escapeDriveQueryValue,
} from "./googleDriveClient";

function jsonResponse(body: unknown, status: number = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("googleDriveClient", () => {
  it("Drive クエリ値のバックスラッシュとシングルクォートをエスケープする", () => {
    expect(escapeDriveQueryValue("a'b\\c")).toBe("a\\'b\\\\c");
  });

  it("同名フォルダ重複時に appProperties 付き検索結果から createdTime 最古を採用する", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain(encodeURIComponent(DRIVE_APP_PROPERTY_KEY));
      expect(url).toContain(encodeURIComponent("root_folder"));
      return jsonResponse({
        files: [
          {
            id: "folder-new",
            name: "priorgraph",
            createdTime: "2026-12-30T10:05:00.000Z",
            appProperties: {
              [DRIVE_APP_PROPERTY_KEY]: DRIVE_APP_PROPERTY_VALUE,
              [DRIVE_KIND_PROPERTY_KEY]: "root_folder",
            },
          },
          {
            id: "folder-old",
            name: "priorgraph",
            createdTime: "2026-12-30T10:00:00.000Z",
            appProperties: {
              [DRIVE_APP_PROPERTY_KEY]: DRIVE_APP_PROPERTY_VALUE,
              [DRIVE_KIND_PROPERTY_KEY]: "root_folder",
            },
          },
        ],
      });
    });

    const client = createGoogleDriveClient({
      getAccessToken: () => "tok",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const folder = await client.findOrCreateRootFolder();
    expect(folder.id).toBe("folder-old");
  });

  it("キャッシュ済みフォルダが 404 または trashed の場合は再検索して存在しなければ新規作成する", async () => {
    const fetchImpl = vi
      .fn()
      // verifyCachedEntry -> 404
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Not Found" } }, 404))
      // listAllFiles -> empty
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      // POST create
      .mockResolvedValueOnce(
        jsonResponse({
          id: "folder-created",
          name: "priorgraph",
          createdTime: "2026-12-31T00:00:00.000Z",
          appProperties: {
            [DRIVE_APP_PROPERTY_KEY]: DRIVE_APP_PROPERTY_VALUE,
            [DRIVE_KIND_PROPERTY_KEY]: "root_folder",
          },
        }),
      );

    const client = createGoogleDriveClient({
      getAccessToken: () => "tok",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const folder = await client.findOrCreateRootFolder("stale-id");
    expect(folder.id).toBe("folder-created");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("listGraphFiles はページネーションをたどり重複ファイルを最古 createdTime で正規化する", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          nextPageToken: "page-2",
          files: [
            {
              id: "file-new",
              name: "g1.json",
              createdTime: "2026-12-30T12:00:00.000Z",
              modifiedTime: "2026-12-30T12:00:00.000Z",
              appProperties: { [DRIVE_GRAPH_ID_PROPERTY_KEY]: "g1" },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          files: [
            {
              id: "file-old",
              name: "g1.json",
              createdTime: "2026-12-30T11:00:00.000Z",
              modifiedTime: "2026-12-30T11:30:00.000Z",
              appProperties: { [DRIVE_GRAPH_ID_PROPERTY_KEY]: "g1" },
            },
            {
              id: "file-g2",
              name: "g2.json",
              createdTime: "2026-12-30T11:00:00.000Z",
              modifiedTime: "2026-12-30T11:00:00.000Z",
            },
          ],
        }),
      );

    const client = createGoogleDriveClient({
      getAccessToken: () => "tok",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const map = await client.listGraphFiles("graphs-folder");
    expect(map.get("g1")?.id).toBe("file-old");
    expect(map.get("g2")?.id).toBe("file-g2");
  });

  it("401 はリトライせず auth_required エラーを送出し、429 はバックオフリトライする", async () => {
    const fetch401 = vi.fn(async () =>
      jsonResponse({ error: { message: "Invalid Credentials" } }, 401),
    );
    const client401 = createGoogleDriveClient({
      getAccessToken: () => "expired",
      fetchImpl: fetch401 as unknown as typeof fetch,
      sleep: async () => {},
    });
    await expect(client401.downloadJsonFile("f1")).rejects.toMatchObject({
      name: "DriveApiError",
      code: "auth_required",
      status: 401,
    });
    expect(fetch401).toHaveBeenCalledTimes(1);

    const fetch429 = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Rate limit" } }, 429))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const sleep = vi.fn(async () => {});
    const client429 = createGoogleDriveClient({
      getAccessToken: () => "valid",
      fetchImpl: fetch429 as unknown as typeof fetch,
      sleep,
    });
    const data = await client429.downloadJsonFile("f1");
    expect(data).toEqual({ ok: true });
    expect(fetch429).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("multipart 作成と media 更新を適切な URL・メソッドで呼び出す", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ id: "created-1", modifiedTime: "2026-12-31T00:00:00.000Z" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: "created-1", modifiedTime: "2026-12-31T00:01:00.000Z" }),
      );

    const client = createGoogleDriveClient({
      getAccessToken: () => "valid",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const created = await client.createJsonFile({
      parentId: "root",
      name: "known_concepts.json",
      kind: "known_concepts",
      data: { schemaVersion: 1 },
    });
    expect(created.id).toBe("created-1");
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("uploadType=multipart");
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe("POST");

    const updated = await client.updateJsonFile("created-1", { schemaVersion: 1, updated: true });
    expect(updated.modifiedTime).toBe("2026-12-31T00:01:00.000Z");
    expect(String(fetchImpl.mock.calls[1]?.[0])).toContain("uploadType=media");
    expect(fetchImpl.mock.calls[1]?.[1]?.method).toBe("PATCH");
  });
});
