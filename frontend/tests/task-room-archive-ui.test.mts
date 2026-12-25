// 任务房归档 UI（TaskRoomArchive.tsx）交互单测：
// - ArchivedTaskRoomsDialog：列表 + 权限门控（恢复/删除按 can_*）、删除二次
//   确认、成功/未确认回执、错误可读、空态、重试、onChanged 刷新；
// - TaskRoomArchiveSection：非任务房/旧 Controller 隐藏、活跃任务房归档
//   （确认后 POST）、已归档取消归档/删除（can_* 门控）、无权限文案、错误可读。
// 运行：node --experimental-strip-types --test tests/task-room-archive-ui.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = React.createElement;

function stubPlugin(stubs: Record<string, string>, namespace: string) {
  return {
    name: `${namespace}-stubs`,
    setup(buildApi: {
      onResolve: (
        opts: { filter: RegExp },
        cb: (args: { path: string }) => { path: string; namespace: string },
      ) => void;
      onLoad: (
        opts: { filter: RegExp; namespace: string },
        cb: (args: { path: string }) => { contents: string; loader: "js" },
      ) => void;
    }) {
      for (const spec of Object.keys(stubs)) {
        const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        buildApi.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
          path: spec,
          namespace,
        }));
      }
      buildApi.onLoad(
        { filter: /.*/, namespace },
        (args) => ({ contents: stubs[args.path], loader: "js" }),
      );
    },
  };
}

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", {
    value: win.navigator,
    configurable: true,
  });
  for (const key of [
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLButtonElement",
    "Element",
    "Node",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "localStorage",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "Blob",
  ]) {
    const value = (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) g[key] = value;
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const Button = (p: Record<string, unknown>) =>
    E(
      "button",
      {
        type: "button",
        disabled: p.disabled === true,
        "data-loading": p.loading ? "1" : undefined,
        onClick: p.onClick as never,
      },
      p.children as never,
    );
  const Tag = (p: Record<string, unknown>) =>
    E("span", { "data-tag": "1" }, p.children as never);
  const Modal = (p: Record<string, unknown>) => {
    if (!p.open) return null;
    const footer =
      p.footer === null
        ? null
        : [
            E(
              "button",
              {
                key: "ok",
                type: "button",
                disabled:
                  ((p.okButtonProps as Record<string, unknown> | undefined)
                    ?.disabled as boolean | undefined) === true,
                onClick: p.onOk as never,
              },
              p.okText as never,
            ),
            E(
              "button",
              { key: "cancel", type: "button", onClick: p.onCancel as never },
              p.cancelText as never,
            ),
          ];
    return E(
      "div",
      { "data-modal": "1" },
      E("div", { "data-modal-title": "1" }, p.title as never),
      p.children as never,
      footer,
    );
  };
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: { React, antd: { Button, Tag, Modal }, antdIcons: {} },
  };
  g.__taskRoomArchiveUiTest = {};
}

const domainStub = `
  export const TASK_ROOM_ID_RE = /^![^\\s/?#\\\\]{1,254}$/;
  const h = () => globalThis.__taskRoomArchiveUiTest;
  export const fetchArchivedTaskRooms = () => h().fetchArchivedTaskRooms();
  export const fetchTaskRoomArchiveStatus = (id) => h().fetchTaskRoomArchiveStatus(id);
  export const mutateTaskRoom = (id, action) => h().mutateTaskRoom(id, action);
  export const taskRoomArchiveError = (e, tr) => h().taskRoomArchiveError(e, tr);
`;

const commonStubs: Record<string, string> = {
  "../api/domains/taskRoomArchive": domainStub,
  "../theme": `
    export const useThemeColors = () => ({
      mode: "light", cardBg: "#fff", text: "#111", textSecondary: "#666",
      border: "#ddd", hoverBg: "#eee", ok: "#389e0d", fail: "#cf1322",
    });
  `,
  "../i18n": `
    const tr = (text, vars) => {
      let out = text;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          out = out.split("{" + k + "}").join(String(v));
        }
      }
      return out;
    };
    export const useT = () => tr;
  `,
};

async function loadUi(tmp: string) {
  const entry = path.join(here, "..", "src", "components", "TaskRoomArchive.tsx");
  const outfile = path.join(tmp, "task-room-archive-ui.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [stubPlugin(commonStubs, "task-room-archive-ui")],
  });
  return (await import(pathToFileURL(outfile).href)) as {
    ArchivedTaskRoomsDialog: (props: Record<string, unknown>) => unknown;
    TaskRoomArchiveSection: (props: Record<string, unknown>) => unknown;
  };
}

type Act = (cb: () => Promise<void> | void) => Promise<void>;
const flush = async (act: Act) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

interface UiHooks {
  fetchArchivedTaskRooms: () => Promise<unknown[]>;
  fetchTaskRoomArchiveStatus: (id: string) => Promise<unknown>;
  mutateTaskRoom: (id: string, action: string) => Promise<unknown>;
  taskRoomArchiveError: (e: unknown, tr: (t: string) => string) => string;
}
function hooks(): UiHooks {
  return (globalThis as Record<string, unknown>).__taskRoomArchiveUiTest as UiHooks;
}
const errorText = (e: unknown) => {
  const err = e instanceof Error ? e.message : String(e);
  return `可读错误：${err}`;
};

const roomA = {
  roomId: "!a:hs",
  name: "TASK：p1",
  teamName: "alpha",
  memberCount: 3,
  canArchive: true,
  canDelete: true,
};
const roomB = {
  roomId: "!b:hs",
  name: "TASK：p2",
  teamName: "beta",
  memberCount: 2,
  canArchive: false,
  canDelete: false,
};

test("已归档任务房对话框：列表 / 权限门控 / 恢复 / 删除二次确认 / 成功刷新", async () => {
  installDom();
  const mutateCalls: unknown[][] = [];
  let changed = 0;
  let closed = 0;
  let listCalls = 0;
  hooks().fetchArchivedTaskRooms = async () => {
    listCalls += 1;
    return [roomA, roomB];
  };
  hooks().fetchTaskRoomArchiveStatus = async () => null;
  hooks().mutateTaskRoom = async (id, action) => {
    mutateCalls.push([id, action]);
    return { roomId: id, action, confirmed: true };
  };
  hooks().taskRoomArchiveError = errorText;
  const tmp = mkdtempSync(path.join(tmpdir(), "task-room-archive-ui-"));
  try {
    const { ArchivedTaskRoomsDialog } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(ArchivedTaskRoomsDialog, {
          open: true,
          onClose: () => {
            closed += 1;
          },
          onChanged: () => {
            changed += 1;
          },
        }) as never,
      );
    });
    await flush(act);
    const text = () => container.textContent || "";
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (t: string) =>
      buttons().find((b) => (b.textContent || "").trim() === t);
    const buttonsByText = (t: string) =>
      buttons().filter((b) => (b.textContent || "").trim() === t);

    assert.equal(listCalls, 1, "打开即拉取一次");
    assert.match(text(), /已归档任务房/);
    assert.match(text(), /TASK：p1/);
    assert.match(text(), /alpha · 3 人 · 已归档/);
    assert.match(text(), /TASK：p2/);
    assert.match(text(), /归档 ≠ 删除：归档可恢复，删除不可恢复。/);
    // 权限门控：只有 roomA（can_archive/can_delete）出 恢复 / 删除；roomB 只读。
    assert.equal(buttonsByText("恢复").length, 1);
    assert.equal(buttonsByText("删除").length, 1);
    assert.match(text(), /只读/);

    // 恢复：POST unarchive → 成功提示 + onChanged + 列表刷新。
    await act(async () => {
      buttonByText("恢复")!.click();
    });
    await flush(act);
    assert.deepEqual(mutateCalls[0], ["!a:hs", "unarchive"]);
    assert.equal(changed, 1);
    assert.equal(listCalls, 2, "动作成功后刷新列表");
    assert.match(text(), /已恢复任务房「TASK：p1」/);

    // 删除：先弹二次确认（永久删除不可恢复），确认后才 POST delete。
    await act(async () => {
      buttonByText("删除")!.click();
    });
    await flush(act);
    assert.match(text(), /永久删除任务房「TASK：p1」？/);
    assert.match(text(), /删除后任务房及其任务文件将永久移除，不可恢复；来源会话不受影响。/);
    assert.equal(mutateCalls.length, 1, "未确认前不发 delete");
    await act(async () => {
      buttonByText("永久删除")!.click();
    });
    await flush(act);
    assert.deepEqual(mutateCalls[1], ["!a:hs", "delete"]);
    assert.equal(changed, 2);
    assert.match(text(), /已永久删除任务房「TASK：p1」/);

    // 关闭按钮。
    await act(async () => {
      buttonByText("关闭")!.click();
    });
    assert.equal(closed, 1);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("已归档任务房对话框：空态 / 不支持（旧 Controller）/ 动作错误 / 未确认回执", async () => {
  installDom();
  let mode: "empty" | "unsupported" | "error" | "unconfirmed" = "empty";
  let listCalls = 0;
  hooks().fetchArchivedTaskRooms = async () => {
    listCalls += 1;
    if (mode === "empty") return [];
    if (mode === "unsupported") throw new Error("HTTP 404: task_room_archive_unsupported");
    if (mode === "error") throw new Error("HTTP 502: boom");
    return [roomA];
  };
  hooks().fetchTaskRoomArchiveStatus = async () => null;
  hooks().mutateTaskRoom = async (id, action) => {
    if (mode === "unconfirmed") return { roomId: id, action, confirmed: false };
    throw new Error("HTTP 403: task_room_forbidden");
  };
  hooks().taskRoomArchiveError = errorText;
  const tmp = mkdtempSync(path.join(tmpdir(), "task-room-archive-ui-err-"));
  try {
    const { ArchivedTaskRoomsDialog } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = async () => {
      await act(async () => {
        root.render(
          E(ArchivedTaskRoomsDialog, { open: true, onClose: () => undefined }) as never,
        );
      });
      await flush(act);
    };
    const text = () => container.textContent || "";
    const buttonByText = (t: string) =>
      (Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]).find(
        (b) => (b.textContent || "").trim() === t,
      );

    // 空态。
    await render();
    assert.match(text(), /没有归档任务房/);
    root.unmount();

    // 旧 Controller：可读错误 + 重试（重试重新拉取）。
    mode = "unsupported";
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(
        E(ArchivedTaskRoomsDialog, { open: true, onClose: () => undefined }) as never,
      );
    });
    await flush(act);
    assert.match(text(), /可读错误：HTTP 404: task_room_archive_unsupported/);
    const before = listCalls;
    await act(async () => {
      buttonByText("重试")!.click();
    });
    await flush(act);
    assert.equal(listCalls, before + 1, "重试重新拉取");

    // 动作 403：可读错误显示、不假装成功。
    mode = "error";
    await act(async () => {
      buttonByText("重试")!.click();
    });
    await flush(act);
    assert.match(text(), /可读错误：HTTP 502: boom/);
    mode = "unconfirmed";
    await act(async () => {
      buttonByText("重试")!.click();
    });
    await flush(act);
    assert.match(text(), /TASK：p1/);
    // 先切回 200 列表（unconfirmed 模式返回 [roomA]）；恢复动作返回未确认回执。
    await act(async () => {
      buttonByText("恢复")!.click();
    });
    await flush(act);
    assert.match(text(), /操作已提交，但未能确认状态，请刷新后查看。/);
    assert.doesNotMatch(text(), /已恢复任务房/);
    root2.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("房间详情「任务房归档」区：非任务房/旧 Controller 隐藏；活跃归档走确认", async () => {
  installDom();
  let status: unknown = { isTaskRoom: false, archived: false, canArchive: false, canDelete: false };
  let statusError = false;
  const mutateCalls: unknown[][] = [];
  let changed = 0;
  hooks().fetchArchivedTaskRooms = async () => [];
  hooks().fetchTaskRoomArchiveStatus = async () => {
    if (statusError) throw new Error("HTTP 502: boom");
    return status;
  };
  hooks().mutateTaskRoom = async (id, action) => {
    mutateCalls.push([id, action]);
    return { roomId: id, action, confirmed: true };
  };
  hooks().taskRoomArchiveError = errorText;
  const tmp = mkdtempSync(path.join(tmpdir(), "task-room-archive-section-"));
  try {
    const { TaskRoomArchiveSection } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const render = async () => {
      await act(async () => {
        root.render(
          E(TaskRoomArchiveSection, {
            roomId: "!task:hs",
            roomName: "TASK：p1",
            onChanged: (a: string) => {
              changed += 1;
              changedActions.push(a);
            },
          }) as never,
        );
      });
      await flush(act);
    };
    const changedActions: string[] = [];
    let root = createRoot(container);
    const text = () => container.textContent || "";
    const buttonByText = (t: string) =>
      (Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]).find(
        (b) => (b.textContent || "").trim() === t,
      );

    // 非任务房 → 不渲染任何内容。
    await render();
    assert.equal(container.textContent, "");
    root.unmount();

    // 状态读取失败 → fail-closed 隐藏（不误显示入口）。
    root = createRoot(container);
    statusError = true;
    await render();
    assert.equal(container.textContent, "");
    root.unmount();

    // 活跃任务房：归档按钮 → 确认 → POST archive → 回读成功后状态更新。
    statusError = false;
    status = { isTaskRoom: true, archived: false, canArchive: true, canDelete: false };
    root = createRoot(container);
    await render();
    assert.match(text(), /任务房归档/);
    assert.match(text(), /未归档/);
    assert.ok(buttonByText("归档"));
    assert.equal(buttonByText("取消归档"), undefined);
    assert.equal(buttonByText("删除任务房"), undefined);
    await act(async () => {
      buttonByText("归档")!.click();
    });
    await flush(act);
    assert.match(text(), /归档任务房「TASK：p1」？/);
    assert.match(text(), /归档后所有成员将停止同步该任务房；历史消息和产物保留，可随时在「已归档任务房」恢复。/);
    assert.equal(mutateCalls.length, 0, "确认前不归档");
    status = { isTaskRoom: true, archived: true, canArchive: true, canDelete: true };
    await act(async () => {
      buttonByText("确认归档")!.click();
    });
    await flush(act);
    assert.deepEqual(mutateCalls[0], ["!task:hs", "archive"]);
    assert.equal(changed, 1);
    assert.deepEqual(changedActions, ["archive"]);
    assert.match(text(), /已归档/);
    assert.match(text(), /已提交归档，房间将不再同步/);
    assert.ok(buttonByText("取消归档"));
    assert.ok(buttonByText("删除任务房"));
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("房间详情「任务房归档」区：取消归档 / 删除确认 / 权限只读 / 动作错误", async () => {
  installDom();
  let status: Record<string, unknown> = {
    isTaskRoom: true,
    archived: true,
    canArchive: true,
    canDelete: true,
  };
  let mutateError: Error | undefined;
  const mutateCalls: unknown[][] = [];
  let changedActions: string[] = [];
  hooks().fetchArchivedTaskRooms = async () => [];
  hooks().fetchTaskRoomArchiveStatus = async () => status;
  hooks().mutateTaskRoom = async (id, action) => {
    mutateCalls.push([id, action]);
    if (mutateError) throw mutateError;
    if (action === "delete") {
      return { roomId: id, action, confirmed: false, deleted: false };
    }
    if (action === "unarchive") {
      status = { ...status, archived: false };
      return { roomId: id, action, confirmed: true, archived: false };
    }
    return { roomId: id, action, confirmed: true };
  };
  hooks().taskRoomArchiveError = errorText;
  const tmp = mkdtempSync(path.join(tmpdir(), "task-room-archive-section2-"));
  try {
    const { TaskRoomArchiveSection } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    let root = createRoot(container);
    const render = async () => {
      await act(async () => {
        root.render(
          E(TaskRoomArchiveSection, {
            roomId: "!task:hs",
            roomName: "TASK：p1",
            onChanged: (a: string) => changedActions.push(a),
          }) as never,
        );
      });
      await flush(act);
    };
    const text = () => container.textContent || "";
    const buttonByText = (t: string) =>
      (Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]).find(
        (b) => (b.textContent || "").trim() === t,
      ) as HTMLButtonElement | undefined;

    await render();
    assert.match(text(), /已归档/);
    // 取消归档：直接动作（无二次确认）。
    await act(async () => {
      buttonByText("取消归档")!.click();
    });
    await flush(act);
    assert.deepEqual(mutateCalls[0], ["!task:hs", "unarchive"]);
    assert.deepEqual(changedActions, ["unarchive"]);
    assert.match(text(), /已取消归档，房间将重新出现/);
    assert.match(text(), /未归档/);

    // 回到已归档状态测删除确认 + 未确认回执。
    status = { isTaskRoom: true, archived: true, canArchive: true, canDelete: true };
    root.unmount();
    root = createRoot(container);
    await render();
    await act(async () => {
      buttonByText("删除任务房")!.click();
    });
    await flush(act);
    assert.match(text(), /永久删除任务房「TASK：p1」？/);
    assert.equal(mutateCalls.length, 1, "确认前不删除");
    await act(async () => {
      buttonByText("永久删除")!.click();
    });
    await flush(act);
    assert.deepEqual(mutateCalls[1], ["!task:hs", "delete"]);
    assert.match(text(), /操作已提交，但未能确认状态，请刷新后查看。/);
    root.unmount();

    // 无权限：只显示说明，无动作按钮。
    status = { isTaskRoom: true, archived: true, canArchive: false, canDelete: false };
    changedActions = [];
    root = createRoot(container);
    await render();
    assert.match(text(), /当前身份无权归档或删除该任务房。/);
    assert.equal(buttonByText("归档"), undefined);
    assert.equal(buttonByText("取消归档"), undefined);
    assert.equal(buttonByText("删除任务房"), undefined);
    root.unmount();

    // 动作错误（409）→ 可读错误，状态不变。
    status = { isTaskRoom: true, archived: true, canArchive: true, canDelete: true };
    mutateError = new Error("HTTP 409: task_room_conflict");
    root = createRoot(container);
    await render();
    await act(async () => {
      buttonByText("取消归档")!.click();
    });
    await flush(act);
    assert.match(text(), /可读错误：HTTP 409: task_room_conflict/);
    assert.doesNotMatch(text(), /已取消归档/);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
