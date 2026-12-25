# -*- coding: utf-8 -*-
"""头像预设目录 + 预设 PNG 代理（Controller 1.3.1 / Dashboard #436）。

覆盖：
- presets 列表：Matrix 身份、归一化（去重/丢弃非法/空 series）、404/403/502；
- 预设 PNG：PNG 魔数校验、强 ETag + Cache-Control、If-None-Match → 304；
- 参数校验（kind / preset id）、旧版 404 降级。
"""
from __future__ import annotations

import hashlib
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agentteams_connector import config as cfgmod
from agentteams_connector import router as router_mod
from agentteams_connector.router import build_router
from agentteams_connector.routers.avatar_presets_api import normalize_catalog

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64

HUMAN = {
    "series": [
        {"id": "open-peeps", "label": "手绘人物"},
        {"id": "shapes", "label": "几何图形"},
    ],
    "presets": [
        {"id": "open-peeps-1", "series": "open-peeps", "label": "手绘人物 1"},
        {"id": "shapes-1", "series": "shapes", "label": "几何图形 1"},
    ],
}

AGENT = {
    "series": [{"id": "animal", "label": "卡通动物"}],
    "presets": [{"id": "animal-1", "series": "animal", "label": "狐狸"}],
}


class _FakeResponse:
    def __init__(self, status: int, payload=None, content_type="application/json", raw=None):
        self.status_code = status
        self._payload = payload
        self.content = raw if raw is not None else (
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
            return _FakeResponse(404, {"message": "not found"})
        nxt = _FakeClient.responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    async def request(self, method, url, content=None, headers=None, json=None, **k):
        # ctl_client.ctl_request_raw 统一走 request(method, url, ...)（P1-4）。
        assert method == "GET"
        return await self.get(url, headers=headers, **k)


def _make_client(monkeypatch, *, token="matrix-user-token"):
    cfg = {
        "controller_urls": ["http://ctl.test:8090"],
        "matrix_homeservers": ["http://mx.test:8008"],
        "controller_token": "explicit-admin-token-must-not-be-used",
        "matrix": {"user_id": "@human:test", "access_token": token},
    }
    monkeypatch.setattr(cfgmod, "load_config", lambda: json.loads(json.dumps(cfg)))
    monkeypatch.setattr(
        router_mod,
        "_ordered_addresses",
        lambda _cfg, _kind: ["http://ctl.test:8090"],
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


def test_human_presets_normalized_with_matrix_token(client):
    _FakeClient.responses = [_FakeResponse(200, HUMAN)]
    r = client.get("/avatars/presets", params={"kind": "human"})
    assert r.status_code == 200
    assert r.json() == HUMAN
    assert r.headers["cache-control"] == "private, max-age=60"
    call = _FakeClient.calls[0]
    assert call["url"] == "http://ctl.test:8090/api/v1/avatars/presets?kind=human"
    assert call["headers"]["Authorization"] == "Bearer matrix-user-token"
    assert call["headers"]["Authorization"] != "Bearer explicit-admin-token-must-not-be-used"


def test_agent_presets_and_kind_validation(client):
    _FakeClient.responses = [_FakeResponse(200, AGENT)]
    r = client.get("/avatars/presets", params={"kind": "agent"})
    assert r.status_code == 200
    assert r.json() == AGENT

    for bad in ("", "team", "HUMAN", "human "):
        r = client.get("/avatars/presets", params={"kind": bad})
        assert r.status_code == 400, bad
    assert len(_FakeClient.calls) == 1


def test_catalog_is_sanitized(client):
    dirty = {
        "series": [
            {"id": "open-peeps", "label": "手绘人物"},
            {"id": "open-peeps", "label": "重复"},
            {"id": "empty-series", "label": "空系列"},
            {"id": "bad id", "label": "非法 id"},
            {"id": "shapes", "label": ""},
            "not-an-object",
        ],
        "presets": [
            {"id": "open-peeps-1", "series": "open-peeps", "label": "手绘人物 1"},
            {"id": "open-peeps-1", "series": "open-peeps", "label": "重复"},
            {"id": "ghost-1", "series": "ghost", "label": "未知系列"},
            {"id": "open-peeps-2", "series": "open-peeps", "label": ""},
            {"id": "bad id", "series": "open-peeps", "label": "非法 id"},
            {"id": "shapes-1", "series": "shapes", "label": "几何图形 1"},
            "not-an-object",
        ],
    }
    _FakeClient.responses = [_FakeResponse(200, dirty)]
    r = client.get("/avatars/presets", params={"kind": "human"})
    assert r.status_code == 200
    assert r.json() == {
        "series": [{"id": "open-peeps", "label": "手绘人物"}],
        "presets": [{"id": "open-peeps-1", "series": "open-peeps", "label": "手绘人物 1"}],
    }


def test_invalid_or_empty_catalog_is_502(client):
    for bad in (
        {},
        {"series": [], "presets": []},
        {"series": [{"id": "open-peeps", "label": "手绘人物"}], "presets": []},
        {"series": [{"id": "open-peeps", "label": "手绘人物"}], "presets": [{"id": "x", "series": "ghost", "label": "x"}]},
        {"series": "x", "presets": []},
        None,
    ):
        _FakeClient.responses = [_FakeResponse(200, bad)]
        r = client.get("/avatars/presets", params={"kind": "human"})
        assert r.status_code == 502, bad


def test_presets_404_403_5xx_mapping(client):
    _FakeClient.responses = [_FakeResponse(404, {"message": "not found"})]
    r = client.get("/avatars/presets", params={"kind": "human"})
    assert r.status_code == 404
    assert r.json()["detail"] == "avatar presets unavailable"

    _FakeClient.responses = [_FakeResponse(403, {"message": "human login required"})]
    r = client.get("/avatars/presets", params={"kind": "human"})
    assert r.status_code == 403
    assert r.json()["detail"] == "human login required"

    _FakeClient.responses = [_FakeResponse(503, {"message": "down"})]
    r = client.get("/avatars/presets", params={"kind": "human"})
    assert r.status_code == 502


def test_png_proxy_returns_image_with_etag_and_cache(client):
    _FakeClient.responses = [_FakeResponse(200, raw=PNG, content_type="image/png")]
    r = client.get("/avatars/presets/open-peeps-1")
    assert r.status_code == 200
    assert r.content == PNG
    assert r.headers["content-type"].startswith("image/png")
    assert r.headers["cache-control"] == "private, max-age=3600"
    assert r.headers["x-content-type-options"] == "nosniff"
    expected_etag = '"' + hashlib.sha256(PNG).hexdigest() + '"'
    assert r.headers["etag"] == expected_etag
    call = _FakeClient.calls[0]
    assert call["url"] == "http://ctl.test:8090/api/v1/avatars/presets/open-peeps-1"
    assert call["headers"]["Authorization"] == "Bearer matrix-user-token"

    # 条件再验证：同 ETag → 304（响应体不回传）。
    _FakeClient.calls = []
    _FakeClient.responses = [_FakeResponse(200, raw=PNG, content_type="image/png")]
    r2 = client.get("/avatars/presets/open-peeps-1", headers={"If-None-Match": expected_etag})
    assert r2.status_code == 304
    assert r2.headers["etag"] == expected_etag
    assert r2.content == b""


def test_png_validation_and_errors(client):
    # 非法 preset id 本地拒绝，不打上游。
    r = client.get("/avatars/presets/bad%20id")
    assert r.status_code == 400
    assert _FakeClient.calls == []

    # 上游返回非 PNG 字节 → 502（不把 HTML 当图片缓存）。
    _FakeClient.responses = [_FakeResponse(200, raw=b"<html>oops</html>", content_type="text/html")]
    r = client.get("/avatars/presets/open-peeps-1")
    assert r.status_code == 502

    _FakeClient.responses = [_FakeResponse(404, {"message": "not found"})]
    r = client.get("/avatars/presets/open-peeps-1")
    assert r.status_code == 404

    _FakeClient.responses = [_FakeResponse(403, {"message": "human login required"})]
    r = client.get("/avatars/presets/open-peeps-1")
    assert r.status_code == 403

    _FakeClient.responses = [_FakeResponse(503, {"message": "down"})]
    r = client.get("/avatars/presets/open-peeps-1")
    assert r.status_code == 502


def test_png_missing_matrix_token_is_401(monkeypatch):
    c = _make_client(monkeypatch, token="")
    r = c.get("/avatars/presets/open-peeps-1")
    assert r.status_code == 401
    assert _FakeClient.calls == []


def test_pure_catalog_normalizer():
    assert normalize_catalog(HUMAN) == HUMAN
    assert normalize_catalog("x") is None
    assert normalize_catalog({"series": HUMAN["series"]}) is None
