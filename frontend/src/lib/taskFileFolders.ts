/**
 * taskFileFolders.ts — 任务文件按发布路径的目录前缀归组（纯函数，node 可直测）。
 *
 * #424 对齐的子集评估：Dashboard `use-task-folders.tsx` 是建立在 artifact-library
 * （Matrix account_data `org.agentteams.artifacts.v1.<scope>`：个人目录 / 自建
 * 文件夹 / 移动 / 拖拽 / 上传）之上的完整任务文件夹 UI；工作台没有该子系统
 *（只有 `m.muted_room` account_data，无 artifacts 命名空间/接口），本轮不新造
 * 存储协议。
 *
 * 低风险子集：AT 1.3.1 `PublishTaskFile` 的 `validTaskFileName` 允许 name 带
 * 子目录（`path.Clean(name) === name`、非绝对路径），如未来审稿产物
 * `preview/current.json` / `preview/deck.pptx`。这里只把「任务内已发布路径」
 * 按第一段目录归组展示（不新建/移动/重命名，不改变 Controller 存储语义）。
 */
export interface TaskFileLike {
  name: string;
}

export interface TaskFileFolderGroup<T extends TaskFileLike> {
  /** 目录前缀（含尾斜杠，如 "preview/"）。 */
  folder: string;
  files: T[];
}

export interface TaskFileGroups<T extends TaskFileLike> {
  /** 无子目录前缀的条目（保持原顺序）。 */
  root: T[];
  /** 按首次出现顺序的目录组；组内保持原顺序。 */
  folders: TaskFileFolderGroup<T>[];
}

/** 按 name 第一段目录归组：`a/b/c` → "a/" 组；`a/`（目录项）/`/abs` → 根；
 *  空 name 原样进根（不伪造目录）。不修改入参。 */
export function taskFileGroups<T extends TaskFileLike>(
  files: readonly T[],
): TaskFileGroups<T> {
  const root: T[] = [];
  const byFolder = new Map<string, T[]>();
  for (const file of files) {
    const name = typeof file?.name === "string" ? file.name : "";
    const cut = name.indexOf("/");
    if (cut <= 0 || cut === name.length - 1) {
      root.push(file);
      continue;
    }
    const folder = `${name.slice(0, cut)}/`;
    const bucket = byFolder.get(folder);
    if (bucket) bucket.push(file);
    else byFolder.set(folder, [file]);
  }
  return {
    root,
    folders: [...byFolder.entries()].map(([folder, items]) => ({
      folder,
      files: items,
    })),
  };
}
