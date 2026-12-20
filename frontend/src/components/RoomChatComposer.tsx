import type * as ReactNS from "react";
import AgentActivityTrack from "./AgentActivityTrack";
import RoomContextUsage from "./RoomContextUsage";
import RoomUsage from "./RoomUsage";
import {
  CloseIcon,
  EditIcon,
  SendIcon,
} from "./icons";
import { WbTooltip } from "./WbTooltip";
import {
  PRIMARY,
  senderShortName,
} from "./RoomChatShared";
import {
  appendTranscript,
  createSpeechController,
  detectSpeechRecognition,
  isSpeechSupported,
  normalizeTranscript,
  resolveSpeechLang,
} from "../lib/speechInput";
import type {
  SpeechController,
  SpeechErrorKind,
  SpeechStatus,
} from "../lib/speechInput";
import {
  draftContent,
  handleVoiceTranscript,
  readVoiceNavigationEnabled,
  writeVoiceNavigationEnabled,
} from "../lib/voiceNavigation";
import type { NavigationFailureKind } from "../lib/voiceNavigation";
import { resolveNavigation } from "../api/domains/navigation";
import { useMemberAvatarSrc } from "../useWorkerAvatar";
import type {RoomChatProps } from "./RoomChat";
import type {RoomChatCoreState } from "./RoomChatCore";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;
// 宿主 antdIcons 可能非全量（部署版 vs SC main 差异）——缺图标降级为空组件，
// 避免 React #130（undefined 组件）拖垮聊天室。
const icons = (host.antdIcons || {}) as Record<string, ReactNS.ComponentType>;
const EmptyIcon = (() => null) as unknown as ReactNS.FC<Record<string, unknown>>;
const icon = (name: string): ReactNS.FC<Record<string, unknown>> =>
  (icons[name] as ReactNS.FC<Record<string, unknown>>) || EmptyIcon;
const ReplyOutlined = icon("ReplyOutlined");
const PaperClipOutlined = icon("PaperClipOutlined");
const LinkOutlined = icon("LinkOutlined");

/** 麦克风图标（R11 语音输入）：宿主 antdIcons 不保证有 AudioOutlined，
 * 自绘 stroke 图标（currentColor 随按钮文字色，识别中即红色）。 */
function MicIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      style={{ verticalAlign: "-3px" }}
      aria-hidden
    >
      <rect
        x="9"
        y="2.75"
        width="6"
        height="11"
        rx="3"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.25"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
// @ 候选行的头像：与消息头像 / 成员详情卡同一口径——回退链统一走
// useMemberAvatarSrc（Worker/Manager 共享头像 → 首字母）。
function MentionAvatar(props: {
  name: string;
  workerName?: string;
  managerName?: string;
}) {
  const src = useMemberAvatarSrc({
    workerName: props.workerName,
    managerName: props.managerName,
  });
  return (
    <antd.Avatar
      size={24}
      src={src}
      style={{ backgroundColor: PRIMARY, fontSize: 12, flexShrink: 0 }}
    >
      {props.name.slice(0, 1).toUpperCase()}
    </antd.Avatar>
  );
}

export function RoomChatComposer(props: { p: RoomChatProps; c: RoomChatCoreState }) {
  const { p, c } = props;
  const {
    room,
    sending,
    // 15.38 拆分回归修：拆分前单文件版解构带默认 `= true`（2c81f15 L1715），
    // Composer 裸读原始 props 丢了默认 → 调用方不传时 undefined 落「无权限」分支。
    // 与 RoomChatCore L54 同款。
    canSend = true,
    onSendFiles,
    activityProject,
    onOpenProject,
    onWorkflowIntervened,
    onVoiceNavigation,
  } = p;
  const {
    draft,
    setDraft,
    fileRefs,
    setFileRefs,
    draftAttachments,
    addDraftAttachments,
    removeDraftAttachment,
    setRefPickerOpen,
    editing,
    setEditing,
    mentionQuery,
    mentionIndex,
    setMentionQuery,
    setMentionIndex,
    replyTo,
    setReplyTo,
    roomLoop,
    teamName,
    composerRef,
    composerBoxRef,
    fileInputRef,
    t,
    tr,
    handleSend,
    mentionCandidates,
    confirmMention,
    handleDraftChange,
    handleKeyDown,
    directExecution,
    groupExecutions,
    handleStopDirect,
    handleStopGroup,
    narrow,
  } = c;

  // ── R11 语音输入（浏览器原生 Web Speech API，零新依赖）──────────────
  // 状态机 / 结果归一在 lib/speechInput.ts（纯逻辑，可 node 测）；这里
  // 只做浏览器绑定。不支持的环境 speechSupported=false → 麦克风按钮
  // 完全不渲染（不报错）。hooks 必须在 `if (!room)` 早退之前调用。
  const [speechSupported] = React.useState(() => isSpeechSupported(window));
  const [speechStatus, setSpeechStatus] = React.useState<SpeechStatus>("idle");
  const [speechInterim, setSpeechInterim] = React.useState("");
  const [composerFocused, setComposerFocused] = React.useState(false);
  const speechCtrlRef = React.useRef<SpeechController | null>(null);
  // 识别回调闭包要读最新草稿：直接读 state 会捕获旧值，用 ref 同步。
  const speechDraftRef = React.useRef(draft);
  speechDraftRef.current = draft;
  // 语音导航（Dashboard #425）：默认开（可关）；开启时最终文本先走
  // navigation/resolve。失败/未映射回落草稿——绝不自动发送，也不丢识别结果。
  const [voiceNavEnabled, setVoiceNavEnabled] = React.useState(() =>
    readVoiceNavigationEnabled(),
  );
  const voiceNavEnabledRef = React.useRef(voiceNavEnabled);
  voiceNavEnabledRef.current = voiceNavEnabled;
  const [voiceNavBusy, setVoiceNavBusy] = React.useState(false);
  const voiceNavSeqRef = React.useRef(0);
  const voiceNavNoticeAtRef = React.useRef(0);
  const toggleVoiceNav = React.useCallback(() => {
    setVoiceNavEnabled((prev) => {
      const next = !prev;
      writeVoiceNavigationEnabled(next);
      return next;
    });
  }, []);
  const roomId = room?.room_id;

  const applyDraftValue = React.useCallback(
    (value: string) => {
      // 与键盘输入同一条通道：mention 解析 + 草稿持久化都由
      // handleDraftChange 负责，语音不另开第二套写入路径。
      handleDraftChange({
        target: { value },
      } as unknown as ReactNS.ChangeEvent<HTMLTextAreaElement>);
    },
    [handleDraftChange],
  );

  const speechToast = React.useCallback(
    (kind: SpeechErrorKind) => {
      const msg =
        kind === "permission"
          ? tr("未获得麦克风权限，请在浏览器设置中允许后重试")
          : kind === "no-microphone"
            ? tr("未找到可用的麦克风")
            : kind === "no-speech"
              ? tr("没有识别到语音，请再试一次")
              : kind === "network"
                ? tr("语音识别网络错误，请检查网络后重试")
                : tr("语音识别出错，请重试");
      antd.message.error(msg);
    },
    [tr],
  );

  // 失败提示限频（组件级 60s 一次）：AT 1.3.1 当前 /navigation/resolve 502，
  // 避免每句语音都弹提示；识别结果仍回填草稿（不丢）。
  const voiceNavNotice = React.useCallback(
    (kind: NavigationFailureKind) => {
      const now = Date.now();
      if (now - voiceNavNoticeAtRef.current < 60000) return;
      voiceNavNoticeAtRef.current = now;
      antd.message.warning(
        tr(
          kind === "unauthorized"
            ? "语音导航需要登录后使用，已回填草稿"
            : kind === "forbidden"
              ? "当前身份无权使用语音导航，已回填草稿"
              : kind === "invalid"
                ? "语音导航请求无效，已回填草稿"
                : kind === "failed"
                  ? "语音导航失败，已回填草稿"
                  : "语音导航暂不可用，已回填草稿",
        ),
      );
    },
    [tr],
  );

  // 语音最终文本编排（lib/voiceNavigation.handleVoiceTranscript）：导航/筛选/
  // 搜索 → 父级执行；草稿指令只填不发；失败/未映射 → 原样回填草稿。
  const handleVoiceFinal = React.useCallback(
    async (text: string) => {
      const seq = voiceNavSeqRef.current + 1;
      voiceNavSeqRef.current = seq;
      if (voiceNavEnabledRef.current && draftContent(text) === undefined) {
        setVoiceNavBusy(true);
      }
      const outcome = await handleVoiceTranscript({
        text,
        draft: speechDraftRef.current,
        navEnabled: voiceNavEnabledRef.current,
        page: "chat",
        // 当前房间匹配到工作流项目 = 有当前任务（AT hasCurrentTask）。
        hasCurrentTask: !!activityProject,
        resolve: resolveNavigation,
        execute: (intent) => {
          // 「添加附件」由输入框本地处理（打开引用选择器），不清空草稿。
          if (intent.kind === "locate" && intent.scope === "attach") {
            setRefPickerOpen(true);
            return true;
          }
          // 其余意图上抛 WorkbenchPage 执行；未传/未执行 → 回落草稿。
          return onVoiceNavigation ? onVoiceNavigation(intent, text) : false;
        },
      });
      // 切房/新指令已推进序号：丢弃陈旧结果（不能落到新房间）。
      if (seq !== voiceNavSeqRef.current) return;
      setVoiceNavBusy(false);
      switch (outcome.kind) {
        case "ignored":
          return;
        case "fill":
          // 本地草稿指令：只填输入框，绝不发送。
          speechCtrlRef.current?.stop();
          applyDraftValue(outcome.draft);
          composerRef.current?.focus();
          antd.message.success(tr("已填入输入框，未发送"));
          return;
        case "clarify":
          speechCtrlRef.current?.stop();
          antd.message.info(
            outcome.what === "task"
              ? tr("请说出具体的任务名称")
              : tr("请说出具体的助手或会话名称"),
          );
          return;
        case "hint":
          // 识别为导航指令但工作台暂不支持 → 中性提示，不回填原文。
          speechCtrlRef.current?.stop();
          antd.message.info(tr("暂不支持该语音指令"));
          return;
        case "handled":
          // 已执行导航/筛选/搜索：停听，避免后续语音落进新页面。
          speechCtrlRef.current?.stop();
          return;
        case "draft":
          if (outcome.failure) voiceNavNotice(outcome.failure);
          // 失败/未映射：保留原行为——识别结果追加进草稿，用户可编辑/手动发送。
          applyDraftValue(outcome.draft);
          return;
      }
    },
    [
      activityProject,
      applyDraftValue,
      composerRef,
      onVoiceNavigation,
      setRefPickerOpen,
      tr,
      voiceNavNotice,
    ],
  );

  const toggleSpeech = React.useCallback(() => {
    if (!speechSupported) return;
    if (!speechCtrlRef.current) {
      speechCtrlRef.current = createSpeechController({
        createRecognition: () => {
          const Ctor = detectSpeechRecognition(window);
          return Ctor ? new Ctor() : null;
        },
        lang: resolveSpeechLang(document.documentElement?.lang),
        handlers: {
          onStatus: setSpeechStatus,
          onInterim: setSpeechInterim,
          onFinal: (text) => {
            setSpeechInterim("");
            // 语音导航（#425）：先尝试导航/筛选/搜索/填草稿；失败/未映射回落草稿
            // （handleVoiceFinal 内 applyDraftValue 回填）。任何路径都不自动发送
            // （发送只能由用户点击/回车触发）。
            void handleVoiceFinal(text);
          },
          onError: (kind) => {
            setSpeechInterim("");
            speechToast(kind);
          },
        },
      });
    }
    speechCtrlRef.current.toggle();
  }, [handleVoiceFinal, speechSupported, speechToast]);

  // 卸载即停：识别器握着麦克风，组件消失还录着会让人以为在偷听。
  React.useEffect(
    () => () => {
      voiceNavSeqRef.current += 1; // 在途导航结果作废（不再回填草稿）
      speechCtrlRef.current?.dispose();
      speechCtrlRef.current = null;
    },
    [],
  );
  // 切房：草稿已换房间，识别结果不能落到新房间。
  React.useEffect(() => {
    speechCtrlRef.current?.stop();
    setSpeechInterim("");
    voiceNavSeqRef.current += 1; // 切房：在途导航结果作废（不落到新房间）
    setVoiceNavBusy(false);
  }, [roomId]);
  // 发送即停：这句已提交，继续听会把后续话叠进下一条草稿。
  React.useEffect(() => {
    if (sending) speechCtrlRef.current?.stop();
  }, [sending]);

  const handleComposerInputChange = (
    e: ReactNS.ChangeEvent<HTMLTextAreaElement>,
  ) => {
    // 识别中用户动键盘：先停听、清临时文本，再把用户实际输入落草稿——
    // 不能让只读的临时字幕混进草稿。
    if (speechInterim) {
      speechCtrlRef.current?.stop();
      setSpeechInterim("");
      const tail = normalizeTranscript(speechInterim);
      let value = e.target.value;
      if (tail && value.endsWith(tail)) {
        value = value.slice(0, -tail.length).replace(/\s+$/, "");
      }
      applyDraftValue(value);
      return;
    }
    handleDraftChange(e);
  };

  if (!room) {
    return null;
  }
  const composerAttachBtn = onSendFiles && !editing ? (
    <>
      <WbTooltip title={tr("添加文件/图片")}>
        <antd.Button
          type="text"
          size="small"
          icon={<PaperClipOutlined />}
          loading={sending}
          onClick={() => fileInputRef.current?.click()}
        />
      </WbTooltip>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = ""; // 重置——同一文件可再次选择
          if (files.length) addDraftAttachments(files);
        }}
      />
    </>
  ) : null;
  // 15.14：发送按钮常显（真机反馈「输入框发送按钮要加回来」）——空输入时
  // disabled（不发），不再随 draft 有无消失（旧写法 draft.trim()?…:null
  // 让空态整块消失，移动端误以为「没有发送键」）。
  // #87：有已选引用时（即使文本空）发送键可用。
  const canComposerSend = !!(draft.trim() || fileRefs.length > 0 || draftAttachments.length > 0);
  const composerSendBtn = (
    <antd.Button
      type="primary"
      shape="circle"
      size={narrow ? "small" : "middle"}
      loading={sending}
      disabled={!canComposerSend}
      aria-label={tr("发送")}
      title={tr("发送")}
      icon={<SendIcon size={narrow ? 14 : 15} />}
      onClick={() => void handleSend()}
      style={{
        backgroundColor: canComposerSend ? PRIMARY : undefined,
        borderColor: canComposerSend ? PRIMARY : undefined,
        width: narrow ? 34 : 36,
        height: narrow ? 34 : 36,
        minWidth: narrow ? 34 : 36,
        padding: 0,
        flexShrink: 0,
      }}
    />
  );
  const beginMention = () => {
    setDraft((d) => {
      const base = d;
      return base && !/\s$/.test(base) ? base + " @" : base + "@";
    });
    setMentionQuery("");
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };
  const composerMentionBtn = (
    <WbTooltip title={tr("提及")}>
      <antd.Button
        type="text"
        size="small"
        aria-label={tr("提及")}
        title={tr("提及")}
        onClick={beginMention}
        style={{ minWidth: 30, paddingInline: 4, fontSize: 17, fontWeight: 600, lineHeight: "20px" }}
      >
        @
      </antd.Button>
    </WbTooltip>
  );
  const composerSpeechBtn = speechSupported ? (
    <>
      {speechStatus === "listening" ? (
        <span style={{ fontSize: 12, color: PRIMARY, whiteSpace: "nowrap" }} aria-live="polite">
          {tr("正在听…")}
        </span>
      ) : null}
      <WbTooltip title={speechStatus === "listening" ? tr("停止语音输入") : tr("语音输入")}>
        <antd.Button
          type="text"
          className={speechStatus === "listening" ? "wb-mic-btn listening" : "wb-mic-btn"}
          aria-label={tr("语音输入")}
          aria-pressed={speechStatus === "listening"}
          onClick={toggleSpeech}
          icon={<MicIcon size={16} />}
          style={{
            minWidth: narrow ? 36 : 44,
            minHeight: narrow ? 36 : 44,
            color: speechStatus === "listening" ? "#ff4d4f" : undefined,
          }}
        />
      </WbTooltip>
    </>
  ) : null;
  const composerLinkBtn = teamName ? (
    <WbTooltip title={tr("引用工作区文件")}>
      <antd.Button
        type="text"
        size="small"
        icon={<LinkOutlined />}
        aria-label={tr("引用工作区文件")}
        onClick={() => setRefPickerOpen(true)}
      />
    </WbTooltip>
  ) : null;

  return (
      <div
        style={{
          display: "grid",
          gap: 8,
          paddingTop: 12,
          borderTop: `1px solid ${t.border}`,
          flexShrink: 0,
        }}
      >
        {/* ：composer 上方
 任务进度 + HITL 内联轨（数据=当前房间项目 workflow，与
 liveWorkflows 同正源，零新请求；无匹配/终态自隐）。 */}
        <AgentActivityTrack
          project={activityProject ?? null}
          onOpenProject={onOpenProject}
          onWorkflowIntervened={onWorkflowIntervened}
        />
        {(() => {
          const directWorking =
            directExecution &&
            (directExecution.status === "running" ||
              directExecution.status === "stopping");
          const stopRuns = groupExecutions
            ? Array.from(groupExecutions.values()).filter((run) => run.stop)
            : [];
          if (!directWorking && stopRuns.length === 0) return null;
          return (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                fontSize: 12,
                color: t.textSecondary,
              }}
            >
              <span>{tr("执行中")}</span>
              {directWorking ? (
                <antd.Button
                  size="small"
                  danger
                  disabled={sending || directExecution?.status === "stopping"}
                  onClick={() => void handleStopDirect()}
                >
                  {tr(
                    directExecution?.status === "stopping"
                      ? "正在停止执行"
                      : "停止执行",
                  )}
                </antd.Button>
              ) : null}
              {stopRuns.map((run) => (
                <antd.Button
                  key={run.agent_id}
                  size="small"
                  danger
                  disabled={sending}
                  onClick={() => void handleStopGroup(run.agent_id)}
                >
                  {tr("停止 {name}", {
                    name: senderShortName(run.agent_id, room),
                  })}
                </antd.Button>
              ))}
            </div>
          );
        })()}
        {replyTo ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              background: t.bubbleMine,
              borderRadius: 8,
              padding: "6px 10px",
              fontSize: 13,
            }}
          >
            <ReplyOutlined style={{ color: PRIMARY, flexShrink: 0 }} />
            <span
              style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: t.textSecondary }}
              // 15.14 命名约定：正文短名（display_name 优先），完整 MXID 走悬停。
              title={replyTo.sender}
            >
              {tr("回复")} <b>{senderShortName(replyTo.sender, room)}</b>
              {replyTo.body ? <>：{replyTo.body.slice(0, 80)}</> : null}
            </span>
            <antd.Button
              type="text"
              size="small"
              style={{ fontSize: 12 }}
              title={tr("取消回复")}
              onClick={() => setReplyTo(null)}
            >
              <CloseIcon size={12} />
            </antd.Button>
          </div>
        ) : null}
        {/* 编辑 banner（Element 同款「正在编辑此消息」）。 */}
        {editing ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
 background: "color-mix(in srgb, var(--app-accent, #FF7F16) 8%, transparent)",
 border: "1px solid color-mix(in srgb, var(--app-accent, #FF7F16) 40%, transparent)",
              borderRadius: 8,
              padding: "6px 10px",
              fontSize: 13,
            }}
          >
            <span style={{ color: PRIMARY, flexShrink: 0, display: "inline-flex" }}><EditIcon size={13} /></span>
            <span
              style={{
                flex: 1,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: t.textSecondary,
              }}
            >
              {tr("正在编辑这条消息")}
              {editing.body ? <>：{editing.body.slice(0, 80)}</> : null}
            </span>
            <antd.Button
              type="text"
              size="small"
              style={{ fontSize: 12 }}
              title={tr("取消编辑")}
              onClick={() => {
                setEditing(null);
                setDraft("");
              }}
            >
              <CloseIcon size={12} />
            </antd.Button>
          </div>
        ) : null}
        {canSend ? (
          <div style={{ position: "relative" }}>
            {/* Mention picker: anchored above the whole composer, not a permanent chip row. */}
            {mentionQuery !== null && mentionCandidates.length > 0 ? (
              <div
                style={{
                  position: "absolute",
                  bottom: "calc(100% + 4px)",
                  left: 0,
                  right: 0,
                  zIndex: 20,
                  background: t.popoverBg,
                  border: `1px solid ${t.border}`,
                  borderRadius: 10,
                  boxShadow: "0 8px 24px rgba(0,0,0,0.14)",
                  maxHeight: narrow ? 160 : 300,
                  overflowY: "auto",
                  padding: 4,
                }}
                role="listbox"
              >
                {mentionCandidates.map((c, i) => {
                  const name =
                    c.member?.display_name?.trim() ||
                    (c.mxid.split(":")[0] || c.mxid).replace(/^@/, "");
                  return (
                    <div
                      key={c.mxid}
                      role="option"
                      aria-selected={i === mentionIndex}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        confirmMention(c);
                      }}
                      onMouseEnter={() => setMentionIndex(i)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "6px 10px",
                        borderRadius: 6,
                        cursor: "pointer",
                        background:
                          i === mentionIndex
                            ? "color-mix(in srgb, var(--app-accent, #FF7F16) 10%, transparent)"
                            : "transparent",
                      }}
                    >
                      <MentionAvatar
                        name={name}
                        workerName={p.memberWorkerNames?.[c.mxid]}
                        managerName={p.memberManagerNames?.[c.mxid]}
                      />
                      {/* 候选行单行 nowrap+固定行高：此前 name 无 nowrap，
    窄屏长名换行→每行被纵向拉长。name flex:1 主占位、mxid 次级收缩，均 ellipsis。 */}
                      <span style={{ fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
                      <span style={{ fontSize: 12, color: t.textSecondary, minWidth: 0, flexShrink: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {c.mxid}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}
            {!editing && draftAttachments.length > 0 ? (
              <RoomChatDraftAttachments
                attachments={draftAttachments}
                disabled={!!sending}
                onRemove={removeDraftAttachment}
              />
            ) : null}
            {/* #87 已选引用 chip 行（发送前可单个移除）——有选中才占行。 */}
            {fileRefs.length > 0 ? (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 4,
                  padding: "4px 4px 0",
                }}
              >
                {fileRefs.map((r) => (
                  <antd.Tag
                    key={r.key}
                    color="blue"
                    closable
                    style={{
                      marginInlineEnd: 0,
                      fontSize: 12,
                      maxWidth: 220,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    onClose={(e: { preventDefault: () => void }) => {
                      e.preventDefault();
                      setFileRefs((prev) =>
                        prev.filter((x) => x.key !== r.key),
                      );
                    }}
                  >
                    {r.name}
                  </antd.Tag>
                ))}
              </div>
            ) : null}
            {/* 输入框 + 按钮：窄屏 附件(左)|输入框(自动增高≤5行)|发送(右) 同行；宽屏输入框整行。
      拖拽手柄已删——改 autoSize 随内容自动增高（1~5 行封顶），无需手动拖；表情按钮已删。 */}
            <div style={{ display: "flex", alignItems: "flex-end", gap: 6 }}>
              <RoomContextUsage room={room} sending={!!sending} />
              {/* 房间 Token 用量（Dashboard #434）：与上下文环并列；按需打开、
                  打开期间 10s 轮询，无数据/无权限中性降级。 */}
              <RoomUsage room={room} compact={narrow} />
              {narrow ? (
                <div style={{ flexShrink: 0, paddingBottom: 2 }}>{composerAttachBtn}</div>
              ) : null}
              {fileRefs.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, padding: "6px 6px 0" }}>
                  {fileRefs.map((r) => (
                    <antd.Tag
                      key={r.key}
                      color="blue"
                      closable
                      style={{
                        marginInlineEnd: 0,
                        fontSize: 12,
                        maxWidth: 240,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      onClose={(e: { preventDefault: () => void }) => {
                        e.preventDefault();
                        setFileRefs((prev) => prev.filter((x) => x.key !== r.key));
                      }}
                    >
                      {r.name}
                    </antd.Tag>
                  ))}
                </div>
              ) : null}
              <div ref={composerBoxRef}>
                <antd.Input.TextArea
                  ref={composerRef}
                  value={speechInterim ? appendTranscript(draft, speechInterim) : draft}
                  autoSize={{ minRows: 1, maxRows: 5 }}
                  variant="borderless"
                  aria-label={tr("输入消息")}
                  style={{
                    resize: "none",
                    border: "none",
                    boxShadow: "none",
                    background: "transparent",
                    padding: "9px 12px 2px",
                    fontSize: narrow ? 14 : 14.5,
                    lineHeight: "20px",
                  }}
                  placeholder={
                    editing
                      ? tr("编辑消息…（Enter 保存，Shift+Enter 换行，Esc 取消编辑）")
                      : replyTo
                        ? tr("发送回复…（Enter 发送，Shift+Enter 换行，Esc 取消回复）")
                        : tr("输入消息，@名字 可提及成员")
                  }
                  onChange={handleComposerInputChange}
                  onKeyDown={handleKeyDown}
                  onFocus={() => setComposerFocused(true)}
                  onBlur={() => setComposerFocused(false)}
                />
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 2,
                  padding: "0 6px 4px",
                  minHeight: 34,
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    marginRight: "auto",
                    fontSize: 12,
                    lineHeight: "22px",
                    padding: "0 10px",
                    borderRadius: 11,
                    whiteSpace: "nowrap",
                    // 深色档深琥珀/深蓝字→亮向，底色加浓
                    color:
                      roomLoop.state === "awaiting_user"
                        ? (t.mode === "dark" ? "#faad14" : "#d46b08")
                        : (t.mode === "dark" ? "#4096ff" : "#0958d9"),
                    background:
                      roomLoop.state === "awaiting_user"
                        ? (t.mode === "dark" ? "rgba(250,173,20,0.16)" : "rgba(250,173,20,0.12)")
                        : (t.mode === "dark" ? "rgba(24,144,255,0.16)" : "rgba(24,144,255,0.10)"),
                    border: `1px solid ${
                      roomLoop.state === "awaiting_user"
                        ? "rgba(250,173,20,0.40)"
                        : "rgba(24,144,255,0.35)"
                    }`,
                  }}
                >
                  <span
                    className={
                      roomLoop.state === "running"
                        ? "wb-loop-dot running"
                        : "wb-loop-dot"
                    }
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      flexShrink: 0,
                      background:
                        roomLoop.state === "awaiting_user" ? "#faad14" : "#1890ff",
                    }}
                  />
                  {tr("loop: {m}", {
                    m: roomLoop.mode?.name || roomLoop.mode?.id || "…",
                  })}
                  <span style={{ opacity: 0.7 }}>
                    {roomLoop.state === "awaiting_user"
                      ? tr("等待输入")
                      : tr("运行中")}
                  </span>
                </span>
              </WbTooltip>
            ) : null}
            {/* R11 语音输入：仅浏览器原生支持时渲染（不支持 = 完全不出现，
 不报错）。点击开始/再次点击停止；识别中按钮变红+脉冲并显示「正在听…」。
 只回填输入框，不自动发送；临时文本不提交（见 lib/speechInput.ts）。 */}
            {speechSupported ? (
              <>
                {voiceNavBusy ? (
                  <span
                    style={{
                      fontSize: 12,
                      color: PRIMARY,
                      whiteSpace: "nowrap",
                    }}
                    aria-live="polite"
                  >
                    {tr("语音导航处理中…")}
                  </span>
                ) : speechStatus === "listening" ? (
                  <span
                    style={{
                      fontSize: 12,
                      color: PRIMARY,
                      whiteSpace: "nowrap",
                    }}
                    aria-live="polite"
                  >
                    {tr("正在听…")}
                  </span>
                ) : null}
                {/* 语音导航开关（#425）：开启=最终文本先解析为导航/筛选/搜索指令；
                    关闭=仍为纯听写。两种模式都只回填草稿，绝不自动发送。 */}
                <WbTooltip
                  title={
                    voiceNavEnabled
                      ? tr("语音导航已开启：执行导航/筛选/搜索，不自动发送")
                      : tr("语音导航已关闭：仅回填草稿")
                  }
                >
                  <antd.Button
                    type="text"
                    size="small"
                    aria-label={tr("语音导航")}
                    aria-pressed={voiceNavEnabled}
                    onClick={toggleVoiceNav}
                    style={{
                      minHeight: 44,
                      paddingInline: 6,
                      fontSize: 12,
                      color: voiceNavEnabled ? PRIMARY : undefined,
                      fontWeight: voiceNavEnabled ? 600 : 400,
                    }}
                  >
                    {tr("语音导航")}
                  </antd.Button>
                </WbTooltip>
                <WbTooltip
                  title={
                    speechStatus === "listening"
                      ? tr("停止语音输入")
                      : tr("语音输入")
                  }
                >
                  <antd.Button
                    type="text"
                    className={
                      speechStatus === "listening"
                        ? "wb-mic-btn listening"
                        : "wb-mic-btn"
                    }
                    aria-label={tr("语音输入")}
                    aria-pressed={speechStatus === "listening"}
                    onClick={toggleSpeech}
                    icon={<MicIcon size={16} />}
                    style={{
                      // 触控目标 ≥44px（与移动端可达性口径一致）。
                      minWidth: 44,
                      minHeight: 44,
                      color:
                        speechStatus === "listening" ? "#ff4d4f" : undefined,
                    }}
                  />
                </WbTooltip>
              </>
            ) : null}
            {/* #87 引用工作区文件：仅团队房间（房间名 "Team: <name>"
 推得出 team）显示——按钮与附件同款 text 形态。 */}
            {teamName ? (
              <WbTooltip title={tr("引用工作区文件")}>
                <antd.Button
                  type="text"
                  size="small"
                  icon={<LinkOutlined />}
                  aria-label={tr("引用工作区文件")}
                  onClick={() => setRefPickerOpen(true)}
                />
              </WbTooltip>
            ) : null}
            {/* 附件/发送：宽屏在此操作行；窄屏已内联到输入框行（上）。表情按钮已删。 */}
            {!narrow ? (
              <>
                {composerSpeechBtn}
                {composerLinkBtn}
                {composerAttachBtn}
                {composerMentionBtn}
                {composerLinkBtn}
                {roomLoop ? (
                  <WbTooltip
                    title={
                      roomLoop.mode?.description ||
                      roomLoop.mode?.name ||
                      tr("Worker 正在执行激活 loop")
                    }
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        marginLeft: 2,
                        padding: "0 8px",
                        borderRadius: 10,
                        fontSize: 11,
                        lineHeight: "20px",
                        whiteSpace: "nowrap",
                        color: roomLoop.state === "awaiting_user" ? "#d46b08" : "#0958d9",
                        background: roomLoop.state === "awaiting_user" ? "rgba(250,173,20,0.12)" : "rgba(24,144,255,0.10)",
                        border: `1px solid ${roomLoop.state === "awaiting_user" ? "rgba(250,173,20,0.40)" : "rgba(24,144,255,0.35)"}`,
                      }}
                    >
                      <span
                        className={roomLoop.state === "running" ? "wb-loop-dot running" : "wb-loop-dot"}
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: "50%",
                          flexShrink: 0,
                          background: roomLoop.state === "awaiting_user" ? "#faad14" : "#1890ff",
                        }}
                      />
                      {tr("loop: {m}", { m: roomLoop.mode?.name || roomLoop.mode?.id || "…" })}
                    </span>
                  </WbTooltip>
                ) : null}
                <div style={{ flex: 1, minWidth: 4 }} />
                {composerSpeechBtn}
                {composerSendBtn}
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              textAlign: "center",
              fontStyle: "italic",
              color: t.textSecondary,
              padding: "18px 0",
              fontSize: 13,
            }}
          >
            {tr("你没有在此房间发送消息的权限")}
          </div>
        )}
      </div>
  );
}
