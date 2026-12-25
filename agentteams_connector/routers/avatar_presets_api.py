# -*- coding: utf-8 -*-
"""头像预设目录 + 预设 PNG 代理（Controller 1.3.1 / Dashboard #436）。

端点（挂在 ``/agentteams-proxy`` 前缀下，固定路径须在 catch-all 之前注册）：

- ``GET /avatars/presets?kind=human|agent``
  → Controller ``GET /api/v1/avatars/presets?kind=``；归一化后原样返回
  ``{series:[{id,label}], presets:[{id,series,label}]}``。旧版 Controller
  404/405 → 404（前端回退内联头像/仅上传）；403 权限错误；502 不可达/载荷非法。
- ``GET /avatars/presets/{preset_id}``
  → Controller ``GET /api/v1/avatars/presets/{id}``（内嵌 PNG，非用户头像）；
  校验 PNG 魔数后返回 ``image/png``，带强 ETag + ``Cache-Control:
  private, max-age=3600``（94 张预设图 ~10–17MB，禁止每次开弹窗全量重下；
  画廊按可见区懒加载，浏览器可复用缓存）。支持 ``If-None-Match`` → 304。

凭据恒为当前 Matrix 用户 token（Controller 头像处理器要求人类登录）。
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from .matrix_controller import matrix_controller_get

_PRESET_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
_SERIES_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
_KINDS = ("human", "agent")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

_CATALOG_TIMEOUT_SECONDS = 8.0
_PNG_TIMEOUT_SECONDS = 15.0

_CATALOG_CACHE_CONTROL = "private, max-age=60"
_PNG_CACHE_CONTROL = "private, max-age=3600"


def _clean_label(value: Any, limit: int = 120) -> str:
    if not isinstance(value, str):
        return ""
    text = value.strip()
    if not text or len(text) > limit:
        return ""
    return text


def normalize_catalog(payload: Any) -> Optional[Dict[str, Any]]:
    """校验/归一化 Controller 预设目录；结构不完整 → None。

    - 只保留 id/label 完整的 series（去重保序）；
    - 只保留引用已声明 series、id 合法、label 非空的 presets（去重保序）；
    - 丢弃没有任何预设的 series（避免空 tab）；
    - 无 series 或无 presets → None（调用方回退内联/上传）。
    """
    if not isinstance(payload, dict):
        return None
    raw_series = payload.get("series")
    raw_presets = payload.get("presets")
    if not isinstance(raw_series, list) or not isinstance(raw_presets, list):
        return None

    series: List[Dict[str, str]] = []
    series_ids: set = set()
    for item in raw_series:
        if not isinstance(item, dict):
            continue
        sid = _clean_label(item.get("id"))
        label = _clean_label(item.get("label"))
        if not sid or not label or not _SERIES_ID_RE.fullmatch(sid) or sid in series_ids:
            continue
        series_ids.add(sid)
        series.append({"id": sid, "label": label})
    if not series:
        return None

    presets: List[Dict[str, str]] = []
    preset_ids: set = set()
    for item in raw_presets:
        if not isinstance(item, dict):
            continue
        pid = _clean_label(item.get("id"))
        sid = _clean_label(item.get("series"))
        label = _clean_label(item.get("label"))
        if not pid or not sid or not label or pid in preset_ids:
            continue
        if not _PRESET_ID_RE.fullmatch(pid) or sid not in series_ids:
            continue
        preset_ids.add(pid)
        presets.append({"id": pid, "series": sid, "label": label})
    if not presets:
        return None

    used = {p["series"] for p in presets}
    series = [s for s in series if s["id"] in used]
    return {"series": series, "presets": presets}


def _json(payload: Dict[str, Any], status_code: int = 200) -> JSONResponse:
    return JSONResponse(
        content=payload,
        status_code=status_code,
        headers={"Cache-Control": "no-store"},
    )


def _upstream_detail(content: bytes, fallback: str) -> str:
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


def _if_none_match(header: str, etag: str) -> bool:
    """RFC 7232 If-None-Match：``*`` / 逗号列表（弱标记归一）。"""
    value = (header or "").strip()
    if not value:
        return False
    if value == "*":
        return True
    target = etag[2:] if etag.startswith("W/") else etag
    for part in value.split(","):
        cand = part.strip()
        if cand.startswith("W/"):
            cand = cand[2:]
        if cand == target:
            return True
    return False


def build_avatar_presets_router() -> APIRouter:
    router = APIRouter(tags=["avatar-presets"])

    @router.get("/avatars/presets")
    async def avatar_presets(kind: str = "") -> JSONResponse:
        if kind not in _KINDS:
            raise HTTPException(
                status_code=400, detail="kind must be human or agent"
            )

        status, content, _ct = await matrix_controller_get(
            f"/api/v1/avatars/presets?kind={kind}",
            timeout=_CATALOG_TIMEOUT_SECONDS,
        )

        if status == 200:
            try:
                payload = json.loads(content.decode("utf-8", "replace"))
            except (ValueError, UnicodeDecodeError):
                payload = None
            catalog = normalize_catalog(payload)
            if catalog is None:
                return _json({"detail": "invalid avatar presets payload"}, 502)
            return JSONResponse(
                content=catalog,
                status_code=200,
                headers={"Cache-Control": _CATALOG_CACHE_CONTROL},
            )

        if status in (404, 405):
            return _json({"detail": "avatar presets unavailable"}, 404)
        if status == 401:
            return _json({"detail": "Matrix login required"}, 401)
        if status == 403:
            return _json(
                {"detail": _upstream_detail(content, "permission denied")}, 403
            )
        return _json(
            {"detail": _upstream_detail(content, "avatar presets request failed")},
            502,
        )

    @router.get("/avatars/presets/{preset_id}")
    async def avatar_preset_png(preset_id: str, request: Request) -> Response:
        if not _PRESET_ID_RE.fullmatch(preset_id or ""):
            raise HTTPException(status_code=400, detail="invalid preset id")

        status, content, _content_type = await matrix_controller_get(
            f"/api/v1/avatars/presets/{preset_id}",
            timeout=_PNG_TIMEOUT_SECONDS,
            accept="image/png,image/*;q=0.8,*/*;q=0.1",
        )

        if status == 200:
            if not content.startswith(_PNG_MAGIC):
                return _json({"detail": "invalid avatar preset image"}, 502)
            etag = '"' + hashlib.sha256(content).hexdigest() + '"'
            headers = {
                "ETag": etag,
                "Cache-Control": _PNG_CACHE_CONTROL,
                "X-Content-Type-Options": "nosniff",
            }
            if _if_none_match(request.headers.get("if-none-match", ""), etag):
                return Response(status_code=304, headers=headers)
            return Response(
                content=content,
                status_code=200,
                media_type="image/png",
                headers=headers,
            )

        if status in (404, 405):
            return _json({"detail": "avatar preset not found"}, 404)
        if status == 401:
            return _json({"detail": "Matrix login required"}, 401)
        if status == 403:
            return _json(
                {"detail": _upstream_detail(content, "permission denied")}, 403
            )
        return _json(
            {"detail": _upstream_detail(content, "avatar preset request failed")},
            502,
        )

    return router
