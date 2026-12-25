/**
 * reviewWorkspace.ts — #438 slide / video 审稿工作区可行性评估（纯函数）。
 *
 * Dashboard #438（`89373d42`）的「首稿前审稿工作区」依赖 AT 产出 `preview/` 协议：
 * - `live-preview.ts: isDraft` → `file.kind === "intermediate" && file.name.startsWith("preview/")`；
 * - `tasks-section.tsx` → `locators = files.filter(name === "preview/current.json")`，
 *   `decks = *.pptx`，`videos = <video>`；`liveDraft` 用预览草稿跟随最新稿，
 *   `useLivePosition` 读 `preview/current.json`（`{name, version, location}`）跳页/秒。
 *
 * AT v1.3.1（`SC/AgentTeams` tag `v1.3.1`）无该 producer：全仓 `preview/` 仅
 * 文档里的 `preview/truncated` 标记；无 `preview/current.json` / `storyboard` /
 * 审稿草稿写入路径（`task_review.go` 的 `taskReview` 也仅有 id/submissionId/
 * note/accepted/status/actor 等字段，无 preview/candidate 预览引用）。因此
 * 审稿工作台（跟随最新稿 + 按页/秒定位 + 批注）本轮不硬做，只在既有任务文件/
 * 验收读面提供「审稿预览」入口（普通演示稿/视频预览），待未来 Controller
 * 产出 `preview/` 协议后由 `ready` 门控接入。
 *
 * 纯函数，node 可直测（tests/files-task-preview.vitest.test.ts）。
 */
import { isVideoName } from "../manage/files/mediaKinds";

export interface ReviewFileLike {
  name: string;
  kind?: string;
}

export interface ReviewWorkspacePlan {
  /** 演示稿（.ppt/.pptx）文件名（保持原顺序）。 */
  decks: string[];
  /** 视频文件名（mp4/m4v/webm/mov，与 Dashboard isVideoFile 对齐）。 */
  videos: string[];
  /** `preview/current.json` 定位文件（Dashboard locators）。 */
  locators: string[];
  /** `preview/` 前缀的中间产物草稿（Dashboard isDraft：kind=intermediate）。 */
  drafts: string[];
  /**
   * 是否具备 #438 审稿工作台的数据前提：定位文件 + 至少一份预览草稿。
   * AT v1.3.1 无 producer → 真实任务文件恒 false；producer 落地后自动变 true。
   */
  ready: boolean;
}

/** 评估任务的审稿媒体与 #438 审稿工作台前提。不修改入参。 */
export function reviewWorkspacePlan(
  files: readonly ReviewFileLike[],
): ReviewWorkspacePlan {
  const decks: string[] = [];
  const videos: string[] = [];
  const locators: string[] = [];
  const drafts: string[] = [];
  for (const file of files) {
    const name = typeof file?.name === "string" ? file.name : "";
    if (name === "") continue;
    if (/\.pptx?$/i.test(name)) decks.push(name);
    if (isVideoName(name)) videos.push(name);
    if (name === "preview/current.json") locators.push(name);
    if (name.startsWith("preview/") && file.kind === "intermediate") {
      drafts.push(name);
    }
  }
  return {
    decks,
    videos,
    locators,
    drafts,
    ready: locators.length > 0 && drafts.length > 0,
  };
}
