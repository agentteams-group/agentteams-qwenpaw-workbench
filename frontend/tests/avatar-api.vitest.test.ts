/**
 * 头像共享存储 API 工厂（审计 P1-2）测试。
 *
 * 走真实 host.fetch / requestJson 通道（fake 后端），锁定三个域重构前的
 * 请求契约：
 * - Worker/Team/Manager 端点与编码；GET 带 Accept、404→null、其他非 2xx
 *   抛裸 `HTTP <status>`（不解析响应体，与旧 fetch 包装一致）；
 * - PUT 原始字节 + Content-Type（缺省 application/octet-stream），经
 *   requestJson 错误映射（`HTTP <status>: <detail>`），matrixSynced /
 *   matrixError 字段原样透传；
 * - DELETE 幂等、Team 返回主房间清理结果、Worker/Manager 仍返回 void；
 * - 薄包装导出名不变（barrel 的 Worker 头像函数仍可用）。
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  AVATAR_GET_ACCEPT,
  avatarPath,
  createAvatarApi,
} from "../src/api/domains/avatarShared";
import {
  deleteManagerAvatar,
  fetchManagerAvatarBlob,
  putManagerAvatar,
} from "../src/api/domains/managerAvatar";
import {
  deleteTeamAvatar,
  fetchTeamAvatarBlob,
  putTeamAvatar,
} from "../src/api/domains/teamAvatar";
import {
  deleteWorkerAvatar,
  fetchWorkerAvatarBlob,
  putWorkerAvatar,
} from "../src/api/domains/workerAvatar";

interface Call {
  path: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

const calls: Call[] = [];
let responder: (path: string, init?: RequestInit) => Response | Promise<Response> = () =>
  new Response(null, { status: 500 });

function recordHeaders(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = init?.headers;
  if (!raw) return out;
  if (raw instanceof Headers) {
    raw.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
  } else if (Array.isArray(raw)) {
    for (const [key, value] of raw) out[String(key).toLowerCase()] = String(value);
  } else {
    for (const [key, value] of Object.entries(raw)) {
      out[key.toLowerCase()] = String(value);
    }
  }
  return out;
}

(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      React: {},
      antd: {},
      useLocale: () => "zh",
      useTheme: () => "light",
      fetch: async (path: string, init?: RequestInit) => {
        calls.push({
          path,
          method: (init?.method || "GET").toUpperCase(),
          headers: recordHeaders(init),
          body: init?.body,
        });
        return await responder(path, init);
      },
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
    },
  },
};

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function errorOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected promise to reject");
}

const PNG = () => new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" });

beforeEach(() => {
  calls.length = 0;
  responder = () => new Response(null, { status: 500 });
});

describe("头像端点与工厂", () => {
  it("avatarPath 按域映射 workers/teams/managers 并编码 name", () => {
    expect(avatarPath("worker", "w 1")).toBe(
      "/agentteams-proxy/controller/api/v1/workers/w%201/avatar",
    );
    expect(avatarPath("team", "team/a")).toBe(
      "/agentteams-proxy/controller/api/v1/teams/team%2Fa/avatar",
    );
    expect(avatarPath("manager", "m-1")).toBe(
      "/agentteams-proxy/controller/api/v1/managers/m-1/avatar",
    );
    expect(AVATAR_GET_ACCEPT).toBe("image/png,image/jpeg,image/gif,image/webp");
  });

  it("createAvatarApi(kind) 暴露 kind + GET/PUT/DELETE（工厂本身可用）", async () => {
    responder = () => new Response(null, { status: 404 });
    const api = createAvatarApi("worker");
    expect(api.kind).toBe("worker");
    expect(api.path("w 1")).toBe(
      "/agentteams-proxy/controller/api/v1/workers/w%201/avatar",
    );
    expect(await api.fetchBlob("w-1")).toBeNull();
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/workers/w-1/avatar",
    );
    expect(calls[0].method).toBe("GET");
  });
});

describe("GET 头像（host.fetch 二进制通道）", () => {
  it("Worker：404 → null；请求带 Accept 头", async () => {
    responder = () => new Response(null, { status: 404 });
    expect(await fetchWorkerAvatarBlob("w-1")).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/workers/w-1/avatar",
    );
    expect(calls[0].method).toBe("GET");
    expect(calls[0].headers.accept).toBe(AVATAR_GET_ACCEPT);
  });

  it("Team：200 返回 Blob；name 编码；仍走 host.fetch（非 requestJson）", async () => {
    responder = () =>
      new Response(new Uint8Array([9, 8, 7]), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    const blob = await fetchTeamAvatarBlob("team/a");
    expect(blob).toBeDefined();
    expect(blob!.size).toBe(3);
    expect(blob!.type).toBe("image/png");
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/teams/team%2Fa/avatar",
    );
    expect(calls[0].headers.accept).toBe(AVATAR_GET_ACCEPT);
  });

  it("Manager：非 404 非 2xx 抛裸 HTTP 状态（不拼响应体 detail，与旧包装一致）", async () => {
    responder = () => jsonResponse({ message: "down" }, 503);
    const e = await errorOf(fetchManagerAvatarBlob("m-1"));
    expect(e.message).toBe("HTTP 503");
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/managers/m-1/avatar",
    );
  });
});

describe("PUT 头像（requestJson 通道）", () => {
  it("Worker：PUT 原始字节 + Content-Type；matrixSynced/matrixError 原样透传", async () => {
    const payload = {
      ok: true,
      avatarUrl: "/agentteams-proxy/controller/api/v1/workers/w-1/avatar",
      version: "v2",
      contentType: "image/png",
      size: 4,
      matrixSynced: false,
      matrixError: "sync timeout",
    };
    responder = () => jsonResponse(payload);
    const image = PNG();
    const result = await putWorkerAvatar("w-1", image);
    expect(result).toEqual(payload);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/workers/w-1/avatar",
    );
    expect(calls[0].headers["content-type"]).toBe("image/png");
    expect(calls[0].body).toBe(image);
  });

  it("Manager：Blob.type 为空时 Content-Type 回退 application/octet-stream", async () => {
    const payload = {
      ok: true,
      avatarUrl: "/u",
      version: "v1",
      contentType: "application/octet-stream",
      size: 2,
    };
    responder = () => jsonResponse(payload);
    const image = new Blob([new Uint8Array([5, 6])]);
    const result = await putManagerAvatar("m-1", image);
    expect(result).toEqual(payload);
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/managers/m-1/avatar",
    );
    expect(calls[0].headers["content-type"]).toBe("application/octet-stream");
  });

  it("Team：matrix 字段透传；PUT 失败保留 requestJson 错误映射", async () => {
    const payload = {
      ok: true,
      avatarUrl: "/t",
      version: "v3",
      contentType: "image/png",
      size: 4,
      matrixSynced: false,
      matrixError: "room not found",
    };
    responder = () => jsonResponse(payload);
    expect(await putTeamAvatar("t-1", PNG())).toEqual(payload);

    responder = () => jsonResponse({ message: "forbidden avatar" }, 403);
    const e = await errorOf(putTeamAvatar("t-1", PNG()));
    expect(e.message).toBe("HTTP 403: forbidden avatar");
  });
});

describe("DELETE 头像", () => {
  it("Team：返回主房间清理结果（matrixSynced/matrixError 透传；旧版 null 也透传）", async () => {
    const payload = { ok: true, matrixSynced: false, matrixError: "room gone" };
    responder = () => jsonResponse(payload);
    expect(await deleteTeamAvatar("t-1")).toEqual(payload);
    expect(calls[0].method).toBe("DELETE");
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/teams/t-1/avatar",
    );
    expect(calls[0].body).toBeUndefined();

    responder = () => jsonResponse(null);
    expect(await deleteTeamAvatar("t-1")).toBeNull();
  });

  it("Worker / Manager：DELETE 幂等且仍返回 void（请求路径各自正确）", async () => {
    responder = () => new Response(null, { status: 204 });
    expect(await deleteWorkerAvatar("w-1")).toBeUndefined();
    expect(calls[0].method).toBe("DELETE");
    expect(calls[0].path).toBe(
      "/agentteams-proxy/controller/api/v1/workers/w-1/avatar",
    );

    responder = () => jsonResponse({ ok: true });
    expect(await deleteManagerAvatar("m-1")).toBeUndefined();
    expect(calls[1].method).toBe("DELETE");
    expect(calls[1].path).toBe(
      "/agentteams-proxy/controller/api/v1/managers/m-1/avatar",
    );
  });
});
