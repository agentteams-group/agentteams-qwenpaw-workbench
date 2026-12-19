// workflow 域 i18n 字典（自 i18n.ts 按域拆分）：工作流与产物（看板/卡片/项目文件面板/干预/审批卡）。

export const workflowDict: Record<string, { en: string }> = {
  // ── 阶段 1「项目→房间」导航：项目页左栏 / 项目概览 ──
  "搜索项目": { en: "Search projects" },
  "来源房": { en: "Source room" },
  "任务房": { en: "Task room" },
  "项目群（{n}）": { en: "Project rooms ({n})" },
  "来源房（{n}）": { en: "Source rooms ({n})" },
  "任务房（{n}）": { en: "Task rooms ({n})" },
  "尚未登记房间": { en: "No rooms registered yet" },
  "未加入——暂无法打开聊天": { en: "Not joined — chat cannot be opened yet" },
  "取消选中项目": { en: "Deselect project" },
  "项目房间（{n}）": { en: "Project rooms ({n})" },
  "房间为快照派生（rooms 端点未部署）": {
    en: "Rooms derived from snapshot (rooms endpoint not deployed)",
  },
  "该项目尚未登记房间——项目群/任务房创建后会出现在这里": {
    en: "No rooms registered for this project yet — they appear here once project/task rooms are created",
  },
  "计划类型": { en: "Plan type" },
  "协调者": { en: "Coordinator" },
  "暂无项目——项目经 projectflow 登记后显示": {
    en: "No projects yet — they appear once registered via projectflow",
  },
  // ── 第二批：产物页 / 运维 / 管理 / 工作流 / 树 ──
  "项目产物": { en: "Project Artifacts" },
  "信号事件（SIG-*）": { en: "Signal events (SIG-*)" },
  "Controller 未部署信号事件读取端点（#1405 只写不读；需补只读端点后此处自动出现）": {
    en: "This Controller does not expose the signal-events read endpoint (#1405 writes only; the panel appears once the read endpoint ships).",
  },
  "暂无信号事件——读取端点已接通，SIG-* 事件写入后自动出现": {
    en: "No signal events yet — the read endpoint is live; SIG-* events appear here once written.",
  },
  "名称 A→Z": { en: "Name A–Z" },
  "全部团队": { en: "All teams" },
  "图": { en: "Graph" },
  "团队范围": { en: "Team scope" },
  "真实 DAG": { en: "Real DAG" },
  "项目 {n} 个": { en: "{n} project(s)" },
  "暂无可见产物项目": { en: "No visible artifact projects" },
  "暂无已登记项目——经 projectflow 登记的项目会显示在这里": {
    en: "No registered projects — projects registered via projectflow appear here",
  },
  "暂无项目产物——已登记项目的任务交付物会显示在这里（未登记项目只走下方房间附件扫描）": {
    en: "No project artifacts yet — deliverables of registered project tasks appear here (unregistered projects only via the room-attachment scan below)",
  },
  "该分类下还没有文件": { en: "No files in this category" },
  "已有 {n} 个项目，但任务图（nodes）全空——多为 planning 状态：项目刚建、任务在群聊 @mention 协调，未登记进 Controller 的任务 DAG": {
    en: "{n} project(s) listed but the task graph (nodes) is empty — usually planning state: tasks are coordinated via @mentions in the room, not yet registered in the Controller DAG",
  },
  "展开子任务": { en: "Expand subtasks" },
  "收起子任务": { en: "Collapse subtasks" },
  "打开任务房": { en: "Open task room" },
  "事件": { en: "Events" },
  "卡片": { en: "Cards" },
  "任务巡检": { en: "Task inspection" },
  "任务启动失败": { en: "Task failed to start" },
  "重新派发原任务": { en: "Re-dispatch original task" },
  "正在派发…": { en: "Dispatching…" },
  "已重新派发原任务": { en: "Re-dispatch requested" },
  "重新派发失败": { en: "Re-dispatch failed" },
  "无任务级明细——正源任务图有该任务，但 TaskMeta 未落盘（或 Matrix 降级轨无 tasks_detail）": {
    en: "No task-level detail — the project task graph has this task, but its TaskMeta is not on disk (or Matrix fallback track carries no tasks_detail)",
  },
  "摘要": { en: "Summary" },
  "验收结果": { en: "Result status" },
  "取消原因": { en: "Cancel reason" },
  "任务规格": { en: "Task spec" },
  "依赖任务": { en: "Depends on" },
  "状态转换（{n}，新→旧）": { en: "State transitions ({n}, newest first)" },
  "tracing 过滤提示": { en: "Tracing filter hint" },
  "值用于匹配 worker entry span 属性（tracing 后端为部署特定，不构造 URL）": {
    en: "Values match worker entry span attributes (tracing backend is deployment-specific; no URL is constructed)",
  },
  "下载失败": { en: "Download failed" },
  "项目/群列表": { en: "Project/group list" },
  "隐藏项目/群列表": { en: "Hide project/group list" },
  "显示项目/群列表": { en: "Show project/group list" },
  "拖动调整项目/群列表宽度": { en: "Drag to resize project/group list" },
  "选择左侧房间开始聊天": { en: "Pick a room on the left to start chatting" },
  "项目/群列表已隐藏——点左上角 ☰ 显示": {
    en: "Project/group list hidden — click ☰ at top-left to show",
  },
  "路由": { en: "Route" },
  "模型网关配置": { en: "Model gateway configuration" },
  "平台模型目录": { en: "Platform model catalog" },
  "模板数": { en: "Templates" },
  "模型模板（{n}）": { en: "Model templates ({n})" },
  "模型条目（{n}）": { en: "Model entries ({n})" },
  "搜索模型 / 模板 ID / 提供方": { en: "Search model / template ID / provider" },
  "最大输出": { en: "Max output" },
  "输入": { en: "Input" },
  "推理": { en: "Reasoning" },
  "计费": { en: "Billing" },
  "没有匹配的模型模板": { en: "No matching model templates" },
  "模型目录端点未部署": { en: "Model catalog endpoint is not deployed" },
  "当前身份无权读取模型目录": { en: "Current identity cannot read the model catalog" },
  "模型目录加载失败": { en: "Failed to load the model catalog" },
  "Higress Console（透传）": { en: "Higress Console (passthrough)" },
  "Controller 只读目录（#1242）": { en: "Controller read-only catalog (#1242)" },
  "数据不可用": { en: "Data unavailable" },
  "路由目录为空——检查 Higress 是否已配置 AI 路由": {
    en: "Route catalog is empty — check whether Higress has AI routes configured",
  },
  "模型网关数据不可用——Console 会话未配置且 Controller 版本过旧（需含 #1242 路由目录端点）": {
    en: "Model gateway data unavailable — no Console session and the Controller predates the #1242 route catalog endpoint",
  },
  "AI 路由（{n}）": { en: "AI routes ({n})" },
  "上游提供商": { en: "Upstream provider" },
  "上游提供商（权重）": { en: "Upstream provider (weight)" },
  "授权 Consumer": { en: "Allowed consumers" },
  "请求模型（alias）": { en: "Request model (alias)" },
  // P7b：alias 全集聚合块 + 目录源标注
  "可请求模型（alias 全集，{n}）": { en: "Requestable models (alias union, {n})" },
  "—（目录源无 alias 数据）": { en: "— (catalog source has no alias data)" },
  "LLM Provider（{n}）": { en: "LLM providers ({n})" },
  "Provider": { en: "Provider" },
  "暂无 AI 路由": { en: "No AI routes" },
  "暂无 Provider": { en: "No providers" },
  "暂无模型网关数据": { en: "No model gateway data" },
  "拓扑": { en: "Topology" },
  "请选择左侧项目": { en: "Select a project on the left" },
  "暂无拓扑数据——本项目可能还在 planning（Coordinator 起草计划中），计划生成后请重试": {
    en: "No topology data yet — this project may still be planning; retry after the plan is generated",
  },
  "外部依赖（非本项目）：{list}": { en: "External dep(s) (outside this project): {list}" },
  "项目任务依赖图": { en: "Project task dependency graph" },
  "依赖已满足（就绪，待开始）": { en: "Ready (dependencies satisfied)" },
  // P2：拓扑详情三区（dashboard WorkflowDetail 同语义）
  "任务分布": { en: "Task distribution" },
  "任务详情（{n}）": { en: "Task details ({n})" },
  "节点（{n}）": { en: "Nodes ({n})" },
  "产物 {a} · 状态转换 {b}": { en: "Deliverables {a} · transitions {b}" },
  "验收": { en: "Acceptance" },
  "Worker": { en: "Worker" },
  "角色": { en: "Role" },
  "模型": { en: "Model" },
  "用户": { en: "User" },
  "显示名": { en: "Display name" },
  "权限": { en: "Permission" },
  "可访问团队": { en: "Accessible teams" },
  "Manager": { en: "Manager" },
  "版本": { en: "Version" },
  "唤醒": { en: "Wake" },
  "休眠": { en: "Sleep" },
  "操作失败": { en: "Action failed" },
  "日志拉取失败": { en: "Failed to fetch logs" },
  "集群状态获取失败": { en: "Failed to fetch cluster status" },
  "暂无状态数据": { en: "No status data" },
  "加载日志中…": { en: "Loading logs…" },
  "（无日志行）": { en: "(no log lines)" },
  "Controller /api/v1/status（L1 视图，dashboard cluster-status 同源）": {
    en: "Controller /api/v1/status (L1 view, same source as dashboard cluster-status)",
  },
  "经 Controller Docker API 代理拉容器日志（dashboard debug-log 同源；需要管理员 token）": {
    en: "Container logs via Controller Docker API proxy (same as dashboard debug-log; admin token required)",
  },
  "刷新日志": { en: "Refresh logs" },
  "成员": { en: "Members" },
  // P8b：房间卡成员列表折叠
  "隐藏成员": { en: "Hide members" },
  "显示成员": { en: "Show members" },
  "@ 提及": { en: "@ Mention" },
  "复制 MXID": { en: "Copy MXID" },
  "隐藏工具": { en: "Hide tools" },
  "显示工具": { en: "Show tools" },
  "隐藏/显示 Agent 工具调用消息（read_file 等）": {
    en: "Show/hide Agent tool-call messages (read_file etc.)",
  },
  "查看成员": { en: "View members" },
  "已滚出历史": { en: "scrolled out of history" },
  "点击定位原消息": { en: "Click to jump to original message" },
  "原消息不在当前加载范围内": { en: "Original message not in loaded range" },
  "发起任务": { en: "New Task" },
  "表情": { en: "Emoji" },
  "文件发送失败": { en: "Failed to send file" },
  "个文件": { en: " file(s)" },
  "附件": { en: "Attachment" },
  "点击预览": { en: "Click to preview" },
  "消息": { en: "Message" },
  // ── 第七批：审批卡 / 产物验收 ──
  "批准": { en: "Approve" },
  "拒绝原因（可选）": { en: "Reason to deny (optional)" },
  "审批请求": { en: "Approval request" },
  "接受": { en: "Accept" },
  "已接受": { en: "Accepted" },
  "修改意见": { en: "Revise" },
  "修改意见…": { en: "Revision notes…" },
  // ── 看板视图──
  "待办": { en: "To Do" },
  "已派发": { en: "Assigned" },
  "失败": { en: "Failed" },
  "未知": { en: "Unknown" },
  // 任务状态标签补全（ProjectSidebar 任务行状态 Tag 显示面；TASK_STATUS_LABEL 消费；
  // 其余 8 态键 = 既有条目跨域复用）。
  "阻塞": { en: "Blocked" },
  "依赖 {n} 项": { en: "Depends on {n}" },
  "暂无看板数据——Agent 以 DAG 模式（workflow_run nodes）执行任务后这里会显示任务看板": {
    en: "No board data yet — shown once agents run tasks in DAG mode (workflow_run nodes)",
  },
  // ── workflow 卡片──
  "参与 Worker": { en: "Workers" },
  "执行步骤": { en: "Steps" },
  "等待中": { en: "Waiting" },
  "已暂停": { en: "Paused" },
  "当前推进": { en: "Current" },
  "步骤 {n}": { en: "Step {n}" },
  "点击查看工作流": { en: "Click to open workflow" },
  "controller 正源，15s 轮询": { en: "controller source, 15s poll" },
  // ── 项目文件面板（）──
  "项目文件": { en: "Project files" },
  "结果": { en: "Result" },
  "结果产物": { en: "Result artifact" },
  "任务书": { en: "Spec" },
  "交付物": { en: "Deliverable" },
  "项目文件（任务结果/任务书/交付物，产物端点）": {
    en: "Project files (task result/spec/deliverables via artifact endpoint)",
  },
  "项目暂无已声明的文件（任务完成并产出结果后会显示）": {
    en: "No files declared yet — shown after tasks produce results",
  },
  // ── 干预三件套（任务取消 / 项目完成 / 重规划）──
  "完成项目": {
    en: "Complete Project",
  },
  "确认完成": {
    en: "Confirm",
  },
  "确认将项目标记为已完成？所有任务须已终止（完成/失败/阻塞/取消），否则上游会拒绝。完成后会通知项目群。": {
    en: "Mark this project as completed? All tasks must be in a terminal state (completed/failed/blocked/cancelled), otherwise the Controller will reject it. The project room will be notified.",
  },
  "项目已标记完成": {
    en: "Project marked as completed",
  },
  "完成失败": {
    en: "Complete failed",
  },
  "重规划": {
    en: "Replan",
  },
  "重规划项目（编辑任务 DAG）": {
    en: "Replan Project (edit task DAG)",
  },
  "提交重规划": {
    en: "Submit Replan",
  },
  "已按当前任务预填（不含 status）：保留的 taskId 省略字段将继承旧值，新增任务只需 taskId（可选 title/assignedTo/dependsOn）。重规划后项目通知群内。": {
    en: "Pre-filled from current tasks (no status): kept taskIds inherit their old values for omitted fields; new tasks only need taskId (optional title/assignedTo/dependsOn). The project room will be notified after replanning.",
  },
  "项目已重规划": {
    en: "Project replanned",
  },
  "重规划失败": {
    en: "Replan failed",
  },
  "任务 JSON 解析失败，请检查格式": {
    en: "Task JSON parse failed, please check the format",
  },
  "任务必须是 JSON 数组（[{taskId, ...}]）": {
    en: "Tasks must be a JSON array ([{taskId, ...}])",
  },
  "第 {n} 项缺少 taskId": {
    en: "Item {n} is missing taskId",
  },
  "取消任务": {
    en: "Cancel Task",
  },
  "确认取消": {
    en: "Confirm Cancel",
  },
  "取消将写入项目任务图并通知项目群；依赖此任务的任务将保持阻塞。": {
    en: "The cancel will be written into the project task graph and the project room will be notified. Tasks depending on this one stay blocked.",
  },
  "取消原因（必填，将通知团队）": {
    en: "Cancel reason (required, team will be notified)",
  },
  "任务已取消": {
    en: "Task cancelled",
  },
  "取消任务失败": {
    en: "Cancel task failed",
  },
  "取消此任务（须填原因，不可恢复）": {
    en: "Cancel this task (reason required, not reversible)",
  },
  // ── 工作流排序 / Element 对齐四件 ──
  "按状态": {
    en: "By status",
  },
  "编辑": {
    en: "Edit",
  },
  "撤回": {
    en: "Redact",
  },
  "退出": {
    en: "Leave",
  },
  "退出房间": {
    en: "Leave room",
  },
  "已编辑": {
    en: "edited",
  },
  "已撤回": {
    en: "Redacted",
  },
  "撤回失败": {
    en: "Redact failed",
  },
  "撤回这条消息？其他成员将看到「已撤回」": {
    en: "Redact this message? Other members will see it as redacted",
  },
  "正在编辑这条消息": {
    en: "Editing this message",
  },
  "取消编辑": {
    en: "Cancel edit",
  },
  "编辑消息…（Enter 保存，Shift+Enter 换行，Esc 取消编辑）": {
    en: "Edit message… (Enter to save, Shift+Enter for newline, Esc to cancel)",
  },
  "这条消息已被撤回": {
    en: "This message was redacted",
  },
  "退出房间「{name}」？": {
    en: "Leave room “{name}”?",
  },
  "退出并删除": { en: "Leave & delete" },
  "退出并删除「{name}」？": { en: "Leave and delete \"{name}\"?" },
  "退出并忘记该房间：本地不再保留其历史，列表不再显示。此操作不可撤销。系统团队房间可能被 Controller 调和器自动重新邀请。": { en: "Leave and forget this room: local history is dropped and it no longer appears in the list. This cannot be undone. System team rooms may be re-invited automatically by the Controller reconciler." },
  "已退出并删除房间": { en: "Left and deleted the room" },
  "已退出房间": { en: "Left the room" },
  "退出后不再接收该房间消息。系统团队房间可能被 Controller 调和器自动重新邀请；非系统房间需再次被邀请才能进入。": {
    en: "You will no longer receive messages from this room. System team rooms may be re-invited automatically by the Controller reconciler; other rooms require a new invite to rejoin.",
  },
  "已退出「{name}」": {
    en: "Left “{name}”",
  },
  "退出房间失败": {
    en: "Leave room failed",
  },
  "静音此房间": {
    en: "Mute this room",
  },
  "取消静音": {
    en: "Unmute",
  },
  "已静音该房间（@/任务通知不再推送）": {
    en: "Room muted (no more @/task notifications)",
  },
  "已取消静音": {
    en: "Room unmuted",
  },
  "静音设置失败": {
    en: "Mute setting failed",
  },
  "任务文件": { en: "Task files" },
  "任务文件不可用（旧 Controller 或服务不可达）": { en: "Task files unavailable (old Controller or service unreachable)" },
  "暂无任务文件": { en: "No task files" },
  "敏感": { en: "Sensitive" },
  "任务 Trace": { en: "Task trace" },
  "Trace 不可用（旧 Controller / 未配置 Langfuse / 非主任务）": { en: "Trace unavailable (old Controller / Langfuse not configured / not a main task)" },
  "traces {n} · evidence {e} · links {l} · gaps {g}": { en: "traces {n} · evidence {e} · links {l} · gaps {g}" },

  // ── 1.3.1 任务资源簇：人工验收卡 / 持续模式 / retry-execution / retry-handoff ──
  "任务验收": { en: "Task acceptance" },
  "人工验收": { en: "Human approval" },
  "待人工验收": { en: "Awaiting human approval" },
  "人工验收已通过": { en: "Human approval passed" },
  "人工验收已拒绝": { en: "Human approval declined" },
  "提交摘要": { en: "Submission summary" },
  "未接受": { en: "Not accepted" },
  "该提交已有不同的验收决定，请刷新任务后查看。": {
    en: "This submission already has a different decision; refresh the task.",
  },
  "审批卡缺少任务或提交信息": {
    en: "The approval card is missing task or submission information",
  },
  "审批卡信息不完整或已失效。": {
    en: "The approval card is incomplete or no longer valid.",
  },
  "当前身份无法审批，请确认已用任务请求人的账号登录。": {
    en: "This identity cannot approve; sign in as the task requester.",
  },
  "任务不存在，或当前 Controller 不支持任务验收决策。": {
    en: "The task does not exist, or this Controller does not support task acceptance decisions.",
  },
  "提交状态或审批卡已变化，请刷新任务后查看。": {
    en: "The submission or approval card has changed; refresh the task.",
  },
  "提交审批失败，请稍后重试。": {
    en: "Submitting the decision failed; try again later.",
  },
  "未收到有效回执，请刷新任务后重试。": {
    en: "No valid receipt received; refresh the task and retry.",
  },
  "已提交验收决定，等待确认": {
    en: "Decision submitted; awaiting confirmation",
  },
  "持续模式": { en: "Follow-up mode" },
  "未开启": { en: "Off" },
  "已开启": { en: "Enabled" },
  "等待巡检": { en: "Waiting for check" },
  "跟进中": { en: "Following up" },
  "核对目标": { en: "Checking goal" },
  "最近回报": { en: "Last report" },
  "步骤 {done}/{total}": { en: "Steps {done}/{total}" },
  "目标与验收条件": { en: "Goal and acceptance criteria" },
  "目标与验收条件（留空沿用任务目标）": {
    en: "Goal and acceptance criteria (leave empty to reuse the task goal)",
  },
  "开启持续模式": { en: "Enable follow-up mode" },
  "Leader 根据目标持续跟进，达标后停止巡检。开启不会增加操作权限。": {
    en: "The Leader keeps following up on the goal and stops watching once it is met. Enabling does not grant extra permissions.",
  },
  "Leader 最近一次读取目标失败，将自动重试。": {
    en: "The Leader failed to read the goal on its last check; it will retry automatically.",
  },
  "任务已暂停，恢复后才能开启持续模式。": {
    en: "The task is paused; resume it before enabling follow-up mode.",
  },
  "当前身份无法设置持续模式。": {
    en: "This identity cannot configure follow-up mode.",
  },
  "持续模式配置无效（目标过长或模式不受支持）。": {
    en: "Invalid follow-up configuration (goal too long or unsupported mode).",
  },
  "当前 Controller 不支持持续模式。": {
    en: "This Controller does not support follow-up mode.",
  },
  "任务状态已变化，请刷新后重试。": {
    en: "The task state has changed; refresh and retry.",
  },
  "持续模式设置失败，请稍后重试。": {
    en: "Setting follow-up mode failed; try again later.",
  },
  "持续模式设置失败：{d}": {
    en: "Setting follow-up mode failed: {d}",
  },
  "执行与恢复": { en: "Execution & recovery" },
  "执行代次 {n}": { en: "Execution generation {n}" },
  "执行状态": { en: "Execution state" },
  "待核对": { en: "Needs verification" },
  "已释放": { en: "Released" },
  "认领时间": { en: "Claimed" },
  "检查点时间": { en: "Checkpoint" },
  "工具操作待核实": { en: "Unverified tool operation" },
  "结果已保存": { en: "Result saved" },
  "交付": { en: "Delivery" },
  "待交付": { en: "Pending delivery" },
  "已交付": { en: "Delivered" },
  "已重试代次": { en: "Previous retries" },
  "观察到的进展": { en: "Observed progress" },
  "重新执行": { en: "Retry execution" },
  "重新执行「{title}」？": { en: "Retry “{title}”?" },
  "重新执行原因": { en: "Retry reason" },
  "重新执行原因（必填）": { en: "Retry reason (required)" },
  "确认重新执行": { en: "Confirm retry" },
  "原节点将留在历史记录中，由同一负责人重新执行。已完成的结果会保留，下游任务将等待新结果。已启动的工具可能仍在运行，请确认重复执行不会造成额外影响。": {
    en: "The original node stays in history and is re-run by the same owner. Completed results are kept and downstream tasks wait for the new result. Started tools may still be running; confirm that a rerun won't cause extra side effects.",
  },
  "已创建新的执行节点": { en: "A new execution node was created" },
  "已提交重新执行请求，正在同步任务": {
    en: "Retry request submitted; syncing the task",
  },
  "请先核实工具操作或已保存的结果，再重新执行。": {
    en: "Verify the tool operation or saved result before retrying.",
  },
  "执行待核对，暂不可重新执行。": {
    en: "Execution needs verification; it cannot be retried yet.",
  },
  "缺少任务所属团队或主任务信息，无法重新执行。": {
    en: "Missing the task's team or main task; cannot retry.",
  },
  "缺少团队、执行节点或重试原因。": {
    en: "Team, execution node or retry reason is missing.",
  },
  "当前身份无法重新执行该节点（需要管理员或团队管理员）。": {
    en: "This identity cannot retry this node (admin or team admin required).",
  },
  "当前 Controller 不支持重新执行执行节点。": {
    en: "This Controller does not support retrying execution nodes.",
  },
  "执行状态已变化，请刷新后重试。": {
    en: "The execution state has changed; refresh and retry.",
  },
  "无法重新执行：{d}": { en: "Cannot retry: {d}" },
  "重新执行失败，请稍后重试。": {
    en: "Retry failed; try again later.",
  },
  "任务启动失败": { en: "Task launch failed" },
  "重试派发": { en: "Retry handoff" },
  "正在派发…": { en: "Dispatching…" },
  "已重新派发原任务": { en: "Original task re-dispatched" },
  "失败派发标识不合法，无法重试。": {
    en: "The failed delivery id is invalid; cannot retry.",
  },
  "当前身份无法重试派发（需要管理员权限）。": {
    en: "This identity cannot retry the handoff (admin required).",
  },
  "当前 Controller 不支持重试派发。": {
    en: "This Controller does not support handoff retry.",
  },
  "该任务已不存在可重试的首轮派发。": {
    en: "This task no longer has a retryable first handoff.",
  },
  "无法重试派发：{d}": { en: "Cannot retry handoff: {d}" },
  "重新派发失败，请稍后重试。": {
    en: "Handoff retry failed; try again later.",
  },
  "读取任务状态失败": { en: "Failed to read task state" },

  // ── 任务房归档（AgentTeams 1.3.1 /task-rooms/*，Dashboard #427 / AT P1-8）──
  "已归档任务房": { en: "Archived task rooms" },
  "任务房归档": { en: "Task room archive" },
  "归档": { en: "Archive" },
  "取消归档": { en: "Unarchive" },
  "删除任务房": { en: "Delete task room" },
  "归档任务房「{name}」？": { en: "Archive task room “{name}”?" },
  "确认归档": { en: "Archive" },
  "永久删除任务房「{name}」？": {
    en: "Permanently delete task room “{name}”?",
  },
  "永久删除": { en: "Delete permanently" },
  "删除后任务房及其任务文件将永久移除，不可恢复；来源会话不受影响。": {
    en: "The task room and its task files will be permanently removed and cannot be restored; the source conversation is unaffected.",
  },
  "归档后所有成员将停止同步该任务房；历史消息和产物保留，可随时在「已归档任务房」恢复。": {
    en: "After archiving, all members stop syncing this task room. History and artifacts are kept and can be restored anytime from “Archived task rooms”.",
  },
  "归档仅停止所有成员同步该任务房，历史消息和产物保留，可随时恢复；删除会永久移除任务房及其任务文件，不可恢复。": {
    en: "Archiving only stops members from syncing this task room; history and artifacts are kept and it can be restored anytime. Deleting permanently removes the task room and its task files and cannot be undone.",
  },
  "已完成任务的任务房在长期闲置后会被 Controller 自动归档（默认 15 天，可由管理员调整或关闭），归档后可在本列表恢复。": {
    en: "Controller automatically archives completed task rooms after they stay idle (15 days by default; admins can adjust or disable it). Archived rooms can be restored from this list.",
  },
  "归档 ≠ 删除：归档可恢复，删除不可恢复。": {
    en: "Archive ≠ delete: archiving is reversible; deleting is permanent.",
  },
  "未归档": { en: "Not archived" },
  "已恢复任务房「{name}」": { en: "Restored task room “{name}”" },
  "已永久删除任务房「{name}」": {
    en: "Permanently deleted task room “{name}”",
  },
  "已提交归档，房间将不再同步": {
    en: "Archive submitted; the room will stop syncing",
  },
  "已取消归档，房间将重新出现": {
    en: "Unarchive submitted; the room will reappear",
  },
  "已提交删除，任务房及其文件将永久移除": {
    en: "Delete submitted; the task room and its files will be permanently removed",
  },
  "操作已提交，但未能确认状态，请刷新后查看。": {
    en: "The action was submitted but its state could not be confirmed; refresh to check.",
  },
  "当前身份无权归档或删除该任务房。": {
    en: "This identity cannot archive or delete this task room.",
  },
  "正在加载归档任务房…": { en: "Loading archived task rooms…" },
  "没有归档任务房": { en: "No archived task rooms" },
  "当前服务尚未支持任务房间归档，请升级 Controller 和 Matrix 服务。": {
    en: "Task room archiving is not supported by the current service; upgrade the Controller and Matrix service.",
  },
  "任务房不存在或已被删除。": {
    en: "The task room does not exist or has been deleted.",
  },
  "当前身份无权执行该任务房操作（需要管理员或所属团队管理员）。": {
    en: "This identity cannot perform this task room action (admin or owning-team admin required).",
  },
  "任务房仍有进行中的任务，或任务文件尚未清理完成，请稍后重试。": {
    en: "The task room still has running tasks, or its task files have not finished cleaning up; try again later.",
  },
  "Controller 认证失败，请重新登录后再试。": {
    en: "Controller authentication failed; sign in again and retry.",
  },
  "任务房或请求参数不合法。": {
    en: "The task room or request parameters are invalid.",
  },
  "Controller 不可达或内部错误，请稍后重试。": {
    en: "The Controller is unreachable or returned an internal error; try again later.",
  },
  "未收到有效回执，请刷新后重试。": {
    en: "No valid receipt was received; refresh and retry.",
  },
  "Controller 凭据不可用，请检查配置。": {
    en: "Controller credentials are unavailable; check the configuration.",
  },
  "操作失败，请稍后重试。": { en: "The operation failed; try again later." },

  // ── Worker 运行诊断（AgentTeams 1.3.1 /monitoring/worker/{name}，#418/P2-1）──
  "Worker 运行诊断": { en: "Worker runtime diagnostics" },
  "正在读取运行状态…": { en: "Reading runtime state…" },
  "诊断暂不可用，请刷新重试。": {
    en: "Diagnostics are unavailable; refresh and retry.",
  },
  "无法确认对应的 Worker，请检查任务分配和 Controller 版本。": {
    en: "Could not confirm the matching Worker; check the task assignee and Controller version.",
  },
  "无法确认对应的 Worker：任务分配不唯一，或当前 Controller 不支持 Worker 运行诊断；请检查任务分配和 Controller 版本。": {
    en: "Could not confirm the matching Worker: the task assignee may be ambiguous, or this Controller does not support Worker runtime diagnostics; check the task assignee and Controller version.",
  },
  "以下记录来自 Worker {name}，可能与本次任务无关。": {
    en: "The following records come from Worker {name} and may be unrelated to this task.",
  },
  "最近一次退出": { en: "Last exit" },
  "OOMKilled（内存不足）": { en: "OOMKilled (out of memory)" },
  "原因未记录": { en: "Reason not recorded" },
  "退出码 {code}": { en: "Exit code {code}" },
  "退出时间未记录": { en: "Exit time not recorded" },
  "退出时内存上限 {size}": { en: "Memory limit at exit {size}" },
  "退出时内存上限未记录": { en: "Memory limit at exit not recorded" },
  "运行环境未保留退出记录": {
    en: "The runtime did not retain an exit record",
  },
  "当前状态 · {state} · 重启 {n} 次": {
    en: "Current state · {state} · restarts {n}",
  },
  "当前内存上限 {size}": { en: "Current memory limit {size}" },
  "内存上限未记录": { en: "Memory limit not recorded" },
  "内存": { en: "Memory" },
  "采样于 {time}": { en: "Sampled at {time}" },
  "暂无运行数据": { en: "No runtime data" },
  "当前身份无权查看 Worker 运行诊断（需要管理员）。": {
    en: "This identity cannot view Worker runtime diagnostics (admin required).",
  },
  "当前 Controller 不支持 Worker 运行诊断。": {
    en: "This Controller does not support Worker runtime diagnostics.",
  },
  // UI-14：Worker 运行态枚举映射（未知值回退原文）。
  "已退出": { en: "Exited" },
  "已终止": { en: "Terminated" },
  "移除中": { en: "Removing" },

  // ── 任务产物下载卡（org.agentteams.task_artifact，#414 / AT P1-3）──
  "任务产物": { en: "Task artifact" },
  "下载任务文件": { en: "Download task file" },
  "大文件": { en: "Large file" },
  "可能含有敏感信息，请确认后下载。": {
    en: "May contain sensitive information; confirm before downloading.",
  },
  "确认下载": { en: "Confirm download" },
  "下载中…": { en: "Downloading…" },

  // ── 任务验收卡补充（Dashboard #422）──
  "提交详情": { en: "Submission details" },
  "仅对本次提交生效": { en: "Applies only to this submission" },
  "批准交付": { en: "Approve delivery" },
  "拒绝交付": { en: "Reject delivery" },
  "确认批准交付": { en: "Confirm approval" },
  "确认拒绝交付": { en: "Confirm rejection" },
  "确认批准交付？批准后本次验收进入终态。": {
    en: "Approve delivery? This review decision is final.",
  },
  "确认拒绝交付？拒绝后本次验收进入终态，无法撤回。": {
    en: "Reject delivery? This review decision is final and cannot be undone.",
  },
  "确认批准": { en: "Confirm approval" },
  "确认拒绝": { en: "Confirm rejection" },
  // ── UI-14：人工验收 review.status 枚举映射（未知值回退原文）──
  "评审结果": { en: "Review result" },
  "评审中": { en: "In review" },
  "需修订": { en: "Revision requested" },
  "已阻塞": { en: "Blocked" },
  "已失败": { en: "Failed" },
  // ── UI-14：RuntimeApprovalCard severity 枚举映射（未知值回退原文）──
  "严重": { en: "Critical" },
  "高": { en: "High" },
  "中": { en: "Medium" },
  "低": { en: "Low" },
  "提示": { en: "Info" },

  // ── beta2 P2-8（AT 1.3.1 /tasks/{id}/meta 写保护 403 hints）──
  "以下字段由服务端维护（只读），请在对应专用动作中修改：": {
    en: "The following fields are maintained by the server (read-only); change them through the dedicated action:",
  },
  "以下只读字段被修改，保存已阻止：{fields}": {
    en: "Read-only fields were changed; saving is blocked: {fields}",
  },
  "持续模式（Persist）请在任务巡检抽屉修改。": {
    en: "Change Persist mode in the task inspection drawer.",
  },
  "归档/删除状态由服务端维护，请在任务操作中使用归档或删除。": {
    en: "Archive/delete state is server-owned; use archive or delete from the task actions.",
  },
  "任务计划与分配由服务端维护，请使用任务计划动作。": {
    en: "The task plan and assignments are server-owned; use the task plan action.",
  },
  "验收/评审结果由服务端维护，请使用验收或驳回动作。": {
    en: "Acceptance/review results are server-owned; use accept or reject.",
  },
  "决策/待审批字段由服务端维护，请通过审批或验收动作处理。": {
    en: "Decision/pending-approval fields are server-owned; use the approval or acceptance actions.",
  },
  "任务通知由服务端维护。": { en: "Task notifications are server-owned." },
  "任务文件索引由服务端维护，请使用任务文件接口。": {
    en: "The task file index is server-owned; use the task file API.",
  },
  "任务提交信息由服务端维护，请使用任务提交动作。": {
    en: "Task submission data is server-owned; use the task submit action.",
  },
  "任务完成信息由服务端维护，请使用任务完成动作。": {
    en: "Task completion data is server-owned; use the task complete action.",
  },
  "已取消任务为终态，取消信息由服务端维护。": {
    en: "A cancelled task is terminal; cancellation state is server-owned.",
  },
  "任务来源与回复路由由服务端维护。": {
    en: "Task origin and reply routing are server-owned.",
  },
  "任务状态由生命周期动作维护，请使用审批/验收/取消等专用动作。": {
    en: "Task status is maintained by lifecycle actions; use approval, acceptance or cancel.",
  },
  "服务端拒绝了这次修改（403）：{hint}": {
    en: "The server rejected this change (403): {hint}",
  },
  "服务端拒绝了这次修改（403）：该字段由服务端维护或当前账号无权修改，请使用对应专用动作。": {
    en: "The server rejected this change (403): the field is server-owned or this account may not change it; use the dedicated action.",
  },
  "无权限修改 meta（403）；请检查登录身份或使用专用动作。": {
    en: "No permission to change meta (403); check your sign-in or use the dedicated action.",
  },
  "登录已失效（401）；请重新登录后再保存。": {
    en: "Sign-in expired (401); sign in again before saving.",
  },
  "若是他人或服务端刚更新，请点「重新载入」获取最新版本。": {
    en: "If someone else or the server just updated it, click Reload to get the latest version.",
  },
  "（服务端：{detail}）": { en: " (server: {detail})" },
};
