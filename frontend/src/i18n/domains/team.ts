// team 域 i18n 字典（自 i18n.ts 按域拆分）：团队（共享文件引用/访问矩阵/邀请区）。

export const teamDict: Record<string, { en: string }> = {
  // ── #87 团队共享文件引用 ──
  "引用工作区文件": { en: "Reference workspace files" },
  "返回上级": { en: "Up one level" },
  "团队共享根目录": { en: "Team shared root" },
  "此目录暂无文件": { en: "No files in this directory" },
  "已选 {n} 个文件": { en: "{n} file(s) selected" },
  "插入引用": { en: "Insert reference" },
  "保存": { en: "Save" },
  "返回": { en: "Back" },
  "发送": { en: "Send" },
  "回复": { en: "Reply" },
  "复制": { en: "Copy" },
  "下载": { en: "Download" },
  "预览": { en: "Preview" },
  "收起": { en: "Collapse" },
  "{n} 步": { en: "{n} steps" },
  "点击展开步骤详情": { en: "Click to expand step details" },
  "一张图片": { en: "Image" },
  "一个文件": { en: "File" },
  // ── TruncatedId + 团队访问矩阵 ──
  "点击右侧按钮复制完整 {label}": { en: "Click the button to copy the full {label}" },
  "复制 {label}": { en: "Copy {label}" },
  "团队访问配置（员工 × 团队）": { en: "Team access (employee × team)" },
  "已改动": { en: "changed" },
  "级别": { en: "Level" },
  // ── 邀请区（Element 同款接受/拒绝入群）──
  "邀请（{n}）": {
    en: "Invites ({n})",
  },
  "邀请人：": {
    en: "Invited by: ",
  },
  "已接受邀请，正在进入房间列表": {
    en: "Invite accepted, entering the room list",
  },
  "已拒绝邀请": {
    en: "Invite declined",
  },
  "接受邀请失败": {
    en: "Accept invite failed",
  },
  "拒绝邀请失败": {
    en: "Decline invite failed",
  },
  "拒绝邀请「{name}」？（系统团队房间可能被 Controller 调和器自动重新邀请）": {
    en: "Decline the invite to “{name}”? (System team rooms may be re-invited automatically by the Controller reconciler)",
  },
  // 知识图谱对齐 QwenPaw 最新版（三级配色 + 详情面板）
  "分类根": { en: "Category root" },
  "根邻接": { en: "Root-adjacent" },
  "引用方向": { en: "Reference direction" },
  "点节点查看 · 滚轮缩放 · 拖拽平移 · 点簇根聚焦 · 双击节点邻域 · Esc 退出": {
    en: "Click a node for details · Wheel to zoom · Drag to pan · Click a cluster hub to focus · Double-click a node for its neighborhood · Esc to exit",
  },
  // 5.0.0-beta.2：对齐 QwenPaw 知识图谱详情面板命名（开源移植，
  // 见 THIRD-PARTY-NOTICES.md）
  "已索引文件": { en: "Indexed file" },
  "未解析链接": { en: "Unresolved link" },
  "打开 Markdown": { en: "Open Markdown" },
  "出链 · {n}": { en: "Outbound · {n}" },
  "入链 · {n}": { en: "Incoming · {n}" },
  "未解析引用（对应文件不存在）": { en: "Unresolved reference (file not found)" },
  // 技能 tab（宿主 Agent，参考 QwenPaw SkillPool）
  "上传技能（zip）": { en: "Upload skill (zip)" },
  "上传失败": { en: "Upload failed" },
  // DirNode 目录树（早期遗留补登记）
  "工作区目录（点文件夹展开）": {
    en: "Workspace directories (click a folder to expand)",
  },
  "空目录": { en: "Empty directory" },
  // 3D 知识图谱（3d-force-graph + three.js，MIT 引用见
  // THIRD-PARTY-NOTICES.md）
  "自动旋转": { en: "Auto-rotate" },
  "适配视图": { en: "Fit view" },
  "回到 2D": { en: "Back to 2D" },
  "3D 布局计算中…": { en: "Computing 3D layout…" },
  "拖拽旋转 · 滚轮缩放 · 右键平移 · 点节点选中（邻接高亮）· 点空白取消": {
    en: "Drag to rotate · Wheel to zoom · Right-drag to pan · Click node to select · Click empty to clear",
  },
  "引擎：{e}": { en: "Engine: {e}" },
  "当前浏览器/设备不支持 WebGL，3D 图谱不可用": {
    en: "WebGL not supported by this browser/device; 3D graph unavailable",
  },
  "已自动保留 2D 图谱视图": { en: "The 2D graph view is kept automatically" },
  "3D 图谱初始化失败，已回退 2D": {
    en: "3D graph initialization failed; fell back to 2D",
  },
  // ── 千锻（Millforge）模板卡：导入/浏览/预览/建队预填（MVP）──
  "千锻模板": { en: "Millforge templates" },
  "导入千锻（Millforge）模板库——浏览 + 建队预填（MVP，不执行编译器）": {
    en: "Import Millforge template packs — browse + prefill team creation (MVP, compiler not executed)",
  },
  "导入千锻（Millforge）开源模板库（GitHub / GitCode / Gitee），浏览并在建队时预填模板来源（MVP：不执行千锻编译器）": {
    en: "Import the open-source Millforge template library (GitHub / GitCode / Gitee), browse it, and prefill the template source when creating a team (MVP: Millforge compiler not executed)",
  },
  "仓库 URL（https）": { en: "Repository URL (https)" },
  "分支 / Tag（ref）": { en: "Branch / tag (ref)" },
  "仓库 URL 必填": { en: "Repository URL is required" },
  "导入成功：{pack}（{n} 个文件）": { en: "Imported {pack} ({n} files)" },
  "模板列表加载失败": { en: "Failed to load template packs" },
  "尚未导入模板包——在上方填入千锻仓库地址（默认 GitHub，可换 GitCode / Gitee 镜像）并点导入": {
    en: "No template packs yet — enter a Millforge repository URL above (GitHub by default; GitCode / Gitee mirrors work) and click Import",
  },
  "skeletons（骨架）": { en: "skeletons" },
  "industry（行业）": { en: "industry" },
  "domain（领域）": { en: "domain" },
  "fragments（片段）": { en: "fragments" },
  "适用": { en: "Applies to" },
  "预算": { en: "Budget" },
  "用此模板建队": { en: "Create team with this template" },
  "删除模板包「{name}」？": { en: "Delete template pack “{name}”?" },
  "已导入的 templates 文件将从本地移除（源仓库不受影响）。": {
    en: "The imported templates files will be removed locally (the source repository is unaffected).",
  },
  "导入时间": { en: "Imported at" },
  "INDEX 解析失败": { en: "INDEX parse failed" },
  "（无条目）": { en: "(no entries)" },
  "模板预览": { en: "Template preview" },
  "读取模板文件失败": { en: "Failed to read template file" },
  "选择左侧模板条目查看预览（只读）": {
    en: "Select a template entry on the left to preview (read-only)",
  },

  "需要 L1 管理员（已配置 Controller token）才能打开建队表单": {
    en: "An L1 admin (Controller token configured) is required to open the team-creation form",
  },
  "模板来源（千锻模板 pack/id，仅记录，不执行编译器）": {
    en: "Template source (Millforge pack/id — recorded only, compiler not executed)",
  },
  // ── DM 房间命名 + 房间 ID 可见 ──
  "私聊 · {name}": { en: "DM · {name}" },
  "私聊 · {team} · {name}": { en: "DM · {team} · {name}" },
  "复制房间 ID": { en: "Copy room ID" },
  // ── 房间详情（Element 同款 Drawer：房间 ID/主题/成员角色/设置）──
  "房间详情": { en: "Room details" },
  "未命名房间": { en: "Unnamed room" },
  "房间 ID": { en: "Room ID" },
  "主题": { en: "Topic" },
  "暂无成员": { en: "No members" },
  "创建者": { en: "Creator" },
  "加入规则": { en: "Join rule" },
  "加密": { en: "Encryption" },
  "已加密": { en: "Encrypted" },
  "未加密": { en: "Not encrypted" },
  "Owner": { en: "Owner" },
  "Moderator": { en: "Moderator" },
  "Member": { en: "Member" },
  "设置": { en: "Settings" },
  "房间操作": { en: "Room actions" },
  "房间信息加载失败": { en: "Failed to load room details" },
  // ── #429 受保护团队共享文件动作（管理员）──
  "团队共享文件": { en: "Team shared files" },
  "团队共享文件加载失败": { en: "Failed to load team shared files" },
  "团队共享文件服务暂不可用": { en: "Team shared-file service is unavailable" },
  "团队共享文件读取通道不可用": { en: "Team shared-file read channel unavailable" },
  "团队共享文件读取通道不可用（无法校验或读回）": {
    en: "Team shared-file read channel unavailable (cannot verify or read back)",
  },
  "团队共享文件操作成功": { en: "Shared-file action completed" },
  "团队管理员可管理共享文件": {
    en: "Team administrators can manage shared files",
  },
  "当前账号只读：仅团队管理员可修改共享文件": {
    en: "Read-only for this account: only team administrators can change shared files",
  },
  "写操作已停用": { en: "Write actions are disabled" },
  "需要团队管理员权限": { en: "Team administrator permission required" },
  "无法确认管理员权限，已停用共享文件操作": {
    en: "Cannot confirm administrator permission; shared-file actions are disabled",
  },
  "团队名无效": { en: "Invalid team name" },
  "路径无效或目录受保护": { en: "Invalid path or protected directory" },
  "受保护目录，不可修改": { en: "Protected directory: read-only" },
  "存在同名文件或文件夹，请选择其他位置": {
    en: "A file or folder with that name already exists; choose another location",
  },
  "复制「{name}」": { en: "Copy “{name}”" },
  "移动「{name}」": { en: "Move “{name}”" },
  "删除共享文件「{name}」？": { en: "Delete shared file “{name}”?" },
  "删除后不可恢复，请确认。": { en: "This cannot be undone. Continue?" },
  "目录将递归删除，操作不可撤销。": {
    en: "The folder will be deleted recursively. This cannot be undone.",
  },
  "目录为空或内容已变化，请刷新后重试": {
    en: "Folder is empty or its contents changed; refresh and try again",
  },
  "目录结构异常，请刷新后重试": {
    en: "Unexpected folder structure; refresh and try again",
  },
  "目标目录（留空 = 团队共享根目录）": {
    en: "Destination folder (leave blank for the team shared root)",
  },
  "请输入目标目录": { en: "Enter the destination folder" },
  "请选择其他目录": { en: "Choose another folder" },
  "请选择要上传的文件": { en: "Choose a file to upload" },
  "读取源文件失败，操作已取消": {
    en: "Failed to read the source file; the action was cancelled",
  },
  "文件或目录不存在，请刷新后重试": {
    en: "File or folder not found; refresh and try again",
  },
  "文件正忙，请稍后重试": { en: "File is busy; try again shortly" },
  "文件过大或超出限制": { en: "File too large or over the limit" },
  "缺少创建条件，请刷新后重试": {
    en: "Missing create-only condition; refresh and try again",
  },
  "重名或原件已变化，请刷新后重试": {
    en: "Name conflict or the source changed; refresh and try again",
  },
  "上传校验失败，请刷新确认": {
    en: "Upload verification failed; refresh to confirm",
  },
  "新建文件夹校验失败，请刷新确认": {
    en: "Folder creation verification failed; refresh to confirm",
  },
  "副本校验失败，原件已保留": {
    en: "Copy verification failed; the original was kept",
  },
  // ── Team Admin（Team.spec.admin，团队管理员）设置/展示（AT 1.3.1）──
  // Leader 只接受团队管理员的人类私聊；与人员管理「访问与权限」
  // （permissionLevel / accessibleTeams）是两套概念，文案里明示区别。
  "团队管理员（Team Admin）": { en: "Team admin (Team Admin)" },
  "未设置（Leader 仅接受团队管理员私聊）": {
    en: "Not set (Leader only accepts Team Admin DMs)",
  },
  "当前团队管理员：{name}（{mxid}）": {
    en: "Current team admin: {name} ({mxid})",
  },
  "当前团队管理员：{name}": { en: "Current team admin: {name}" },
  "未设置 Team Admin": { en: "Team Admin not set" },
  "未设置 Team Admin——Leader 仅接受团队管理员私聊": {
    en: "Team Admin not set — Leader only accepts DMs from the Team Admin",
  },
  "Team Admin 是 Leader 私聊的人类负责人（仅团队管理员可对话），不同于「人员管理 → 访问与权限」里的权限级别 / 可访问团队。未设置时 Leader 可能不响应私聊。": {
    en: "The Team Admin is the human owner of Leader DMs (only the Team Admin can chat). It is separate from the permission level / accessible teams under People → Access & permissions. Without a Team Admin, the Leader may not respond to DMs.",
  },
  "当前账号只读：仅管理员（L1）可设置团队管理员": {
    en: "Read-only: only an administrator (L1) can set the team admin",
  },
  "团队管理员必须是人员管理（Humans）中已存在的人类：{name}": {
    en: "The team admin must be an existing human under People (Humans): {name}",
  },
  // ── i18n 审计（2026-11-19）：团队概览补 en ──
  "（我）": { en: "(me)" },
  // ── 邀请归属过滤（用户硬规则：未归属邀请不展示）──
  "已隐藏 {n} 条未归属房间的邀请": {
    en: "{n} invite(s) from unattributed rooms hidden",
  },
  "已隐藏 {n} 条未归属房间的邀请（来源未知，不在工作台展示）": {
    en: "{n} invite(s) from unattributed rooms hidden (source unknown; not shown in the workbench)",
  },
  // ── 房间卡搜索（9.573）──
  "搜索房间": { en: "Search rooms" },
  "没有匹配「{q}」的房间": { en: 'No rooms match "{q}"' },
  // ── 审批详情（9.574）──
  "法定人数": { en: "Quorum" },
  "决定": { en: "Decision" },
  "决定人": { en: "Decided by" },
  "决定来源": { en: "Decision via" },
  "到期": { en: "Expires" },
  "决定时间": { en: "Decided at" },
  "最近活动": { en: "Most recent" },
  "名称": { en: "Name" },
  "收藏": { en: "Favorite" },
  "未读优先": { en: "Unread first" },
  "只看未读": { en: "Unread only" },
};
