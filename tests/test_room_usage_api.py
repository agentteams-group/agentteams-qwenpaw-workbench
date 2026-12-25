# -*- coding: utf-8 -*-
"""房间会话 Token 用量 BFF（Controller 1.3.1 /chat/usage / Dashboard #434）。

覆盖：
- 恒用当前 Matrix 用户 token（不用显式 controller token）、room_id 编码；
- 200 归一化 + workers 校验（不自洽只丢明细；cached>input 整体无数据）；
- 404 usage unavailable / 旧版无端点 → 200 {available:false}（中性降级）；
- 403 → permission error；400/401/5xx 映射；
- room_id 本地校验（不打上游）；
- 地址级 failover（5xx 换地址；确定性 4xx 不换）。
"""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agentteams_connector import config as cfgmod
from agentteams_connector import router as router_mod
from agentteams_connector.router import build_router
from agentteams_connector.routers.room_usage_api import (
    _valid_room,
    normalize_usage,
)

ROOM = "!room:test"
USAGE = {
    "input": 4200000,
    "output": 100000,
    "cached": 3100000,
    "turns": 11,
    "updated": 1798028006,
    "workers": {"leader": 2150000, "writer": 1075000},
}


class _FakeResponse:
    def __init__(self, status: int, payload=None, content_type="application/json"):
        self.status_code = status
        self._payload = payload
        self.content = (
            json.dumps(payload).encode("utf-8") if payload is not None else b""
        )
        self.headers = {"content-type": content_type}


class _FakeClient:
    calls = []
    responses = []

    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a, **k):
        return False

    async def get(self, url, headers=None, **k):
        _FakeClient.calls.append({"method": "GET", "url": url, "headers": dict(headers or {})})
        if not _FakeClient.responses:
            return _FakeResponse(404, {"message": "usage unavailable"})
        nxt = _FakeClient.responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    async def request(self, method, url, content=None, headers=None, json=None, **k):
        # ctl_client.ctl_request_raw 统一走 request(method, url, ...)（P1-4）。
        assert method == "GET"
        return await self.get(url, headers=headers, **k)


def _make_client(monkeypatch, *, token="matrix-user-token", controller="http://ctl.test:8090"):
    cfg = {
        "controller_urls": [controller],
        "matrix_homeservers": ["http://mx.test:8008"],
        "controller_token": "explicit-admin-token-must-not-be-used",
        "matrix": {"user_id": "@human:test", "access_token": token},
    }
    monkeypatch.setattr(cfgmod, "load_config", lambda: json.loads(json.dumps(cfg)))
    monkeypatch.setattr(
        router_mod,
        "_ordered_addresses",
        lambda _cfg, _kind: [u["url"] if isinstance(u, dict) else u for u in _cfg.get("controller_urls", [])],
    )
    monkeypatch.setattr(router_mod, "GatedAsyncClient", _FakeClient)
    _FakeClient.calls = []
    _FakeClient.responses = []
    app = FastAPI()
    app.include_router(build_router())
    return TestClient(app)


@pytest.fixture
def client(monkeypatch):
    return _make_client(monkeypatch)


def test_uses_matrix_token_and_normalizes_usage(client):
    _FakeClient.responses = [_FakeResponse(200, USAGE)]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 200
    body = r.json()
    assert body == {
        "available": True,
        "input": 4200000,
        "output": 100000,
        "cached": 3100000,
        "turns": 11,
        "updated": 1798028006,
        "workers": {"leader": 2150000, "writer": 1075000},
    }
    assert r.headers["cache-control"] == "no-store"
    call = _FakeClient.calls[0]
    assert call["url"] == "http://ctl.test:8090/api/v1/chat/usage?room_id=%21room%3Atest"
    assert call["headers"]["Authorization"] == "Bearer matrix-user-token"
    assert call["headers"]["Authorization"] != "Bearer explicit-admin-token-must-not-be-used"
    assert call["headers"]["Accept"] == "application/json"


def test_404_degrades_to_available_false(client):
    _FakeClient.responses = [_FakeResponse(404, {"message": "usage unavailable"})]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 200
    assert r.json() == {"available": False}
    assert r.headers["cache-control"] == "no-store"


def test_old_controller_405_also_degrades(client):
    _FakeClient.responses = [_FakeResponse(405, {"message": "method not allowed"})]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 200
    assert r.json() == {"available": False}


def test_403_is_permission_error_with_upstream_message(client):
    _FakeClient.responses = [_FakeResponse(403, {"message": "joined room required"})]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 403
    assert r.json()["detail"] == "joined room required"


def test_missing_matrix_token_is_401_without_upstream_call(monkeypatch):
    c = _make_client(monkeypatch, token="")
    r = c.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 401
    assert _FakeClient.calls == []


@pytest.mark.parametrize(
    "room",
    ["", "!", "room:test", "!room with space", "!room/slash", "!room\\back", "!a" * 128 + "b"],
)
def test_invalid_room_rejected_locally(client, room):
    r = client.get("/chat/usage", params={"room_id": room})
    assert r.status_code == 400
    assert _FakeClient.calls == []


def test_missing_room_id_rejected(client):
    r = client.get("/chat/usage")
    assert r.status_code == 400
    assert _FakeClient.calls == []


def test_400_and_5xx_mapping(client):
    _FakeClient.responses = [_FakeResponse(400, {"message": "invalid room"})]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 400
    assert r.json()["detail"] == "invalid room"

    _FakeClient.responses = [_FakeResponse(503, {"message": "controller busy"})]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 502
    assert r.json()["detail"] == "controller busy"


def test_malformed_and_inconsistent_usage_degrades_to_unavailable(client):
    for bad in (
        {"input": 10, "output": 5, "cached": 11, "turns": 1, "updated": 1},  # cached > input
        {"input": 10, "output": 5, "cached": 0, "turns": 0, "updated": 1},  # turns < 1
        {"input": 10, "output": 5, "cached": 0, "turns": 1, "updated": 0},  # updated < 1
        {"input": 10, "output": 5, "cached": 0, "turns": 1, "updated": 9_000_000_000_000},
        {"input": 10, "output": 5, "cached": 0, "turns": 1},  # updated missing
        {"input": True, "output": 5, "cached": 0, "turns": 1, "updated": 1},
        {"input": 10.5, "output": 5, "cached": 0, "turns": 1, "updated": 1},
        {"input": -1, "output": 5, "cached": 0, "turns": 1, "updated": 1},
        [],
    ):
        _FakeClient.responses = [_FakeResponse(200, bad)]
        r = client.get("/chat/usage", params={"room_id": ROOM})
        assert r.status_code == 200, bad
        assert r.json() == {"available": False}, bad

    # 非法 JSON 体同理。
    _FakeClient.responses = [_FakeResponse(200, None)]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 200
    assert r.json() == {"available": False}


def test_invalid_workers_only_drops_breakdown(client):
    for workers in (
        {"leader": 4300001},  # 单项 > input+output (4300000)
        {"leader": 4300000, "writer": 1},  # 和 > input+output
        {"leader": 1, "bad name": 2},  # 非法名 → 整张明细丢弃
        {"leader": -1},
        {"leader": 0},
        {"bad name": 1},
        {"": 1},
        {"leader": "10"},
        {"leader": True},
        [["leader", 1]],
    ):
        payload = {**USAGE, "workers": workers}
        _FakeClient.responses = [_FakeResponse(200, payload)]
        r = client.get("/chat/usage", params={"room_id": ROOM})
        assert r.status_code == 200, workers
        body = r.json()
        assert body["available"] is True, workers
        assert body["input"] == USAGE["input"]
        assert "workers" not in body, workers


def test_valid_workers_with_unattributed_remainder_kept(client):
    _FakeClient.responses = [_FakeResponse(200, {**USAGE, "workers": {"leader": 4300000}})]
    r = client.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 200
    assert r.json()["workers"] == {"leader": 4300000}


def test_failover_on_5xx_and_403_but_not_on_400(monkeypatch):
    c = _make_client(monkeypatch)
    monkeypatch.setattr(
        router_mod,
        "_ordered_addresses",
        lambda _cfg, _kind: ["http://a.test:8090", "http://b.test:8090"],
    )
    _FakeClient.responses = [
        _FakeResponse(503, {"message": "down"}),
        _FakeResponse(200, USAGE),
    ]
    r = c.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 200
    assert r.json()["available"] is True
    assert [x["url"] for x in _FakeClient.calls] == [
        "http://a.test:8090/api/v1/chat/usage?room_id=%21room%3Atest",
        "http://b.test:8090/api/v1/chat/usage?room_id=%21room%3Atest",
    ]

    # 403/401 属地址级 4xx（网关门/限流），换下一地址；两地址都 403 →
    # 原样返回权限错误。
    _FakeClient.calls = []
    _FakeClient.responses = [
        _FakeResponse(403, {"message": "joined room required"}),
        _FakeResponse(403, {"message": "joined room required"}),
    ]
    r = c.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 403
    assert len(_FakeClient.calls) == 2

    # 400 是确定性 4xx（地址无关）→ 不换地址。
    _FakeClient.calls = []
    _FakeClient.responses = [_FakeResponse(400, {"message": "invalid room"})]
    r = c.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 400
    assert len(_FakeClient.calls) == 1


def test_controller_unreachable_is_502(monkeypatch):
    c = _make_client(monkeypatch)
    _FakeClient.responses = [OSError("connection refused")]
    r = c.get("/chat/usage", params={"room_id": ROOM})
    assert r.status_code == 502


def test_pure_validators():
    assert _valid_room("!room:test") is True
    assert _valid_room("!a") is True
    assert _valid_room("!a" * 128) is False
    assert _valid_room("x") is False
    assert normalize_usage(USAGE)["available"] is True
    assert normalize_usage({"input": 1, "output": 1, "cached": 2, "turns": 1, "updated": 1}) is None
