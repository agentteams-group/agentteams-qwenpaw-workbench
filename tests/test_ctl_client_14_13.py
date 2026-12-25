# -*- coding: utf-8 -*-
"""ctl_client 单一实现单测（含 P1-4 原始字节/凭据统一）。

去重目标：「ordered 地址 failover」此前在 router._ctl_json（超集闭包）与
worker_status._ctl_get（GET 版）双实现，现唯一实现在 ctl_client；第五轮
再收拢 matrix_controller / secure_input 的第三份循环（P1-4）：
- ``ctl_json`` 与 ``ctl_request_raw`` 共用 ``_ordered_request``；
- ``matrix_controller_get`` / ``secure_input_api._controller_request`` 只做
  参数/错误映射，不再自写拨号循环；
- Controller Bearer 兜底统一为 ``controller_auth.controller_bearer``。

覆盖：

1. ``worker_status._ctl_get`` 委派——monkeypatch ``ctl_client.ctl_json``
 （计数 + 返回哨兵）→ 调 ``_ctl_get(url, token)`` → 断言收到
 ("GET", url, token)、无 body，且原样返回哨兵；
2. router 的 ``_ctl_json`` 闭包已退化为薄包装——源码级断言包装体委派
 ``ctl_client.ctl_json``、无旧 failover 实现体残留（防回归为双实现）；
3. ``ctl_request_raw``：ordered failover（401/5xx 换址）、确定性 4xx 不换址、
   全传输失败 → status 0、Authorization/Accept 头注入、逐地址凭据覆盖；
4. ``controller_bearer``：非法显式 token 回落 Matrix、无凭据为空；
5. 源码级防回归：matrix_controller / secure_input 不再含拨号循环。

不碰真实网络。
"""
from __future__ import annotations

import asyncio
import inspect

from agentteams_connector import ctl_client
from agentteams_connector import router as router_mod
from agentteams_connector import worker_status as ws


def test_worker_status_ctl_get_delegates(monkeypatch):
    """1) _ctl_get 薄包装：原样委派 ctl_client.ctl_json("GET", url, token)。"""
    calls: list[tuple] = []
    sentinel = (200, {"sentinel": True}, "raw-sentinel")

    async def fake_ctl_json(method, url, token, json_body=None):
        calls.append((method, url, token, json_body))
        return sentinel

    monkeypatch.setattr(ctl_client, "ctl_json", fake_ctl_json)

    result = asyncio.run(ws._ctl_get("http://x/y", "tok-1"))

    # 方法固定 GET、url/token 原样、不带 body。
    assert calls == [("GET", "http://x/y", "tok-1", None)]
    # 返回值原样透传（哨兵对象同一性）。
    assert result is sentinel


def test_router_ctl_json_is_thin_wrapper():
    """2) 源码级断言：router._ctl_json 闭包体是薄包装（防回归为双实现）。"""
    lines = inspect.getsource(router_mod).splitlines()
    start = next(
        (
            i
            for i, line in enumerate(lines)
            if line.strip().startswith("async def _ctl_json")
        ),
        None,
    )
    assert start is not None, "router 源码缺 _ctl_json 定义"
    # 包装体 = def 起至下一行缩进回 0（下一个模块级 def）；
    # _ctl_json 自 build_router 闭包提升为模块级（def 0 空格/体 4 空格），
    # 探针按新缩进收集。
    body: list[str] = []
    for line in lines[start + 1:]:
        if line.strip() and not line.startswith("    "):
            break
        body.append(line)
    text = "\n".join(body)
    # 委派唯一实现：
    assert "ctl_client.ctl_json" in text
    # 旧实现体特征（地址 failover 循环/拨号/判障）不得残留：
    assert "path_and_query" not in text
    assert "GatedAsyncClient" not in text
    assert "should_failover_status" not in text


# ── P1-4：ctl_request_raw（原始字节）与 controller_bearer ─────────────


class _RawFakeResponse:
    def __init__(self, status: int, content: bytes = b"", headers: dict | None = None):
        self.status_code = status
        self.content = content
        self.headers = headers or {"content-type": "application/json"}


class _RawFakeClient:
    """记录 (method, url, headers)，按 spec 顺序返回；可抛传输异常。"""

    instances: list = []
    spec: list = []

    def __init__(self, *a, **k):
        self.calls: list = []
        _RawFakeClient.instances.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a, **k):
        return False

    async def request(self, method, url, content=None, json=None, headers=None, **k):
        self.calls.append({"method": method, "url": url, "headers": dict(headers or {})})
        if not _RawFakeClient.spec:
            raise AssertionError("unexpected dial")
        nxt = _RawFakeClient.spec.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def _patch_ctl_raw(monkeypatch, bases, spec):
    from agentteams_connector import config as cfgmod
    from agentteams_connector import router as router_mod

    cfg = {
        "controller_urls": bases,
        "matrix_homeservers": [],
        "controller_token": "ctok",
        "matrix": {"user_id": "@u:hs", "access_token": "mtok"},
    }
    monkeypatch.setattr(cfgmod, "load_config", lambda: cfg)
    monkeypatch.setattr(
        router_mod,
        "_ordered_addresses",
        lambda _cfg, _kind: [b for b in bases if isinstance(b, str)],
    )
    monkeypatch.setattr(router_mod, "GatedAsyncClient", _RawFakeClient)
    _RawFakeClient.instances = []
    _RawFakeClient.spec = list(spec)


def test_ctl_request_raw_failover_headers_and_bytes(monkeypatch):
    """401/5xx 换下一地址；200 返回原始字节 + content-type；逐地址凭据覆盖。"""
    from agentteams_connector import ctl_client
    from agentteams_connector import router as router_mod

    _patch_ctl_raw(
        monkeypatch,
        ["http://lan.test:8090", "http://wan.test:8090"],
        [
            _RawFakeResponse(503, b'{"message":"busy"}'),
            _RawFakeResponse(200, b"\x89PNG-raw", {"content-type": "image/png"}),
        ],
    )
    # 地址级凭据覆盖（_headers_for）仍生效：给 LAN 一个 BASIC 覆盖。
    monkeypatch.setattr(
        router_mod,
        "_headers_for",
        lambda cfg, kind, base, headers: {
            **headers,
            "Authorization": "Basic LAN-OVERRIDE" if base.startswith("http://lan") else headers.get("Authorization", ""),
        },
    )
    status, content, ctype = asyncio.run(
        ctl_client.ctl_request_raw(
            "GET",
            "/api/v1/chat/usage?room_id=%21r%3Ahs",
            "mtok",
            headers={"Accept": "application/json"},
            timeout=8.0,
        )
    )
    assert (status, content, ctype) == (200, b"\x89PNG-raw", "image/png")
    calls = [c for inst in _RawFakeClient.instances for c in inst.calls]
    assert [c["url"] for c in calls] == [
        "http://lan.test:8090/api/v1/chat/usage?room_id=%21r%3Ahs",
        "http://wan.test:8090/api/v1/chat/usage?room_id=%21r%3Ahs",
    ]
    assert calls[0]["headers"]["Authorization"] == "Basic LAN-OVERRIDE"
    assert calls[1]["headers"]["Authorization"] == "Bearer mtok"
    assert calls[0]["headers"]["Accept"] == "application/json"


def test_ctl_request_raw_deterministic_4xx_no_failover(monkeypatch):
    from agentteams_connector import ctl_client

    _patch_ctl_raw(
        monkeypatch,
        ["http://lan.test:8090", "http://wan.test:8090"],
        [
            _RawFakeResponse(404, b'{"message":"no"}'),
            _RawFakeResponse(200, b"should-not-be-called"),
        ],
    )
    status, content, _ctype = asyncio.run(
        ctl_client.ctl_request_raw("GET", "/api/v1/missing", "tok")
    )
    assert status == 404
    assert content == b'{"message":"no"}'
    assert len([c for inst in _RawFakeClient.instances for c in inst.calls]) == 1, (
        "确定性 4xx 不换地址"
    )


def test_ctl_request_raw_all_transport_errors_status_zero(monkeypatch):
    from agentteams_connector import ctl_client

    _patch_ctl_raw(
        monkeypatch,
        ["http://lan.test:8090", "http://wan.test:8090"],
        [RuntimeError("lan down"), RuntimeError("wan down")],
    )
    status, content, ctype = asyncio.run(
        ctl_client.ctl_request_raw("GET", "/api/v1/x", "tok")
    )
    assert (status, content, ctype) == (0, b"", "")
    assert len([c for inst in _RawFakeClient.instances for c in inst.calls]) == 2


def test_ctl_request_raw_no_bases_status_zero(monkeypatch):
    from agentteams_connector import ctl_client

    _patch_ctl_raw(monkeypatch, [], [])
    assert asyncio.run(ctl_client.ctl_request_raw("GET", "/api/v1/x", "tok")) == (
        0,
        b"",
        "",
    )


def test_controller_bearer_falls_back_to_matrix_on_invalid_explicit_token():
    """显式 token 内容非法 → 回落 Matrix（审批透传/任务房共用同一兜底）。"""
    from agentteams_connector.controller_auth import controller_bearer

    cfg = {
        "controller_token": "tok\u4e2d123",
        "matrix_homeservers": [],
        "matrix": {"user_id": "@u:hs", "access_token": "  mtok456  "},
    }
    assert controller_bearer(cfg) == "mtok456"

    cfg_ok = {
        "controller_token": "ctok789",
        "matrix_homeservers": [],
        "matrix": {"user_id": "@u:hs", "access_token": "mtok456"},
    }
    assert controller_bearer(cfg_ok) == "ctok789"
    assert controller_bearer({"matrix": {"access_token": ""}}) == ""


def test_single_failover_implementation():
    """源码级：raw/json 共用一个核心；matrix_controller/secure_input 不再自写循环。"""
    import inspect

    from agentteams_connector import ctl_client
    from agentteams_connector.routers import matrix_controller, secure_input_api

    ctl_src = inspect.getsource(ctl_client)
    assert "async def _ordered_request" in ctl_src
    assert ctl_src.count("_ordered_request(") >= 3  # 定义 + raw + json 两处调用
    raw_src = inspect.getsource(ctl_client.ctl_request_raw)
    json_src = inspect.getsource(ctl_client.ctl_json)
    assert "_ordered_request(" in raw_src
    assert "_ordered_request(" in json_src

    mc_src = inspect.getsource(matrix_controller.matrix_controller_get)
    assert "ctl_request_raw" in mc_src
    assert "for base in" not in mc_src
    assert "should_failover_status" not in mc_src
    assert "GatedAsyncClient" not in mc_src

    si_src = inspect.getsource(secure_input_api._controller_request)
    assert "ctl_request_raw" in si_src
    assert "for base in" not in si_src
    assert "should_failover_status" not in si_src
    assert "GatedAsyncClient" not in si_src
