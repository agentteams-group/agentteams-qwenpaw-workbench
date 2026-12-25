# -*- coding: utf-8 -*-
"""任务房归档域（AgentTeams 1.3.1 ``/task-rooms/*``）——归档列表 / 状态 / 动作。

背景（#427 / AT P1-8）：1.3.1 起任务房支持归档（默认 15 天自动归档），
归档后房间从所有成员的 Matrix sync 消失（历史消息与任务文件保留），
可在归档列表恢复或永久删除。工作台此前只读 joined rooms，归档后任务房
直接「消失」且无法恢复。

契约（``SC/AgentTeams`` tag ``v1.3.1`` = ``96724b237``；
``internal/server/http.go:154-157`` + ``task_room_archive.go``）：
- ``GET  /api/v1/task-rooms/archived[?team=&team_admin=&human_member=]``
  → 200 ``{"rooms": [{room_id, name, joined_member_count, can_archive,
  can_delete, room_meta{teamName,taskId,roomKind,...}}]}``（调用方可见范围，
  Controller 已按当前身份过滤并回填 can_archive / can_delete）。
- ``GET  /api/v1/task-rooms/{roomId}/archive``
  → 200 ``{is_task_room, archived, can_archive, can_delete}``。
- ``POST /api/v1/task-rooms/{roomId}/archive|unarchive|delete``
  body 忽略（Matrix 侧收 ``{}``）；200 透传 Matrix 结果（delete →
  ``{deleted: true, failed_to_kick_users: [...]}``；archive/unarchive 仅
  保证 2xx，前端以状态回读确认）。

鉴权：全部走既有 Controller 凭据策略（``preferred_controller_token``：
matrix_l1 → Matrix 人类 token；否则显式 token > Matrix 兜底）。Controller
的 ``actorToken`` 在 caller 是 Matrix 用户时把该 bearer 原样转给 Matrix，
所以 L1/L2 人类身份与团队归属校验（``taskRoomRights``）按真实登录者生效；
删除还需房间已归档且无进行中任务/文件清理成功。

本模块只做薄代理 + 防御性归一化 + 可读错误码（前端按码映射文案）：
- 不依赖 ``GET /api/v1/tasks`` 列表（无 TaskForge 的 1.3.1 部署 503 属预期）。
- 不伪造权限：``can_archive`` / ``can_delete`` 只认 Controller 回传的 true。
- 旧 Controller（1.3.0，无该组路由）→ 404 ``task_room_archive_unsupported``，
  前端据此隐藏入口/提示升级（不当作普通失败）。
- 归档 ≠ 删除：归档可恢复；删除是永久移除任务房与绑定任务文件。
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlencode

from fastapi import APIRouter, HTTPException

from .. import config as config_mod
from ..router import TokenValidationError, _ctl_json, _resolve_controller_token

# Controller 的 room id 校验（task_room_archive.go load()）：
# 以 "!" 开头、长度 2..255；这里再排除空白/路径分隔符/查询分隔符（防注入）。
_ROOM_ID_RE = re.compile(r"^![^\s/?#\\]{1,254}$")
# 归档列表查询过滤键（Controller List() 白名单）。
_FILTER_KEYS = ("team", "team_admin", "human_member")
# 任务房生命周期动作（http.go:156 的 action 列表）。
_ACTIONS = ("archive", "unarchive", "delete")
# 过滤值长度上限（团队名 / Matrix 用户 id 均远小于此）。
_FILTER_MAX = 200


def _controller_token(cfg: Dict[str, Any]) -> str:
    """Controller 凭据（与 controller 透传同一策略；非法显式 token 回落 Matrix）。"""
    try:
        token, _source = _resolve_controller_token(cfg)
    except TokenValidationError:
        token = ""
    if token:
        return str(token).strip()
    return str(((cfg.get("matrix") or {}).get("access_token")) or "").strip()


def _room_id(value: str) -> str:
    room = (value or "").strip()
    if not _ROOM_ID_RE.match(room):
        raise HTTPException(status_code=400, detail="task_room_invalid")
    return room


def _normalize_room(entry: Any) -> Optional[Dict[str, Any]]:
    """归档房间条目归一化；缺有效 room_id → None（跳过，不伪造）。"""
    if not isinstance(entry, dict):
        return None
    room_id = entry.get("room_id")
    if not isinstance(room_id, str) or not _ROOM_ID_RE.match(room_id):
        return None
    name = entry.get("name")
    count = entry.get("joined_member_count")
    meta = entry.get("room_meta")
    normalized: Dict[str, Any] = {
        "room_id": room_id,
        "name": name.strip() if isinstance(name, str) and name.strip() else None,
        "joined_member_count": (
            count
            if isinstance(count, int) and not isinstance(count, bool) and count >= 0
            else 0
        ),
        "can_archive": entry.get("can_archive") is True,
        "can_delete": entry.get("can_delete") is True,
    }
    if isinstance(meta, dict):
        team = meta.get("teamName")
        task = meta.get("taskId")
        kind = meta.get("roomKind")
        normalized["room_meta"] = {
            "teamName": team if isinstance(team, str) and team.strip() else None,
            "taskId": task if isinstance(task, str) and task.strip() else None,
            "roomKind": kind if isinstance(kind, str) and kind.strip() else None,
        }
    else:
        normalized["room_meta"] = None
    return normalized


def _normalize_status(data: Any) -> Dict[str, bool]:
    """归档状态归一化（只认布尔 true，缺字段按 false —— fail-closed）。"""
    source = data if isinstance(data, dict) else {}
    return {
        "is_task_room": source.get("is_task_room") is True,
        "archived": source.get("archived") is True,
        "can_archive": source.get("can_archive") is True,
        "can_delete": source.get("can_delete") is True,
    }


def _upstream_code(data: Any) -> str:
    if isinstance(data, dict):
        for key in ("errcode", "code"):
            value = data.get(key)
            if isinstance(value, str) and value:
                return value
    return ""


def _error(status: int, data: Any, *, listing: bool = False) -> HTTPException:
    """Controller/Matrix 失败 → 稳定错误码（前端按码给可读文案）。"""
    code = _upstream_code(data)
    if status == 0:
        return HTTPException(502, "task_room_controller_unreachable")
    if status in (404, 405):
        # 列表 404 = 旧 Controller 无该组路由；状态/动作 404 且
        # errcode=M_NOT_FOUND = 房间不存在/已被删除。
        if not listing and code == "M_NOT_FOUND":
            return HTTPException(404, "task_room_not_found")
        return HTTPException(404, "task_room_archive_unsupported")
    if status == 400:
        return HTTPException(400, "task_room_invalid")
    if status == 401:
        return HTTPException(401, "task_room_unauthorized")
    if status == 403:
        return HTTPException(403, "task_room_forbidden")
    if status == 409:
        return HTTPException(409, "task_room_conflict")
    if status >= 500:
        return HTTPException(502, f"task_room_controller_error:{status}")
    return HTTPException(status, "task_room_failed")


def _room_path(room: str, suffix: str) -> str:
    return f"/api/v1/task-rooms/{quote(room, safe='')}/{suffix}"


def build_task_room_router() -> APIRouter:
    router = APIRouter()

    @router.get("/task-rooms/archived")
    async def archived_task_rooms(
        team: str = "",
        team_admin: str = "",
        human_member: str = "",
    ) -> Dict[str, Any]:
        """归档任务房列表（Controller 可见范围；过滤键 AND）。"""
        filters = {"team": team, "team_admin": team_admin, "human_member": human_member}
        clean: Dict[str, str] = {}
        for key in _FILTER_KEYS:
            value = (filters.get(key) or "").strip()
            if not value:
                continue
            if len(value) > _FILTER_MAX or any(ord(c) < 32 for c in value):
                raise HTTPException(status_code=400, detail="task_room_invalid")
            clean[key] = value
        cfg = config_mod.load_config()
        token = _controller_token(cfg)
        if not token:
            raise HTTPException(status_code=503, detail="task_room_controller_unavailable")
        path = "/api/v1/task-rooms/archived"
        if clean:
            path = f"{path}?{urlencode(clean)}"
        st, data, _text = await _ctl_json("GET", path, token)
        if st != 200:
            raise _error(st, data, listing=True)
        raw_rooms = data.get("rooms") if isinstance(data, dict) else None
        rooms: List[Dict[str, Any]] = []
        if isinstance(raw_rooms, list):
            for entry in raw_rooms:
                room = _normalize_room(entry)
                if room is not None:
                    rooms.append(room)
        return {"rooms": rooms}

    @router.get("/task-rooms/{room_id}/archive")
    async def task_room_archive_status(room_id: str) -> Dict[str, bool]:
        """单个任务房的归档状态与能力（非任务房 is_task_room=false）。"""
        room = _room_id(room_id)
        cfg = config_mod.load_config()
        token = _controller_token(cfg)
        if not token:
            raise HTTPException(status_code=503, detail="task_room_controller_unavailable")
        st, data, _text = await _ctl_json("GET", _room_path(room, "archive"), token)
        if st != 200:
            raise _error(st, data)
        return _normalize_status(data)

    @router.post("/task-rooms/{room_id}/{action}")
    async def task_room_action(room_id: str, action: str) -> Dict[str, Any]:
        """归档 / 取消归档 / 永久删除任务房（Controller 是唯一权限闸）。

        回执：2xx → ``{ok:true, action, room_id}``，并把 Controller 透传的
        Matrix 布尔结果（archived / deleted）原样带上（缺字段不伪造）。
        """
        if action not in _ACTIONS:
            raise HTTPException(status_code=404, detail="task_room_invalid")
        room = _room_id(room_id)
        cfg = config_mod.load_config()
        token = _controller_token(cfg)
        if not token:
            raise HTTPException(status_code=503, detail="task_room_controller_unavailable")
        st, data, _text = await _ctl_json("POST", _room_path(room, action), token, {})
        if not (200 <= st < 300):
            raise _error(st, data)
        body = data if isinstance(data, dict) else {}
        receipt: Dict[str, Any] = {"ok": True, "action": action, "room_id": room}
        if isinstance(body.get("archived"), bool):
            receipt["archived"] = body["archived"]
        if isinstance(body.get("deleted"), bool):
            receipt["deleted"] = body["deleted"]
        return receipt

    return router
