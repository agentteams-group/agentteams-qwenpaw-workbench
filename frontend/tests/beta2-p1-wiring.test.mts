// beta2 P1 切片接线守卫（静态）：确认各入口真的挂上了组件/动作，避免
// 「组件写了但没入口 / 入口被搬走」：
// - #427 归档：聊天房间列表「已归档任务房」→ ArchivedTaskRoomsDialog；
//   房间详情 Drawer → TaskRoomArchiveSection；归档动作 → 父侧刷新；
// - #418 Worker 诊断：任务巡检 Drawer → TaskWorkerDiagnostics；
// - #414 任务产物卡：RoomChatBubbles 对 m.notice + taskArtifact 渲染
//   TaskArtifactCard；ChatIR 不把产物通知吸收进过程条；任务文件区走
//   downloadViaHost；
// - #401：模型目录 qwen3.8-flash 已入 builtin（行为测试见 model-catalog）。
// 运行：node --experimental-strip-types --test tests/beta2-p1-wiring.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("#427 任务房归档入口：房间列表对话框 + 房间详情区 + 动作后刷新", () => {
  // beta9.28 起 TeamOverview 退役删除；聊天房间列表与「已归档任务房」入口
  // 已整体移植到 TeamRoomsPanel（归档对话框/强制刷新回调同在此）。
  const teamOverview = read("components/TeamRoomsPanel.tsx");
  assert.match(teamOverview, /import \{ ArchivedTaskRoomsDialog \} from "\.\/TaskRoomArchive"/);
  assert.match(teamOverview, /<ArchivedTaskRoomsDialog/);
  assert.match(teamOverview, /tr\("已归档任务房"\)/);
  // 恢复/删除后强制刷新（/teams/sync 服务端缓存 60s → 必须 force）。
  assert.match(teamOverview, /onChanged=\{\(\) => \(onRoomsRefreshForce \?\? onRefresh\)\?\.\(\)\}/);
  assert.match(teamOverview, /onRoomsRefreshForce\?: \(\) => void;/);
  assert.match(read("WorkbenchPage.tsx"), /onRoomsRefreshForce=\{handleRoomsRefreshForce\}/);
  assert.match(read("WorkbenchPageDerived.ts"), /const handleRoomsRefreshForce = React\.useCallback/);

  const drawer = read("components/RoomInfoDrawer.tsx");
  assert.match(drawer, /import \{ TaskRoomArchiveSection \} from "\.\/TaskRoomArchive"/);
  assert.match(drawer, /<TaskRoomArchiveSection/);
  assert.match(drawer, /roomId=\{roomId\}/);
  assert.match(drawer, /onChanged=\{onRoomArchived\}/);

  // 房间详情区只在 RoomChatSidebar 里传 onRoomArchived（RoomChat → Sidebar 透传）。
  const sidebar = read("components/RoomChatSidebar.tsx");
  assert.match(sidebar, /onRoomArchived=\{p\.onRoomArchived\}/);
  const roomChat = read("components/RoomChat.tsx");
  assert.match(roomChat, /onRoomArchived\?: \(action: "archive" \| "unarchive" \| "delete"\) => void;/);

  // 父侧：归档/删除 → 清空当前房间并强刷列表；取消归档只刷列表。
  const page = read("WorkbenchPage.tsx");
  assert.match(page, /onRoomArchived=\{handleRoomArchived\}/);
  const actions = read("WorkbenchPageActions.ts");
  assert.match(actions, /const handleRoomArchived = React\.useCallback/);
  assert.match(actions, /if \(action === "archive" \|\| action === "delete"\) \{\s*setActiveRoom\(null\);/);
  assert.match(actions, /void refreshRooms\(true, true\);/);
});

test("#427 归档契约：只走 task-rooms（不依赖 /tasks 列表）；归档≠删除文案；权限门控", () => {
  const domain = read("api/domains/taskRoomArchive.ts");
  assert.match(domain, /\/agentteams-proxy\/task-rooms/);
  assert.doesNotMatch(domain, /\/tasks\?/);
  assert.doesNotMatch(domain, /controller\/api\/v1\/tasks/);
  const ui = read("components/TaskRoomArchive.tsx");
  assert.match(ui, /tr\("归档 ≠ 删除：归档可恢复，删除不可恢复。"\)/);
  assert.match(ui, /canArchive/);
  assert.match(ui, /canDelete/);
  assert.match(ui, /tr\("当前身份无权归档或删除该任务房。"\)/);
  // 自动归档（默认 15 天）提示。
  assert.match(ui, /tr\("已完成任务的任务房在长期闲置后会被 Controller 自动归档（默认 15 天，可由管理员调整或关闭），归档后可在本列表恢复。"\)/);
  // 动作均为 POST 到 /task-rooms/{roomId}/{archive|unarchive|delete}。
  assert.match(ui, /fetchTaskRoomArchiveStatus/);
  assert.match(ui, /mutateTaskRoom/);
});

test("#418 Worker 诊断：任务详情入口 + 管理员门控 + 按需（点击才拉取）", () => {
  const panels = read("workflowboard/panels.tsx");
  assert.match(panels, /import \{ TaskWorkerDiagnostics \} from "\.\/TaskWorkerDiagnostics"/);
  assert.match(panels, /\{assignee \? <TaskWorkerDiagnostics worker=\{assignee\} \/> : null\}/);
  const diag = read("workflowboard/TaskWorkerDiagnostics.tsx");
  // 管理员门控：auth.admin === true 才渲染；未知/失败 fail-closed 隐藏。
  assert.match(diag, /fetchControllerAuth/);
  assert.match(diag, /setAllowed\(auth\.admin === true\)/);
  // 按需：load 只在点击/刷新时调用（无 setInterval / 轮询）。
  assert.doesNotMatch(diag, /setInterval/);
  assert.match(diag, /onClick=\{\(\) => \(open \? setState\(null\) : void load\(\)\)\}/);
  // 退出记录 + 实时采样展示。
  assert.match(diag, /tr\("最近一次退出"\)/);
  assert.match(diag, /tr\("OOMKilled（内存不足）"\)/);
  assert.match(diag, /CPU \$\{metrics\.cpuPercent\.toFixed\(1\)\}%/);
  const domain = read("api/domains/workerMonitoring.ts");
  assert.match(domain, /\/monitoring\/worker\/\$\{encodeURIComponent\(name\)\}/);
});

test("#414 产物下载卡：m.notice 分支渲染 + 不吸收进过程条 + 任务文件区下载", () => {
  const bubbles = read("components/RoomChatBubbles.tsx");
  assert.match(bubbles, /import \{ TaskArtifactCard \} from "\.\/TaskArtifactCard"/);
  assert.match(
    bubbles,
    /if \(msg\.msgtype === "m\.notice" && msg\.taskArtifact\) \{\s*return <TaskArtifactCard artifact=\{msg\.taskArtifact\} t=\{t\} tr=\{tr\} \/>;/,
  );
  // 任务产物通知不得被误当思考/过程 notice 吸收（长文件名场景）。
  const ir = read("chat/ChatIR.ts");
  assert.match(ir, /if \(msg\.taskArtifact\) return false;/);
  const adapter = read("chat/roomAdapter.ts");
  assert.match(adapter, /m\.taskArtifact \? \{ taskArtifact: m\.taskArtifact \}/);
  // 下载只走既有 Controller 鉴权读面；不采用 marker 里的任意 url。
  const lib = read("lib/taskArtifact.ts");
  assert.match(lib, /TASK_ARTIFACT_API_BASE/);
  assert.match(lib, /\/tasks\/\$\{encodeURIComponent\(ref\.taskId\)\}\/files\?/);
  const card = read("components/TaskArtifactCard.tsx");
  assert.match(card, /downloadViaHost\(apiPath, artifact\.name\)/);
  assert.doesNotMatch(card, /artifact\.url/);
  // 任务文件区（TaskFileTraceSections）也提供已发布产物下载。
  const tfs = read("components/TaskFileTraceSections.tsx");
  assert.match(tfs, /downloadViaHost/);
  assert.match(tfs, /artifactId/);
  // chat 读模型只在 m.notice 上挂 taskArtifact。
  const chat = read("api/domains/chat.ts");
  assert.match(chat, /effectiveMsgtype === "m\.notice"/);
  assert.match(chat, /parseTaskArtifactNotice\(content\[TASK_ARTIFACT_CONTENT_KEY\]\)/);
});

test("#422 验收卡：#422 补充（提交标题+影响/提交详情/仅对本次提交生效）不破坏旧流程", () => {
  const card = read("components/RuntimeApprovalCard.tsx");
  assert.match(card, /是否批准「\(\.\+\)」这份提交？/);
  assert.match(card, /tr\("提交详情"\)/);
  assert.match(card, /tr\("仅对本次提交生效"\)/);
  assert.match(card, /tr\(taskReview \? "批准交付" : "批准"\)/);
  assert.match(card, /tr\(taskReview \? "拒绝交付" : "拒绝"\)/);
  // 请求人身份：review-decision 仍走 connector controller 代理（matrix_l1 →
  // Matrix 人类 token；403 文案保留）。
  const review = read("api/domains/taskReview.ts");
  assert.match(review, /\/agentteams-proxy\/controller\/api\/v1\/tasks\/\$\{encodeURIComponent\(taskId\)\}\/review-decision/);
  assert.match(card, /当前身份无法审批，请确认已用任务请求人的账号登录。/);
});
