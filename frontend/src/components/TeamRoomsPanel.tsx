// 项目页左栏 col2「未选择项目」态（beta9.28）。
//
// 用户报告：不选择项目时左栏直接摊开全部房间（Group chat 20 / DMs 6），
// 群/DM 没有分类也没有归属——房间列表的语义是「项目→房间」，不是「全量房间」。
// 本组件因此只渲染**能归属到团队**的团队级房间（项目归属房间留给「选中项目」），
// 并用 lib/roomAttribution 把来源未知（项目/团队都归不上）的房间过滤掉。
// 邀请区保留：TeamOverview embedded 退役后，邀请接受/拒绝仍需入口。
//
// 未选择项目时的允许形态（用户要求）：中性提示 或 团队级房间——本组件
// 两者按数据共存：有团队级房间 → 分组列表；没有 → 中性空态。

import type * as ReactNS from "react";

import {
  type InviteRoom,
  type TeamRoom,
  type WorkflowEvent,
  type WorkerTreeTeam,
} from "../api";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { InviteSection } from "./TeamOverviewInvite";
import { ArchivedTaskRoomsDialog } from "./TaskRoomArchive";
import { CheckIcon, MessageIcon } from "./icons";
import {
  attributeRooms,
  buildProjectRoomIndex,
  buildTeamRoomIndex,
  filterAttributableRooms,
  groupTeamLevelRooms,
  splitInvites,
  type AttributedRoom,
} from "../lib/roomAttribution";
import { roomDisplayName } from "../lib/projectRooms";
import { useRoomJoin } from "./useRoomJoin";
import { FAV_KEY, COLLAPSE_KEY } from "./TeamOverviewShared";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;
const ReloadIcon =
  ((host.antdIcons || {}) as Record<string, ReactNS.FC<{ size?: number }>>)
    .ReloadOutlined || (() => null);

function fmtRoomTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const now = new Date();
  const hm =
    String(d.getHours()).padStart(2, "0") +
    ":" +
    String(d.getMinutes()).padStart(2, "0");
  return d.toDateString() === now.toDateString()
    ? hm
    : d.getMonth() + 1 + "/" + d.getDate() + " " + hm;
}

export interface TeamRoomsPanelProps {
  /** 全量已加入房间（正源 = agentteams-matrix /rooms，本组件负责归属过滤）。 */
  rooms: TeamRoom[];
  /** 项目快照（项目↔房间权威归属索引）。 */
  projects: WorkflowEvent[];
  /** 团队结构（团队↔房间/Worker MXID 归属索引）。 */
  teams: WorkerTreeTeam[];
  invites?: InviteRoom[];
  loading?: boolean;
  /** 房间 room_id → attention 待决策条数（房间行琥珀徽章；deployed=false 不传）。 */
  attentionPendingByRoom?: Record<string, number>;
  /** 一键全部已读（沿用 main beta2 TeamOverview 能力；未传=不显示按钮）。 */
  onMarkAllRead?: () => void;
  markingAllRead?: boolean;
  /** 归档/恢复/删除任务房后强制刷新房间列表（绕过 /teams/sync 60s 缓存）。 */
  onRoomsRefreshForce?: () => void;
  /** 语音导航（#425）：已归档任务房对话框一次性打开信号（+1 即开）。 */
  archivedRoomsSignal?: number;
  onOpenRoom: (roomId: string) => void;
  onJoinRoom: (roomId: string) => Promise<void>;
  onInviteSettled?: () => void;
  /** 手动刷新房间列表（TeamOverview embedded 退役后保留刷新入口）。 */
  onRefresh?: () => void;
}

export function TeamRoomsPanel(props: TeamRoomsPanelProps) {
  const {
    rooms,
    projects,
    teams,
    invites,
    loading,
    attentionPendingByRoom,
    onMarkAllRead,
    markingAllRead,
    onRoomsRefreshForce,
    archivedRoomsSignal,
    onOpenRoom,
    onJoinRoom,
    onInviteSettled,
    onRefresh,
  } = props;
  const t = useThemeColors();
  const tr = useT();
  const join = useRoomJoin(onJoinRoom);
  // 已归档任务房对话框（AgentTeams 1.3.1 /task-rooms/archived；归档后任务房
  // 从 Matrix sync 消失，这里找回/恢复/永久删除）。打开才拉取。
  const [archivedOpen, setArchivedOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  // 本地排序（9.576）：recent=最近活动，name=房间名。
  const [sortMode, setSortMode] = React.useState<"recent" | "name" | "unread">("recent");
  // 类别筛选（9.578）：all / project / task / source / dm。
  const [classFilter, setClassFilter] = React.useState<"all" | "project" | "task" | "source" | "dm">("all");
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  // 分组折叠（9.583）：本地持久化（COLLAPSE_KEY），默认展开。
  const [collapsedGroups, setCollapsedGroups] = React.useState<ReadonlySet<string>>(() => {
    try {
      const raw = window.localStorage.getItem(COLLAPSE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  });
  // 语音导航（#425）：父级「打开已归档任务房」信号 → 打开对话框。
  React.useEffect(() => {
    if (archivedRoomsSignal && archivedRoomsSignal > 0) setArchivedOpen(true);
  }, [archivedRoomsSignal]);

  const projectIndex = React.useMemo(
    () => buildProjectRoomIndex(projects),
    [projects],
  );
  const teamIndex = React.useMemo(() => buildTeamRoomIndex(teams), [teams]);
  const attributed = React.useMemo(
    () => attributeRooms(rooms, projectIndex, teamIndex),
    [rooms, projectIndex, teamIndex],
  );
  const attributable = React.useMemo(
    () => filterAttributableRooms(attributed),
    [attributed],
  );
  // 邀请只展示有归属的（已归属项目房间 / 初始团队群）；未归属隐藏并计数
  // （用户硬规则：没有归属的邀请不得出现）。索引与房间列表同一套权威源。
  const inviteSplit = React.useMemo(
    () => splitInvites(invites || [], projectIndex, teamIndex),
    [invites, projectIndex, teamIndex],
  );
  const filteredCount = attributed.length - attributable.length;
  const groups = React.useMemo(() => {
    const out = groupTeamLevelRooms(attributable).map((g) => ({
      ...g,
      rooms: [...g.rooms].sort((a, b) =>
        sortMode === "name"
          ? a.room.name.localeCompare(b.room.name)
          : sortMode === "unread"
            ? (b.room.unread || 0) - (a.room.unread || 0) ||
              (b.room.last_ts || 0) - (a.room.last_ts || 0) ||
              a.room.name.localeCompare(b.room.name)
            : (b.room.last_ts || 0) - (a.room.last_ts || 0) ||
              a.room.name.localeCompare(b.room.name),
      ),
    }));
    return out;
  }, [attributable, sortMode]);
  const total = groups.reduce((n, g) => n + g.rooms.length, 0);
  // 房间收藏（9.577）：本地持久化（FAV_KEY），收藏组置顶。
  const [favorites, setFavorites] = React.useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(FAV_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const toggleFavorite = React.useCallback((roomId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(roomId) ? prev.filter((x) => x !== roomId) : [...prev, roomId];
      try { window.localStorage.setItem(FAV_KEY, JSON.stringify(next)); } catch { /* 忽略 */ }
      return next;
    });
  }, []);
  const favoriteSet = React.useMemo(() => new Set(favorites), [favorites]);
  const favoriteGroups = React.useMemo(() => {
    if (favorites.length === 0) return [];
    const favRooms = attributable.filter((r) => favoriteSet.has(r.room.room_id));
    return favRooms.length > 0 ? [{ teamName: tr("收藏"), rooms: favRooms }] : [];
  }, [attributable, favoriteSet, favorites.length, tr]);
  // 房间卡搜索（9.573）：按房间名/归属团队过滤，空组不渲染。
  const searchNeedle = searchQuery.trim().toLowerCase();
  const visibleGroups = React.useMemo(() => {
    const byClass = (g: (typeof groups)[number]) =>
      classFilter === "all" ? g : { ...g, rooms: g.rooms.filter((r) => r.className === classFilter) };
    const byUnread = (g: (typeof groups)[number]) =>
      unreadOnly ? { ...g, rooms: g.rooms.filter((r) => (r.room.unread || 0) > 0) } : g;
    const filtered = groups.map(byClass).map(byUnread).filter((g) => g.rooms.length > 0);
    if (!searchNeedle)
      return [...favoriteGroups.map(byUnread).filter((g) => g.rooms.length > 0), ...filtered];
    return filtered
      .map((g) => ({
        ...g,
        rooms: g.rooms.filter(
          (row) =>
            (row.room.name || "").toLowerCase().includes(searchNeedle) ||
            (row.teamName || "").toLowerCase().includes(searchNeedle),
        ),
      }))
      .filter((g) => g.rooms.length > 0);
  }, [groups, searchNeedle, favoriteGroups, classFilter, unreadOnly]);

  const unreadRoomCount = React.useMemo(
    () => attributable.filter((r) => (r.room.unread || 0) > 0).length,
    [attributable],
  );

  const classLabel = (row: AttributedRoom): string => {
    if (row.className === "project") return tr("项目群");
    if (row.className === "task") return tr("任务房");
    if (row.className === "source") return tr("来源房");
    if (row.className === "dm") return tr("DM（私聊）");
    // 非项目归属的多人会话 = 群 DM（用户要求的「DM(群 or 私聊)」口径）。
    // 注意不要用键「群」：kanban 域把它翻成 rooms（项目行房间数徽标在用）。
    return tr("DM（群）");
  };
  const classColor = (row: AttributedRoom): string => {
    if (row.className === "project") return "blue";
    if (row.className === "task") return "cyan";
    if (row.className === "source") return "geekblue";
    if (row.className === "dm") return "magenta";
    return "default";
  };

  const header = (
    <div
      style={{
        padding: "10px 10px 6px",
        flexShrink: 0,
        borderBottom: `1px solid ${t.border}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: t.text, flex: 1, minWidth: 0 }}>
          {tr("团队级房间（{n}）", { n: total })}
        </div>
        {onRefresh ? (
          <antd.Button
            type="text"
            size="small"
            title={tr("刷新")}
            aria-label={tr("刷新")}
            style={{ padding: "0 2px", height: 18, fontSize: 10.5, flexShrink: 0 }}
            onClick={onRefresh}
          >
            <ReloadIcon size={11} />
          </antd.Button>
        ) : null}
        {onMarkAllRead ? (
          <antd.Button
            type="text"
            size="small"
            disabled={unreadRoomCount === 0}
            loading={markingAllRead}
            onClick={() => onMarkAllRead()}
            title={tr("一键全部已读（m.read + m.fully_read 双写，清 Element 侧未读）")}
            style={{ padding: "0 4px", height: 22, fontSize: 11, flexShrink: 0 }}
          >
            <CheckIcon size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
            {unreadRoomCount > 0
              ? tr("全部已读（{n}）", { n: unreadRoomCount })
              : tr("全部已读")}
          </antd.Button>
        ) : null}
        <antd.Button
          size="small"
          onClick={() => setArchivedOpen(true)}
          style={{ padding: "0 6px", height: 22, fontSize: 11, flexShrink: 0 }}
        >
          {tr("已归档任务房")}
        </antd.Button>
      </div>
      <div style={{ fontSize: 10.5, color: t.textSecondary, marginTop: 2, lineHeight: 1.5 }}>
        {tr("未选择项目——先选择左侧项目查看该项目房间（项目群 / 任务房 / 源房 / DM）")}
      </div>
    </div>
  );

  const inviteEl =
    inviteSplit.visible.length > 0 || inviteSplit.hidden.length > 0 ? (
      <div style={{ flexShrink: 0, padding: "6px 6px 0" }}>
        {inviteSplit.visible.length > 0 ? (
          <InviteSection
            invites={inviteSplit.visible}
            onSettled={onInviteSettled}
          />
        ) : null}
        {inviteSplit.hidden.length > 0 ? (
          <div
            style={{
              fontSize: 10,
              color: t.textSecondary,
              padding: "4px 6px 0",
              lineHeight: 1.5,
            }}
          >
            {tr("已隐藏 {n} 条未归属房间的邀请", { n: inviteSplit.hidden.length })}
          </div>
        ) : null}
      </div>
    ) : null;

  const body =
    loading && rooms.length === 0 ? (
      <div style={{ padding: 10, display: "flex", justifyContent: "center" }}>
        <antd.Spin size="small" />
      </div>
    ) : searchNeedle && visibleGroups.length === 0 ? (
      <div style={{ padding: "20px 12px", textAlign: "center" }}>
        <antd.Empty
          image={antd.Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span style={{ fontSize: 12, color: t.textSecondary }}>
              {tr("没有匹配「{q}」的房间", { q: searchQuery.trim() })}
            </span>
          }
          style={{ margin: 0 }}
        />
      </div>
    ) : groups.length === 0 ? (
      <div style={{ padding: "20px 12px", textAlign: "center" }}>
        <antd.Empty
          image={antd.Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span style={{ fontSize: 12, color: t.textSecondary }}>
              {tr("暂无团队级房间——选择左侧项目查看该项目房间")}
            </span>
          }
          style={{ margin: 0 }}
        />
      </div>
    ) : (
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "4px 6px 8px" }}>
        {visibleGroups.map((g) => {
          const isCollapsed = collapsedGroups.has(g.teamName);
          return (
          <div key={g.teamName} style={{ marginBottom: 8 }}>
            <div
              onClick={() =>
                setCollapsedGroups((prev) => {
                  const next = new Set(prev);
                  if (next.has(g.teamName)) next.delete(g.teamName);
                  else next.add(g.teamName);
                  try { window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next])); } catch { /* 忽略 */ }
                  return next;
                })
              }
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                padding: "4px 6px 4px",
                cursor: "pointer",
                userSelect: "none",
              }}
            >
              <span style={{ fontSize: 10, color: t.textSecondary, flexShrink: 0 }}>
                {isCollapsed ? "▸" : "▾"}
              </span>
              <span style={{ fontSize: 11, fontWeight: 700, color: t.textSecondary }}>
                {tr("团队：{team}", { team: g.teamName })}
              </span>
              <span style={{ fontSize: 10.5, color: t.textSecondary }}>
                ({g.rooms.length})
              </span>
            </div>
            {!isCollapsed &&
            g.rooms.map((row) => {
              const joinErr = join.errors[row.room.room_id];
              const displayName = roomDisplayName(row.className, row.room.name) || row.room.name;
              return (
                <div
                  key={row.room.room_id}
                  onClick={() => onOpenRoom(row.room.room_id)}
                  title={displayName}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "5px 6px",
                    borderRadius: 6,
                    cursor: "pointer",
                  }}
                >
                  <antd.Tag
                    color={classColor(row)}
                    style={{ marginRight: 0, fontSize: 10, lineHeight: "15px", flexShrink: 0 }}
                  >
                    {classLabel(row)}
                  </antd.Tag>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        display: "block",
                        fontSize: 12.5,
                        lineHeight: "17px",
                        color: t.text,
                        overflowWrap: "anywhere",
                        wordBreak: "break-word",
                      }}
                    >
                      {displayName}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        color: t.textSecondary,
                        overflowWrap: "anywhere",
                      }}
                    >
                      {tr("归属：{team}", { team: row.teamName || "" })}
                    </div>
                    {joinErr ? (
                      <div style={{ fontSize: 10, color: "#f5222d" }}>
                        {tr("加入失败：{e}", { e: joinErr })}
                      </div>
                    ) : null}
                  </div>
                  {row.room.unread && row.room.unread > 0 ? (
                    <antd.Badge count={row.room.unread} size="small" style={{ flexShrink: 0 }} />
                  ) : (
                    <span style={{ fontSize: 10.5, color: t.textSecondary, flexShrink: 0 }}>
                      {fmtRoomTime(row.room.last_ts)}
                    </span>
                  )}
                  {attentionPendingByRoom?.[row.room.room_id] ? (
                    <span
                      title={tr("待决策")}
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: "#d48806",
                        flexShrink: 0,
                      }}
                    >
                      {tr("待决策 {n}", { n: attentionPendingByRoom[row.room.room_id] })}
                    </span>
                  ) : null}
                  <span
                    role="button"
                    aria-label={tr("收藏")}
                    title={tr("收藏")}
                    onClick={(e) => { e.stopPropagation(); toggleFavorite(row.room.room_id); }}
                    style={{ color: favoriteSet.has(row.room.room_id) ? "#faad14" : t.textSecondary, fontSize: 13, flexShrink: 0, cursor: "pointer" }}
                  >
                    {favoriteSet.has(row.room.room_id) ? "★" : "☆"}
                  </span>
                  <MessageIcon size={11} style={{ color: t.textSecondary, flexShrink: 0 }} />
                </div>
              );
            })}
          </div>
          );
        })}
      </div>
    );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {header}
      <div style={{ flexShrink: 0, padding: "6px 6px 0", display: "flex", gap: 6 }}>
        <antd.Input
          size="small"
          allowClear
          value={searchQuery}
          onChange={(e: ReactNS.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
          onKeyDown={(e: ReactNS.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === "Escape") {
              setSearchQuery("");
              return;
            }
            if (e.key !== "Enter") return;
            const first = visibleGroups[0]?.rooms[0];
            if (first) onOpenRoom(first.room.room_id);
          }}
          placeholder={tr("搜索房间")}
          style={{ fontSize: 12, flex: 1, minWidth: 0 }}
        />
        <antd.Select
          size="small"
          value={classFilter}
          onChange={(v: "all" | "project" | "task" | "source" | "dm") => setClassFilter(v)}
          style={{ width: 104, flexShrink: 0, fontSize: 12 }}
          options={[
            { value: "all", label: tr("全部") },
            { value: "project", label: tr("项目群") },
            { value: "task", label: tr("任务房") },
            { value: "source", label: tr("来源房") },
            { value: "dm", label: tr("DM") },
          ]}
        />
        <antd.Select
          size="small"
          value={sortMode}
          onChange={(v: "recent" | "name" | "unread") => setSortMode(v)}
          style={{ width: 96, flexShrink: 0, fontSize: 12 }}
          options={[
            { value: "recent", label: tr("最近活动") },
            { value: "name", label: tr("名称") },
            { value: "unread", label: tr("未读优先") },
          ]}
        />
        <antd.Checkbox
          checked={unreadOnly}
          onChange={(e: { target: { checked: boolean } }) => setUnreadOnly(e.target.checked)}
          style={{ flexShrink: 0, fontSize: 12, whiteSpace: "nowrap" }}
        >
          {tr("只看未读")}
        </antd.Checkbox>
      </div>
      {inviteEl}
      {body}
      <div
        style={{
          flexShrink: 0,
          borderTop: `1px solid ${t.border}`,
          padding: "5px 10px",
          fontSize: 10,
          color: t.textSecondary,
          lineHeight: 1.5,
        }}
      >
        {tr("按项目/团队归属过滤：未归属房间不展示")}
        {filteredCount > 0 ? ` · ${tr("已隐藏 {n} 个来源未知房间", { n: filteredCount })}` : ""}
      </div>
      <ArchivedTaskRoomsDialog
        open={archivedOpen}
        onClose={() => setArchivedOpen(false)}
        onChanged={() => (onRoomsRefreshForce ?? onRefresh)?.()}
      />
    </div>
  );
}
