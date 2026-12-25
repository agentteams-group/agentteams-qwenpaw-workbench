# -*- coding: utf-8 -*-
"""房间会话 Token 用量代理（Controller 1.3.1 / Dashboard #434）。

端点（挂在 ``/agentteams-proxy`` 前缀下，固定路径须在 catch-all 之前注册）：

- ``GET /chat/usage?room_id=!<room>``

上游：``GET {controller}/api/v1/chat/usage?room_id=``，凭据恒为当前
Matrix 用户 token（Controller 按 caller.MatrixUserID 校验已入房）。

响应契约（本 BFF 归一化，前端只消费这一种）：

- 200 ``{"available": true, "input": int, "output": int, "cached": int,
  "turns": int, "updated": int, "workers"?: {name: int}}``
- 200 ``{"available": false}``：Controller 尚无该房 usage 文件
  （404 usage unavailable，含旧版无端点时的 404/405）或载荷校验失败 →
  中性「暂无用量」降级，不是错误；
- 400 ``{"detail": "invalid room"}``：room_id 非法（本地校验，不打上游）；
- 401 ``{"detail": "Matrix credential required"}``：未登录 Matrix；
- 403 ``{"detail": ...}``：人类身份不满足 / 未加入该房间（权限错误）；
- 502 ``{"detail": ...}``：Controller 不可达或 5xx。

校验口径对齐 Controller ``room_usage.go``（也是 Dashboard 同款）：
``input/output/cached/turns/updated`` 均为非负安全整数、``cached <= input``、
``turns >= 1``、``updated >= 1``；``workers`` 名合法、每项为正且总和
不超过 ``input + output``，任一项不自洽 → **只丢弃 workers 明细**，
房间总量仍展示。校验失败（如 cached > input）→ 整体 ``{available:false}``。
"""
from __future__ import annotations

import json
import re
from typing import Any, Dict, Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from .matrix_controller import matrix_controller_get

# Controller 同款 worker 名约束（room_usage.go usageWorkerName）。
_WORKER_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$")

# 与 Controller 对齐的安全整数上限：2^53-1（JSON 安全整数，前端 number 精确）。
_MAX_SAFE_INT = (1 << 53) - 1
# Controller 校验 updated 上界 8.64e12（毫秒级时间戳上限）。
_MAX_UPDATED = 8_640_000_000_000

_USAGE_TIMEOUT_SECONDS = 8.0

# 房间 id 约束对齐 Controller room_usage.go：以 ! 开头、长度 ≤255、
# 不含空格/斜杠/反斜杠/控制空白。
_ROOM_FORBIDDEN = set(" /\\\r\n\t")


def _valid_room(room: str) -> bool:
    if not isinstance(room, str) or len(room) < 2 or len(room) > 255:
        return False
    if not room.startswith("!"):
        return False
    return not any(ch in _ROOM_FORBIDDEN for ch in room)


def _safe_int(value: Any) -> bool:
    """非负安全整数（排除 bool——Python bool 是 int 子类）。"""
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 0 <= value <= _MAX_SAFE_INT
    )


def _normalize_workers(
    raw: Any, total: int
) -> Optional[Dict[str, int]]:
    """校验并归一化可选的 per-worker 占比；不自洽 → None（只丢明细）。"""
    if not isinstance(raw, dict):
        return None
    remaining = total
    workers: Dict[str, int] = {}
    for name, count in raw.items():
        if not isinstance(name, str) or not _WORKER_NAME_RE.fullmatch(name):
            return None
        if not _safe_int(count) or count <= 0 or count > remaining:
            return None
        remaining -= count
        workers[name] = count
    return workers or None


def normalize_usage(payload: Any) -> Optional[Dict[str, Any]]:
    """把 Controller 的 usage 载荷归一化为 BFF 契约；非法 → None。"""
    if not isinstance(payload, dict):
        return None
    values: Dict[str, int] = {}
    for key in ("input", "output", "cached", "turns", "updated"):
        value = payload.get(key)
        if not _safe_int(value):
            return None
        values[key] = value
    if values["cached"] > values["input"]:
        return None
    if values["turns"] < 1 or values["updated"] < 1:
        return None
    if values["updated"] > _MAX_UPDATED:
        return None
    total = values["input"] + values["output"]
    if total > _MAX_SAFE_INT:
        return None
    out: Dict[str, Any] = {
        "available": True,
        "input": values["input"],
        "output": values["output"],
        "cached": values["cached"],
        "turns": values["turns"],
        "updated": values["updated"],
    }
    workers = _normalize_workers(payload.get("workers"), total)
    if workers:
        out["workers"] = workers
    return out


def _json(payload: Dict[str, Any], status_code: int = 200) -> JSONResponse:
    return JSONResponse(
        content=payload,
        status_code=status_code,
        headers={"Cache-Control": "no-store"},
    )


def _upstream_detail(content: bytes, fallback: str) -> str:
    """上游 Controller ``{message}`` / 旧式 ``{detail}`` → 人类可读说明。"""
    try:
        body = json.loads(content.decode("utf-8", "replace")) if content else None
    except (ValueError, UnicodeDecodeError):
        body = None
    if isinstance(body, dict):
        for key in ("message", "detail", "error"):
            value = body.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:200]
    return fallback


def build_room_usage_router() -> APIRouter:
    router = APIRouter(tags=["room-usage"])

    @router.get("/chat/usage")
    async def room_usage(room_id: str = "") -> JSONResponse:
        room = room_id or ""
        if not _valid_room(room):
            raise HTTPException(status_code=400, detail="invalid room")

        path = "/api/v1/chat/usage?room_id=" + quote(room, safe="")
        status, content, _content_type = await matrix_controller_get(
            path, timeout=_USAGE_TIMEOUT_SECONDS
        )

        if status == 200:
            try:
                payload = json.loads(content.decode("utf-8", "replace"))
            except (ValueError, UnicodeDecodeError):
                payload = None
            normalized = normalize_usage(payload)
            # 载荷不自洽/不是 usage → 与「无数据」同一中性降级，不抛错误。
            return _json(normalized or {"available": False})

        if status in (404, 405):
            # 无 usage 文件（Controller 404 usage unavailable）或旧版无该端点。
            return _json({"available": False})

        if status == 401:
            return _json({"detail": "Matrix login required"}, 401)
        if status == 403:
            return _json(
                {"detail": _upstream_detail(content, "joined room required")}, 403
            )
        if status == 400:
            return _json({"detail": _upstream_detail(content, "invalid room")}, 400)
        return _json(
            {"detail": _upstream_detail(content, "usage request failed")}, 502
        )

    return router
