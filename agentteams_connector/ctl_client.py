# -*- coding: utf-8 -*-
# Controller 拨号单一实现。
# 合并自 router._ctl_json（超集语义）与 worker_status._ctl_get（GET 包装）——
# 此前「ordered 地址 failover」逻辑双实现，现唯一实现在此；两处旧调用点
# 均保留为薄包装（注入点/调用面语义不变）。
"""Controller 客户端单一实现（JSON / 原始字节共用同一条 ordered failover）。

所有直拨 Controller 的 BFF 调用都经本模块：
- ``ctl_json``：JSON 响应（router / worker_status / 任务房 / 审批 / 文件等）；
- ``ctl_request_raw``：原始字节 + content-type（room usage / avatar presets /
  定向安全输入等需要精确转发状态的端点）。

两条入口共用 ``_ordered_request``：地址顺序、逐地址凭据覆盖、判障 failover
（``should_failover_status``）、超时与 ``GatedAsyncClient`` 注入点全部唯一，
避免「新端点再写一遍 failover 循环」的重复实现（审计 P1-4）。

测试注入点保持原样：``router.GatedAsyncClient`` / ``router._ordered_addresses``
/ ``router._headers_for`` / ``router.should_failover_status`` 均在调用时经
router 模块命名空间解析（与旧闭包全局名解析一致）。
"""
from __future__ import annotations

import json
import logging
from typing import Any, Dict, Optional, Tuple

# 本模块自建 logger（原实现走 router 模块 logger；可观测语义不变）。
logger = logging.getLogger("agentteams_connector.ctl_client")

# Controller JSON 调用默认超时（秒）。
_DEFAULT_TIMEOUT = 30.0
# 文件读写类调用超时（秒）。
# 2026-11-06 实测：controller PUT 256KB 耗时 ~34.4s，30s 必超时并 502
# （"所有地址请求失败：响应超时…"），故文件读写类放宽到 120s，其余保持 30s。
_FILE_IO_TIMEOUT = 120.0

RawResult = Tuple[int, bytes, str]


def _timeout_for(method: str, path: str) -> float:
    """超时选择：文件读写类 → _FILE_IO_TIMEOUT，其余 → _DEFAULT_TIMEOUT。

    文件读写类 = 路径含 /humans/ 且方法为 PUT/POST（文件写入），
    或路径含 /files/ 且方法为 GET（文件下载）。
    """
    m = (method or "").upper()
    if (m in ("PUT", "POST") and "/humans/" in path) or (
        m == "GET" and "/files/" in path
    ):
        return _FILE_IO_TIMEOUT
    return _DEFAULT_TIMEOUT


async def _ordered_request(
    method: str,
    path_and_query: str,
    token: str,
    *,
    json_body: Optional[Dict[str, Any]] = None,
    body: Optional[bytes] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: Optional[float] = None,
    accept: Optional[str] = None,
    fallback_base: Optional[str] = None,
) -> Tuple[int, bytes, str, str]:
    """按 ordered Controller 地址拨号；返回 (status, content, content_type, err)。

    - 200 或确定性 4xx（``not should_failover_status``）→ 立即返回；
    - 判障状态（401/403/408/429/5xx）→ 试下一地址，保留最后一个状态；
    - 传输层异常 → 试下一地址（``last`` 置空，与旧实现同语义）；
    - 全传输失败/无地址 → status=0，``err`` 为可读说明（仅 ctl_json 透传）。
    """
    from . import config as _c
    from . import router as _r

    cfg = _c.load_config()
    bases = [u.rstrip("/") for u in _r._ordered_addresses(cfg, "controller")]
    if not bases and fallback_base is not None:
        bases = [fallback_base.rstrip("/")]
    if not bases:
        return 0, b"", "", "请求失败：无可用地址"

    method_u = (method or "GET").upper()
    base_headers: Dict[str, str] = dict(headers or {})
    if accept and not any(k.lower() == "accept" for k in base_headers):
        base_headers["Accept"] = accept
    if token is not None and not any(
        k.lower() == "authorization" for k in base_headers
    ):
        base_headers["Authorization"] = f"Bearer {token}"
    tmo = timeout
    if tmo is None:
        tmo = _timeout_for(method_u, path_and_query.split("?", 1)[0] or "")

    last: Optional[RawResult] = None
    last_error = ""
    for base in bases:
        url = f"{base}{path_and_query}" if path_and_query.startswith("/") else (
            f"{base}/{path_and_query}"
        )
        try:
            async with _r.GatedAsyncClient(timeout=tmo, verify=False) as client:
                req_headers = _r._headers_for(cfg, "controller", base, base_headers)
                if json_body is not None:
                    response = await client.request(
                        method_u, url, json=json_body, headers=req_headers
                    )
                else:
                    response = await client.request(
                        method_u, url, content=body, headers=req_headers
                    )
        except Exception as exc:  # noqa: BLE001 - try the next address
            last = None
            last_error = str(exc)
            continue
        raw_content = getattr(response, "content", b"") or b""
        content = bytes(raw_content) if isinstance(raw_content, (bytes, bytearray)) else b""
        if not content:
            # 测试替身（与部分 SDK 响应）只在 .text/.json() 提供正文；不在 .content
            # 时以 text 回落，再以 json() 回落，保证 JSON 入口与原始字节入口语义一致。
            txt = getattr(response, "text", "")
            if isinstance(txt, str) and txt:
                content = txt.encode("utf-8")
            else:
                try:
                    parsed = response.json()
                except Exception:  # noqa: BLE001
                    parsed = None
                if parsed is not None:
                    content = json.dumps(parsed, ensure_ascii=False).encode("utf-8")
        resp_headers = getattr(response, "headers", {}) or {}
        ctype = (
            resp_headers.get("content-type")
            or resp_headers.get("Content-Type")
            or ""
        )
        status = int(response.status_code)
        if status == 200:
            return status, content, ctype, ""
        if not _r.should_failover_status(status):
            return status, content, ctype, ""
        last = (status, content, ctype)

    if last is not None:
        return last[0], last[1], last[2], ""
    return 0, b"", "", (f"请求失败：{last_error}" if last_error else "请求失败：无可用地址")


async def ctl_request_raw(
    method: str,
    path: str,
    token: str,
    *,
    body: Optional[bytes] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: Optional[float] = None,
    accept: Optional[str] = None,
) -> RawResult:
    """原始字节调用：ordered failover 后返回 (status, content, content_type)。

    status=0 表示所有地址传输失败（调用方按语义映射 502/skip）。不跟随
    3xx（由调用方拦截）；``body`` 与 ``json_body`` 二选一（本入口只收 bytes）。
    """
    status, content, ctype, _err = await _ordered_request(
        method,
        path,
        token,
        body=body,
        headers=headers,
        timeout=timeout,
        accept=accept,
    )
    return status, content, ctype


async def ctl_json(method: str, url: str, token: str,
                   json_body: Optional[Dict[str, Any]] = None) -> tuple:
    """通用 Controller JSON 调用。返回 (status_code, 解析 JSON|str, 原始 text)。

    单地址直拨改 ordered 地址 failover（唯一实现在 ``_ordered_request``）：
    拆出 url 的 path（含 query），在 ordered 控制器地址上依次试；200 即止；
    4xx/5xx/传输错 → 下一地址；全败 → 返回最后一个 (status, json, text)
    （调用方按 st 判降级），全传输错 → 旧 (0, {}, "请求失败：…")。
    """
    from urllib.parse import urlparse as _urlparse

    p = _urlparse(url)
    path_and_query = (p.path or "") + (f"?{p.query}" if p.query else "")
    fallback_base = url.rsplit("/api/", 1)[0]
    timeout = _timeout_for(method, p.path or "")
    status, content, _ctype, error = await _ordered_request(
        method,
        path_and_query,
        token,
        json_body=json_body,
        timeout=timeout,
        fallback_base=fallback_base,
    )
    if status == 0:
        return 0, {}, (error or "请求失败：无可用地址")
    try:
        data = json.loads(content.decode("utf-8")) if content else {}
    except Exception:  # noqa: BLE001
        data = {}
    text = content.decode("utf-8", "replace") if content else ""
    return status, data, text
