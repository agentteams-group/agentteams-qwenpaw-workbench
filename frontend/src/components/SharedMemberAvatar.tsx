// 房间成员头像（成员面板 / 标题栏成员条）：Team/Leader/Worker/Manager 优先
// 共享存储头像，未设置回落 Matrix 成员头像，再回落首字母——与消息头像同一
// 口径（9.556/9.557/9.562）。回退解析统一走 useMemberAvatarSrc（审计 P1-2）。
import type * as ReactNS from "react";

import { MxcAvatar } from "../MxcAvatar";
import { useMemberAvatarSrc } from "../useWorkerAvatar";

const host = window.QwenPaw.host;
const React = host.React;

export default function SharedMemberAvatar(props: {
  name: string;
  avatarUrl?: string;
  teamName?: string;
  /** 团队头像未设置时回退 Leader 的共享 Worker 头像。 */
  teamLeaderWorkerName?: string;
  workerName?: string;
  managerName?: string;
  size: number;
  style?: ReactNS.CSSProperties;
  children?: ReactNS.ReactNode;
}) {
  const src = useMemberAvatarSrc({
    teamName: props.teamName,
    teamLeaderWorkerName: props.teamLeaderWorkerName,
    workerName: props.workerName,
    managerName: props.managerName,
    avatarUrl: props.avatarUrl,
  });
  return (
    <MxcAvatar
      url={src}
      size={props.size}
      style={props.style}
    >
      {props.children}
    </MxcAvatar>
  );
}
