# -*- coding: utf-8 -*-
"""BFF 路由共享 HTTP 小工具（审计 P2-12）。

room usage / avatar presets 两个只读 BFF 此前各写一份逐字相同的
``_json``（no-store JSONResponse）与 ``_upstream_detail``（上游错误体
提取）；收拢到这里，避免第三份副本再出现。
"""
from __future__ import annotations

import json
from typing import Any, Dict

from fastapi.responses import JSONResponse


def json_no_store(payload: Dict[str, Any], status_code: int = 200) -> JSONResponse:
    """BFF 中性 JSON 响应：禁缓存（用量/头像目录都是账号相关动态数据）。"""
    return JSONResponse(
        content=payload,
        status_code=status_code,
        headers={"Cache-Control": "no-store"},
    )


def upstream_detail(content: bytes, fallback: str) -> str:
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
