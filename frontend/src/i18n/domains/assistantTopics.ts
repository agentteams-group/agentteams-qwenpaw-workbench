// assistant topics 域 i18n 字典：Manager / 团队 Leader 1:1 的独立会话目录
// （AgentTeams 1.3.1 / Dashboard #421）。
// 复用既有键：刷新/重试/取消/保存/重命名/归档/恢复/永久删除/保存中…/删除
// （不重复定义——i18n gate 要求 0 重键）。

export const assistantTopicsDict: Record<string, { en: string }> = {
  // ── 入口 / 外壳 ──
  "独立会话": { en: "Independent conversations" },
  "管理该助手的独立会话": { en: "Manage this assistant's independent conversations" },
  "助手：{name}": { en: "Assistant: {name}" },
  "正在读取独立会话…": { en: "Loading independent conversations…" },
  "该助手暂不支持独立会话。": {
    en: "This assistant does not support independent conversations yet.",
  },

  // ── 列表 / 分档 ──
  "进行中（{n}）": { en: "Active ({n})" },
  "已归档（{n}）": { en: "Archived ({n})" },
  "新建独立会话": { en: "New independent conversation" },
  "还没有独立会话": { en: "No independent conversations yet" },
  "独立会话有独立的聊天记录和上下文；归档后仍可在此恢复。": {
    en: "Independent conversations have their own chat history and context. Archived ones can be restored here.",
  },
  "暂无已归档会话": { en: "No archived conversations" },
  "打开会话": { en: "Open conversation" },
  "创建于 {time}": { en: "Created {time}" },
  "归档于 {time}": { en: "Archived {time}" },
  "清理中…": { en: "Cleaning up…" },

  // ── 新建 ──
  "会话标题（可选）": { en: "Conversation title (optional)" },
  "首条消息（可选）": { en: "First message (optional)" },
  "填写标题或首条消息即可创建；填写消息时会作为会话的第一条消息发送。": {
    en: "Enter a title or a first message to create a conversation; a message is sent as the conversation's first message.",
  },
  "创建中…": { en: "Creating…" },
  "创建并进入": { en: "Create and open" },
  "请填写标题或首条消息。": { en: "Enter a title or a first message." },
  "标题最多 64 个字。": { en: "The title must be 64 characters or fewer." },
  "首条消息最多 300 个字。": { en: "The first message must be 300 characters or fewer." },

  // ── 重命名 / 归档 / 删除 ──
  "重命名会话": { en: "Rename conversation" },
  "重试删除": { en: "Retry deletion" },
  "确认永久删除": { en: "Permanently delete" },
  "删除中…": { en: "Deleting…" },
  "永久删除「{title}」？将删除 Matrix 房间、聊天记录和助手会话数据，无法恢复。": {
    en: "Permanently delete “{title}”? This removes the Matrix room, chat history and assistant conversation data. It cannot be undone.",
  },

  // ── 可读错误（HTTP / 网络 / 回执） ──
  "登录状态已失效，请重新登录后再试。": {
    en: "Your sign-in has expired. Sign in again and retry.",
  },
  "当前身份无法管理该助手的独立会话。": {
    en: "This account cannot manage this assistant's independent conversations.",
  },
  "该助手暂不支持独立会话，或会话已不存在。": {
    en: "This assistant does not support independent conversations, or the conversation no longer exists.",
  },
  "请求无效，请检查会话标题和消息内容。": {
    en: "Invalid request. Check the conversation title and message.",
  },
  "会话状态已变化，请刷新后重试。": {
    en: "The conversation state changed. Refresh and try again.",
  },
  "会话目录已变更，请刷新后重试。": {
    en: "The conversation list changed. Refresh and try again.",
  },
  "会话服务暂不可用，请稍后重试。": {
    en: "The conversation service is temporarily unavailable. Try again later.",
  },
  "会话服务返回了无法识别的数据，请稍后重试。": {
    en: "The conversation service returned unrecognized data. Try again later.",
  },
  "请求超时，请稍后重试。": { en: "The request timed out. Try again later." },
  "会话服务暂不可用，请检查网络后重试。": {
    en: "The conversation service is unavailable. Check your network and try again.",
  },
  "操作未完成，请稍后重试。": { en: "The action did not complete. Try again later." },

  // ── 动作提示（{reason} = 上面的可读错误） ──
  "刷新独立会话失败：{reason}": {
    en: "Failed to refresh independent conversations: {reason}",
  },
  "创建会话失败：{reason}": { en: "Failed to create the conversation: {reason}" },
  "会话已创建，但无法进入房间：{reason}": {
    en: "The conversation was created, but the room could not be entered: {reason}",
  },
  "会话已创建，但设置标题失败：{reason}": {
    en: "The conversation was created, but setting the title failed: {reason}",
  },
  "会话已创建，但首条消息发送失败：{reason}": {
    en: "The conversation was created, but the first message could not be sent: {reason}",
  },
  "会话已创建，但未能打开房间，请在房间列表中找到它。": {
    en: "The conversation was created, but the room could not be opened. Find it in the room list.",
  },
  "重命名失败：{reason}": { en: "Rename failed: {reason}" },
  "会话标题不能为空，且不能超过 64 个字。": {
    en: "The conversation title cannot be empty and must be 64 characters or fewer.",
  },
  "归档失败：{reason}": { en: "Archive failed: {reason}" },
  "恢复失败：{reason}": { en: "Restore failed: {reason}" },
  "永久删除失败：{reason}": { en: "Permanent deletion failed: {reason}" },
  "删除尚未确认，请稍后重试。": {
    en: "Deletion has not been confirmed. Try again later.",
  },
  "无法进入会话：{reason}": { en: "Could not enter the conversation: {reason}" },
  "无法进入会话，请稍后重试。": {
    en: "Could not enter the conversation. Try again later.",
  },
};
