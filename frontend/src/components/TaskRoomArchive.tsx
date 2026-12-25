// 任务房归档 UI（AgentTeams 1.3.1 `/task-rooms/*`；Dashboard #427 / AT P1-8）。
//
// - ArchivedTaskRoomsDialog：已归档任务房列表 + 恢复 / 永久删除。入口 =
//   聊天页房间列表「已归档任务房」；归档后任务房从 Matrix sync 消失，这是
//   找回/恢复的唯一入口。
// - TaskRoomArchiveSection：房间详情 Drawer 的「任务房归档」区（活跃任务房
//   归档 / 已归档取消归档 / 永久删除）。能力只认 Controller 回传的
//   can_archive / can_delete（真实登录者：管理员/Manager、所属团队管理员；
//   TeamLeader 可归档不可删；普通成员只读）。
//
// 文案纪律：归档 ≠ 删除——归档停止同步并保留历史与产物、可随时恢复；删除
// 永久移除任务房及其绑定任务文件。错误按连接器错误码 / HTTP 状态给可读文案
// （见 api/domains/taskRoomArchive.ts taskRoomArchiveError）；动作回执未确认时
// 如实提示「已提交，但未能确认状态」，不假装成功。
import {
  TASK_ROOM_ID_RE,
  fetchArchivedTaskRooms,
  fetchTaskRoomArchiveStatus,
  mutateTaskRoom,
  taskRoomArchiveError,
  type ArchivedTaskRoom,
  type TaskRoomArchiveAction,
  type TaskRoomArchiveStatus,
} from "../api/domains/taskRoomArchive";
import { runTaskRoomArchiveMutation } from "../lib/taskRoomArchiveAction";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

function roomLabel(room: ArchivedTaskRoom): string {
  return room.name || room.teamName || room.roomId;
}

/** 已归档任务房对话框（列表 + 恢复 + 删除；open 时才拉取）。 */
export function ArchivedTaskRoomsDialog(props: {
  open: boolean;
  onClose: () => void;
  /** 恢复/删除成功后通知父级刷新房间列表。 */
  onChanged?: () => void;
}) {
  const { open, onClose, onChanged } = props;
  const tr = useT();
  const t = useThemeColors();
  const [rooms, setRooms] = React.useState<ArchivedTaskRoom[] | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [actionError, setActionError] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [confirmRoom, setConfirmRoom] = React.useState<ArchivedTaskRoom | null>(null);
  const seqRef = React.useRef(0);

  const load = React.useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const next = await fetchArchivedTaskRooms();
      if (seq !== seqRef.current) return;
      setRooms(next);
      setError("");
    } catch (e) {
      if (seq !== seqRef.current) return;
      setRooms(null);
      setError(taskRoomArchiveError(e, tr));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [tr]);

  // 打开才拉取；关闭清空（下次打开重新取，不吃旧列表）。
  React.useEffect(() => {
    if (!open) {
      seqRef.current += 1;
      setRooms(null);
      setLoading(false);
      setError("");
      setNotice("");
      setActionError("");
      setBusy("");
      setConfirmRoom(null);
      return;
    }
    setNotice("");
    setActionError("");
    setConfirmRoom(null);
    void load();
  }, [open, load]);

  const run = async (room: ArchivedTaskRoom, action: TaskRoomArchiveAction) => {
    if (busy) return;
    setBusy(`${room.roomId}:${action}`);
    setActionError("");
    setNotice("");
    try {
      const result = await runTaskRoomArchiveMutation({
        action,
        target: room,
        tr,
        mutate: (act, target) => mutateTaskRoom(target.roomId, act),
        noticeFor: (act, confirmed, target) => {
          if (!confirmed) {
            return tr("操作已提交，但未能确认状态，请刷新后查看。");
          }
          return act === "unarchive"
            ? tr("已恢复任务房「{name}」", { name: roomLabel(target) })
            : tr("已永久删除任务房「{name}」", { name: roomLabel(target) });
        },
      });
      if (result.ok) {
        setNotice(result.notice);
        setConfirmRoom(null);
        onChanged?.();
        await load();
      } else {
        setActionError(result.error);
        setConfirmRoom(null);
      }
    } catch (e) {
      setActionError(taskRoomArchiveError(e, tr));
      setConfirmRoom(null);
    } finally {
      setBusy("");
    }
  };

  const deleteBusy = confirmRoom !== null && busy === `${confirmRoom.roomId}:delete`;

  return (
    <>
      <antd.Modal
        open={open}
        title={tr("已归档任务房")}
        onCancel={onClose}
        footer={null}
        width={580}
      >
        <div style={{ display: "grid", gap: 10, fontSize: 12.5 }}>
          <div style={{ color: t.textSecondary, lineHeight: 1.65 }}>
            {tr("归档仅停止所有成员同步该任务房，历史消息和产物保留，可随时恢复；删除会永久移除任务房及其任务文件，不可恢复。")}
          </div>
          <div style={{ color: t.textSecondary, lineHeight: 1.65, fontSize: 11.5 }}>
            {tr("已完成任务的任务房在长期闲置后会被 Controller 自动归档（默认 15 天，可由管理员调整或关闭），归档后可在本列表恢复。")}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 600 }}>
              {tr("已归档任务房")}
              {rooms ? `（${rooms.length}）` : ""}
            </span>
            <div style={{ flex: 1 }} />
            <antd.Button size="small" loading={loading} onClick={() => void load()}>
              {tr("刷新")}
            </antd.Button>
            <antd.Button size="small" onClick={onClose}>
              {tr("关闭")}
            </antd.Button>
          </div>
          {loading && rooms === null ? (
            <div role="status">{tr("正在加载归档任务房…")}</div>
          ) : error ? (
            <div
              role="alert"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                color: t.fail,
              }}
            >
              <span>{error}</span>
              <antd.Button size="small" onClick={() => void load()}>
                {tr("重试")}
              </antd.Button>
            </div>
          ) : rooms && rooms.length === 0 ? (
            <div style={{ color: t.textSecondary }}>{tr("没有归档任务房")}</div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {(rooms || []).map((room) => {
                const label = roomLabel(room);
                return (
                  <div
                    key={room.roomId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      border: `1px solid ${t.border}`,
                      borderRadius: 8,
                      padding: "8px 10px",
                    }}
                  >
                    <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: 13,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={label}
                      >
                        {label}
                      </div>
                      <div style={{ fontSize: 11.5, color: t.textSecondary }}>
                        {room.teamName ? `${room.teamName} · ` : ""}
                        {room.memberCount} {tr("人")} · {tr("已归档")}
                      </div>
                    </div>
                    {room.canArchive ? (
                      <antd.Button
                        size="small"
                        disabled={!!busy}
                        loading={busy === `${room.roomId}:unarchive`}
                        onClick={() => void run(room, "unarchive")}
                      >
                        {tr("恢复")}
                      </antd.Button>
                    ) : null}
                    {room.canDelete ? (
                      <antd.Button
                        size="small"
                        danger
                        disabled={!!busy}
                        loading={busy === `${room.roomId}:delete`}
                        onClick={() => setConfirmRoom(room)}
                      >
                        {tr("删除")}
                      </antd.Button>
                    ) : null}
                    {!room.canArchive && !room.canDelete ? (
                      <span style={{ fontSize: 11.5, color: t.textSecondary }}>
                        {tr("只读")}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          {notice ? (
            <div role="status" style={{ color: t.ok, fontSize: 12 }}>
              {notice}
            </div>
          ) : null}
          {actionError ? (
            <div role="alert" style={{ color: t.fail, fontSize: 12 }}>
              {actionError}
            </div>
          ) : null}
          <div style={{ fontSize: 11.5, color: t.textSecondary }}>
            {tr("归档 ≠ 删除：归档可恢复，删除不可恢复。")}
          </div>
        </div>
      </antd.Modal>
      <antd.Modal
        open={confirmRoom !== null}
        title={
          confirmRoom
            ? tr("永久删除任务房「{name}」？", { name: roomLabel(confirmRoom) })
            : ""
        }
        okText={tr("永久删除")}
        cancelText={tr("取消")}
        okButtonProps={{ danger: true, disabled: !!busy }}
        confirmLoading={deleteBusy}
        onOk={() => {
          if (confirmRoom) void run(confirmRoom, "delete");
        }}
        onCancel={() => {
          if (!busy) setConfirmRoom(null);
        }}
      >
        <div style={{ fontSize: 12.5, lineHeight: 1.7 }}>
          {tr("删除后任务房及其任务文件将永久移除，不可恢复；来源会话不受影响。")}
        </div>
      </antd.Modal>
    </>
  );
}

/** 房间详情 Drawer 的「任务房归档」区：非任务房 / 旧 Controller → 不渲染。 */
export function TaskRoomArchiveSection(props: {
  roomId: string;
  roomName?: string;
  /** 动作成功后通知父级（归档/删除会关闭当前房间并刷新列表；取消归档刷新列表）。 */
  onChanged?: (action: TaskRoomArchiveAction) => void;
}) {
  const { roomId, roomName, onChanged } = props;
  const tr = useT();
  const t = useThemeColors();
  const [status, setStatus] = React.useState<TaskRoomArchiveStatus | null>(null);
  const [busy, setBusy] = React.useState<"" | TaskRoomArchiveAction>("");
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [confirm, setConfirm] = React.useState<"archive" | "delete" | null>(null);
  const seqRef = React.useRef(0);

  const load = React.useCallback(async () => {
    const seq = ++seqRef.current;
    if (!TASK_ROOM_ID_RE.test(roomId)) {
      setStatus(null);
      return;
    }
    try {
      const next = await fetchTaskRoomArchiveStatus(roomId);
      if (seq === seqRef.current) setStatus(next);
    } catch {
      // 状态读取失败 fail-closed：不显示归档入口（不误导为非任务房/可操作）。
      if (seq === seqRef.current) setStatus(null);
    }
  }, [roomId]);

  React.useEffect(() => {
    seqRef.current += 1;
    setStatus(null);
    setBusy("");
    setError("");
    setNotice("");
    setConfirm(null);
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const run = async (action: TaskRoomArchiveAction) => {
    if (busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    setConfirm(null);
    try {
      const result = await runTaskRoomArchiveMutation({
        action,
        target: undefined,
        tr,
        mutate: (act) => mutateTaskRoom(roomId, act),
        noticeFor: (act, confirmed) => {
          if (!confirmed) {
            return tr("操作已提交，但未能确认状态，请刷新后查看。");
          }
          if (act === "archive") return tr("已提交归档，房间将不再同步");
          if (act === "unarchive") return tr("已取消归档，房间将重新出现");
          return tr("已提交删除，任务房及其文件将永久移除");
        },
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setNotice(result.notice);
      await load();
      onChanged?.(action);
    } catch (e) {
      setError(taskRoomArchiveError(e, tr));
    } finally {
      setBusy("");
    }
  };

  if (!status || !status.isTaskRoom) return null;
  const label = roomName || roomId;
  const archived = status.archived;
  const deleteBusy = confirm === "delete" && busy === "delete";
  return (
    <div
      aria-label={tr("任务房归档")}
      style={{
        display: "grid",
        gap: 8,
        border: `1px solid ${t.border}`,
        borderRadius: 8,
        padding: "10px 12px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 700 }}>
          {tr("任务房归档")}
        </span>
        <antd.Tag color={archived ? "default" : "blue"} style={{ margin: 0 }}>
          {archived ? tr("已归档") : tr("未归档")}
        </antd.Tag>
      </div>
      <div style={{ fontSize: 12, color: t.textSecondary, lineHeight: 1.65 }}>
        {tr("归档后所有成员将停止同步该任务房；历史消息和产物保留，可随时在「已归档任务房」恢复。")}
      </div>
      <div style={{ fontSize: 11.5, color: t.textSecondary }}>
        {tr("归档 ≠ 删除：归档可恢复，删除不可恢复。")}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {status.canArchive && !archived ? (
          <antd.Button
            size="small"
            loading={busy === "archive"}
            disabled={busy !== ""}
            onClick={() => setConfirm("archive")}
          >
            {tr("归档")}
          </antd.Button>
        ) : null}
        {status.canArchive && archived ? (
          <antd.Button
            size="small"
            loading={busy === "unarchive"}
            disabled={busy !== ""}
            onClick={() => void run("unarchive")}
          >
            {tr("取消归档")}
          </antd.Button>
        ) : null}
        {archived && status.canDelete ? (
          <antd.Button
            size="small"
            danger
            loading={busy === "delete"}
            disabled={busy !== ""}
            onClick={() => setConfirm("delete")}
          >
            {tr("删除任务房")}
          </antd.Button>
        ) : null}
        {!status.canArchive && !status.canDelete ? (
          <span style={{ fontSize: 11.5, color: t.textSecondary }}>
            {tr("当前身份无权归档或删除该任务房。")}
          </span>
        ) : null}
      </div>
      {notice ? (
        <div role="status" style={{ fontSize: 12, color: t.ok }}>
          {notice}
        </div>
      ) : null}
      {error ? (
        <div role="alert" style={{ fontSize: 12, color: t.fail }}>
          {error}
        </div>
      ) : null}
      <antd.Modal
        open={confirm !== null}
        title={
          confirm === "archive"
            ? tr("归档任务房「{name}」？", { name: label })
            : tr("永久删除任务房「{name}」？", { name: label })
        }
        okText={confirm === "archive" ? tr("确认归档") : tr("永久删除")}
        cancelText={tr("取消")}
        okButtonProps={{
          danger: confirm === "delete",
          disabled: busy !== "",
        }}
        confirmLoading={confirm === "archive" ? busy === "archive" : deleteBusy}
        onOk={() => {
          if (confirm) void run(confirm);
        }}
        onCancel={() => {
          if (!busy) setConfirm(null);
        }}
      >
        <div style={{ fontSize: 12.5, lineHeight: 1.7 }}>
          {confirm === "archive"
            ? tr("归档后所有成员将停止同步该任务房；历史消息和产物保留，可随时在「已归档任务房」恢复。")
            : tr("删除后任务房及其任务文件将永久移除，不可恢复；来源会话不受影响。")}
        </div>
      </antd.Modal>
    </div>
  );
}
