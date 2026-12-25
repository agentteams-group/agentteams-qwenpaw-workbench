// ChatSwitcher.tsx — 聊天页头部团队/房间切换（R15）。
//
// 数据全部复用父级既有列表（rooms=/teams/sync、teams=/teams/structure），
// 零新请求；选中团队写 localStorage（房间选中沿用 ui-state-v2.roomId）。
// 桌面=两个内联 Select；窄屏折叠成一个按钮 + Popover（不占头部第二行）。

import type { TeamRoom, WorkerTreeTeam } from "../api";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import {
  notifyTeamAvatarChanged,
  useSharedTeamAvatar,
  useSharedWorkerAvatar,
} from "../useWorkerAvatar";
import WorkerAvatarEditor from "../manage/WorkerAvatarEditor";
import { PictureIcon } from "./icons";
import {
  buildRoomGroups,
  readTeamPref,
  teamNameForRoom,
  writeTeamPref,
} from "../lib/chatSwitcher";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

/** 团队头像（Controller 共享存储）；未设置回退 Leader 的 Worker 头像，再回落团队名首字母。 */
function TeamAvatar({ name, leaderName }: { name: string; leaderName?: string }) {
  const t = useThemeColors();
  const shared = useSharedTeamAvatar(name);
  const leader = useSharedWorkerAvatar(leaderName);
  const src = shared || leader;
  return (
    <span
      aria-hidden="true"
      style={{
        width: 18,
        height: 18,
        borderRadius: 9,
        background: t.accentBg,
        color: t.text,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 9,
        fontWeight: 700,
        flexShrink: 0,
        overflow: "hidden",
      }}
    >
      {src ? (
        <img
          src={src}
          alt=""
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        (name || "?").slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

export interface ChatSwitcherProps {
  rooms: TeamRoom[];
  teams: WorkerTreeTeam[];
  /** 当前打开的房间（标题栏所属）。 */
  activeRoom: TeamRoom;
  /** 打开房间（父级 openRoom；同时落 ui-state 持久化）。 */
  onSwitchRoom: (roomId: string) => void;
  /** 窄屏紧凑头：折叠为按钮 + Popover。 */
  narrow?: boolean;
  /** L1 admin 或 L2 human：当前团队显示「更换团队头像」入口（Controller 仍按团队归属校验）。 */
  canEditTeamAvatars?: boolean;
}

export function ChatSwitcher(props: ChatSwitcherProps) {
  const { rooms, teams, activeRoom, onSwitchRoom, narrow, canEditTeamAvatars } = props;
  const tr = useT();
  const t = useThemeColors();
  const [open, setOpen] = React.useState(false);
  const [avatarTeam, setAvatarTeam] = React.useState<string | null>(null);
  // 当前房间所属团队优先；房间不属于任何团队时回退上次持久化的选择。
  const [teamPref, setTeamPref] = React.useState<string>(() => readTeamPref());
  const currentTeam =
    teamNameForRoom(teams, activeRoom.room_id) || teamPref || "";
  const currentTeamInfo = React.useMemo(
    () => teams.find((tm) => tm.team_name === currentTeam) || null,
    [teams, currentTeam],
  );
  // 团队头像未设置时回退该团队 Leader 的共享 Worker 头像（与 Manage 同口径）。
  const leaderNameByTeam = React.useMemo(() => {
    const map: Record<string, string> = {};
    for (const tm of teams) {
      const leader = (tm.workers || []).find((w) => w.role === "leader");
      if (leader?.worker_name) map[tm.team_name] = leader.worker_name;
    }
    return map;
  }, [teams]);
  const teamOptions = React.useMemo(
    () => [
      { value: "", label: tr("全部团队") },
      ...teams.map((tm) => ({
        value: tm.team_name,
        label: (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <TeamAvatar name={tm.team_name} leaderName={leaderNameByTeam[tm.team_name]} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {tm.team_name}
            </span>
          </span>
        ),
        disabled: !tm.room_id || !rooms.some((r) => r.room_id === tm.room_id),
      })),
    ],
    [teams, rooms, tr, leaderNameByTeam],
  );
  const roomGroups = React.useMemo(
    () =>
      buildRoomGroups(rooms, teams).map((g) => ({
        label: g.key.startsWith("team:") ? g.label : tr(g.label),
        options: g.rooms,
      })),
    [rooms, teams, tr],
  );
  const pickTeam = React.useCallback(
    (value: string) => {
      setTeamPref(value);
      writeTeamPref(value);
      const hit = teams.find((tm) => tm.team_name === value);
      if (hit?.room_id && rooms.some((r) => r.room_id === hit.room_id)) {
        onSwitchRoom(hit.room_id);
      }
      setOpen(false);
    },
    [teams, rooms, onSwitchRoom],
  );
  const pickRoom = React.useCallback(
    (roomId: string) => {
      if (roomId && roomId !== activeRoom.room_id) onSwitchRoom(roomId);
      setOpen(false);
    },
    [activeRoom.room_id, onSwitchRoom],
  );
  if (rooms.length === 0) return null;

  const selects = (
    <div
      style={{
        display: narrow ? "grid" : "inline-flex",
        gap: 6,
        alignItems: "center",
        width: narrow ? 240 : undefined,
      }}
    >
      {teams.length > 0 ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            width: narrow ? "100%" : undefined,
          }}
        >
          <antd.Select
            size="small"
            value={currentTeam}
            options={teamOptions}
            onChange={pickTeam}
            aria-label={tr("团队切换")}
            title={tr("团队切换")}
            style={{ width: narrow ? "100%" : 148, flex: narrow ? 1 : undefined }}
          />
          {canEditTeamAvatars && currentTeamInfo ? (
            <button
              type="button"
              title={tr("更换团队头像")}
              aria-label={tr("更换团队头像")}
              data-testid={"chat-team-avatar-edit-" + currentTeamInfo.team_name}
              onClick={() => setAvatarTeam(currentTeamInfo.team_name)}
              style={{
                width: 24,
                height: 24,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                border: "none",
                background: "transparent",
                color: t.textSecondary,
                borderRadius: 6,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <PictureIcon size={12} />
            </button>
          ) : null}
        </div>
      ) : null}
      <antd.Select
        size="small"
        showSearch
        optionFilterProp="label"
        value={activeRoom.room_id}
        options={roomGroups}
        onChange={pickRoom}
        aria-label={tr("房间切换")}
        title={tr("房间切换")}
        style={{ width: narrow ? "100%" : 168 }}
      />
    </div>
  );

  const editor = avatarTeam ? (
    <WorkerAvatarEditor
      key={avatarTeam}
      teamName={avatarTeam}
      displayName={avatarTeam}
      onClose={() => setAvatarTeam(null)}
      onSaved={() => notifyTeamAvatarChanged(avatarTeam)}
    />
  ) : null;
  if (narrow) {
    return (
      <>
        <antd.Popover
          trigger="click"
          open={open}
          onOpenChange={setOpen}
          placement="bottomRight"
          content={selects}
        >
          <antd.Button
            size="small"
            type="text"
            aria-label={tr("切换团队/房间")}
            title={tr("切换团队/房间")}
            style={{ flexShrink: 0 }}
          >
            ⇄
          </antd.Button>
        </antd.Popover>
        {editor}
      </>
    );
  }
  return (
    <>
      <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        {selects}
      </span>
      {editor}
    </>
  );
}
