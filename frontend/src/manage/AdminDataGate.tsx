// AdminDataGate.tsx — L1 管理数据（admin: humans/teams/workers/managers）的
// 「加载中 / 加载失败可重试」占位（管理页各 L1 域共用）。
//
// 背景（2026-12-25 用户反馈）：管理页 L1 门控改由鉴权能力（auth）决定后，
// 鉴权到达与 admin 四端点数据到达之间有一个窗口（~1s，或瞬时失败后重试）。
// 此前 CrdSection/PeopleSection 在 `!(hasToken && admin)` 时一律显示「需要
// Controller 管理员 token（L1）」——已通过鉴权的 L1 会被误导成缺 token；
// TeamSettingsPane 则显示「管理数据未就绪」。
//
// 语义：
// - 非 L1（!hasToken）的「需要 L1」引导由调用方自己处理（本组件只管
//   hasToken=true 但 admin=null 的窗口）；
// - admin=null：adminLoading 或尚无失败（首探进行中）→ 加载中转圈；
//   adminFailCount>0 且非 loading → 失败 Alert + 「重试」（自动重试同时
//   在 WorkbenchPageData 里按 2s→3s→5s→8s→15s 进行）。
// - admin 到达 → 渲染 children（不改变调用方既有渲染结构）。

import type * as ReactNS from "react";

import { useThemeColors } from "../theme";
import type { ManageData } from "./types";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

export interface AdminDataGateData {
  admin: ManageData["admin"];
  adminLoading?: boolean;
  adminFailCount?: number;
  onRefreshAdmin?: (silent?: boolean, strong?: boolean) => void;
}

type GateProps = {
  data: AdminDataGateData;
  tr: (s: string, vars?: Record<string, string | number>) => string;
  t: ReturnType<typeof useThemeColors>;
};

/** 整块占位（Crd/People/TeamSettings 等整域）：加载中 / 失败可重试。 */
export default function AdminDataGate({
  data,
  tr,
  t,
  children,
}: GateProps & { children?: ReactNS.ReactNode }) {
  if (data.admin) return <>{children}</>;
  const failed = (data.adminFailCount ?? 0) > 0 && !data.adminLoading;
  if (!failed) {
    return (
      <div style={{ padding: 12 }}>
        <antd.Spin spinning>
          <div style={{ color: t.textSecondary, fontSize: 12, minWidth: 220 }}>
            {tr("管理数据加载中…")}
          </div>
        </antd.Spin>
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: 8, padding: 12 }}>
      <antd.Alert
        type="warning"
        showIcon
        message={tr("管理数据加载失败")}
        description={tr("管理数据加载失败，正在自动重试；也可点「重试」立即再试。")}
        action={
          <antd.Button
            size="small"
            onClick={() => void data.onRefreshAdmin?.()}
          >
            {tr("重试")}
          </antd.Button>
        }
      />
    </div>
  );
}

/** 紧凑横幅（团队管理域：团队列表仍可用，只提示 Manager / 独立 Worker /
 * 团队成员等 admin 侧数据稍后补上）——只对 L1 显示（L2 无 admin 数据是常态）。 */
export function AdminDataBanner({ data, tr, t }: GateProps) {
  if (data.admin) return null;
  const failed = (data.adminFailCount ?? 0) > 0 && !data.adminLoading;
  if (failed) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "4px 8px",
          fontSize: 11,
          color: t.textSecondary,
        }}
      >
        <span style={{ flex: 1, minWidth: 0 }}>{tr("管理数据加载失败")}</span>
        <antd.Button
          size="small"
          onClick={() => void data.onRefreshAdmin?.()}
        >
          {tr("重试")}
        </antd.Button>
      </div>
    );
  }
  return (
    <div
      style={{
        padding: "4px 8px",
        fontSize: 11,
        color: t.textSecondary,
      }}
    >
      {tr("管理数据加载中…")}
    </div>
  );
}

/** 供调用方直接渲染「团队管理」域的横幅（自带 L1 门控：!hasToken → null）；
 * 避免每处重复判断。 */
export function TeamAdminDataBanner({
  data,
  tr,
  t,
}: GateProps & { data: AdminDataGateData & { hasToken?: boolean } }) {
  if (!data.hasToken || data.admin) return null;
  return <AdminDataBanner data={data} tr={tr} t={t} />;
}
