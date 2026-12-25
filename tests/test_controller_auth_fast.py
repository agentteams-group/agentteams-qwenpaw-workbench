# -*- coding: utf-8 -*-
"""管理页鉴权提速回归：/controller-auth 冗余探针 + unreachable 短缓存 +
/me 单次轻量重试。

背景（2026-12-25 用户反馈「刷新后等好久才自动出现 L1 能看到的项」）：
- ``GET /controller-auth`` 此前在单入口配置下**每次**先
  ``entry_auth.ensure_admin_session``（已有 Matrix token 仍会再打一次
  ``GET /api/v1/me``，实测多 1.2-3s），随后 ``probe_controller_auth`` 可能
  再做一次 /me → /controller-auth 4.9s vs 直连 /me 1.2s；
- ``probe_controller_auth`` 把 ``unreachable``（/me 瞬时失败/超时）也缓存
  30s → 前端一次抖动后 L1 能力 30s 内不可恢复。

覆盖：
1) ``unreachable`` 只短缓存（_UNREACHABLE_TTL_SECONDS），真实状态仍 30s；
2) ``/me`` 连接/超时失败做一次轻量重试（最多 2 次/地址），成功即恢复，
   仍失败才 unreachable；
3) ``/controller-auth``：matrix_l1 / matrix_scoped / legacy / unreachable
   绝不调用 ``ensure_admin_session``；none / matrix_invalid 且配置入口地址 +
   管理员账密 → 自动登录（D41），logged_in 后 invalidate + 重探；未配置
   账密/入口或登录未成功 → 不重探。

全程 FakeClient / 假时间，无真实网络与配置写。
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from agentteams_connector import config as config_mod
from agentteams_connector import controller_auth
from agentteams_connector import entry_auth
from agentteams_connector import router as router_mod

CTL = "http://ctl.local:8666"
ENTRY = "http://entry.local:8080"
MATRIX_TOKEN = "matrix-token-abc"
RAISE = object()


class _Resp:
    def __init__(self, status_code: int, json_body: object = None) -> None:
        self.status_code = status_code
        self._json_body = json_body
        self.headers = {"content-type": "application/json"}

    def json(self):
        if self._json_body is None:
            raise ValueError("no json body")
        return self._json_body

    @property
    def text(self) -> str:
        return "{}"


def _install_scripted(monkeypatch, script: list) -> dict:
    """按调用顺序回放的 GatedAsyncClient 替身（每次 /me 尝试 = 一次调用）。"""
    state = {"script": list(script), "calls": []}

    class _Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a, **k):
            return False

        async def get(self, url, **k):
            state["calls"].append((url, k.get("headers") or {}))
            item = state["script"].pop(0)
            if item is RAISE:
                raise ConnectionError(f"unreachable: {url}")
            return item

    monkeypatch.setattr(controller_auth, "GatedAsyncClient", lambda *a, **k: _Client())
    controller_auth.invalidate_controller_auth_cache()
    return state


def _cfg() -> dict:
    return {
        "controller_urls": [CTL],
        "matrix": {"access_token": MATRIX_TOKEN},
    }


def _probe(cfg: dict) -> dict:
    return asyncio.run(controller_auth.probe_controller_auth(cfg))


def _fake_clock(monkeypatch) -> list:
    clock = [100.0]
    monkeypatch.setattr(
        controller_auth, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )
    return clock


# ── ① unreachable 短缓存 / 真实状态 30s ────────────────────────────────


def test_unreachable_short_ttl_then_recovers(monkeypatch) -> None:
    """unreachable 不锁 30s：短窗后重探即可恢复 matrix_l1。"""
    clock = _fake_clock(monkeypatch)
    state = _install_scripted(
        monkeypatch,
        [
            RAISE,
            RAISE,  # 首探：重试一次仍失败 → unreachable
            _Resp(200, {"name": "alice", "permissionLevel": 1}),
        ],
    )
    cfg = _cfg()
    first = _probe(cfg)
    assert first["state"] == "unreachable"
    assert len(state["calls"]) == 2  # 一次 /me + 一次轻量重试（单地址）

    # 短缓存窗口（1s < 2s）内：命中缓存，不重复打 /me。
    clock[0] += 1.0
    second = _probe(cfg)
    assert second["state"] == "unreachable"
    assert len(state["calls"]) == 2

    # 超过短 TTL（再 +1.1s → 2.1s > 2s）：重新探测 → 恢复 matrix_l1。
    clock[0] += 1.1
    third = _probe(cfg)
    assert third["state"] == "matrix_l1"
    assert third["admin"] is True
    assert len(state["calls"]) == 3


def test_real_state_still_cached_30s(monkeypatch) -> None:
    """真实状态（matrix_l1）仍 30s 缓存：29s 内零请求，31s 后重探。"""
    clock = _fake_clock(monkeypatch)
    state = _install_scripted(
        monkeypatch,
        [
            _Resp(200, {"name": "alice", "permissionLevel": 1}),
            _Resp(200, {"name": "alice", "permissionLevel": 1}),
        ],
    )
    cfg = _cfg()
    first = _probe(cfg)
    assert first["state"] == "matrix_l1"
    assert len(state["calls"]) == 1

    clock[0] += 29.0
    second = _probe(cfg)
    assert second["state"] == "matrix_l1"
    assert len(state["calls"]) == 1  # TTL 内复用

    clock[0] += 2.0  # 31s > 30s
    third = _probe(cfg)
    assert third["state"] == "matrix_l1"
    assert len(state["calls"]) == 2


def test_matrix_scoped_real_state_cached_30s(monkeypatch) -> None:
    """matrix_scoped（L2）同样按真实状态 30s 缓存（不是 unreachable 短窗）。"""
    clock = _fake_clock(monkeypatch)
    state = _install_scripted(
        monkeypatch,
        [_Resp(200, {"name": "bob", "permissionLevel": 2})],
    )
    cfg = _cfg()
    assert _probe(cfg)["state"] == "matrix_scoped"
    clock[0] += 10.0
    assert _probe(cfg)["state"] == "matrix_scoped"
    assert len(state["calls"]) == 1


# ── ② /me 轻量重试 ────────────────────────────────────────────────────


def test_me_retry_recovers_within_one_probe(monkeypatch) -> None:
    """首探 /me 连接失败 → 轻量重试一次成功 → 同一次探测内恢复 matrix_l1。"""
    state = _install_scripted(
        monkeypatch,
        [RAISE, _Resp(200, {"name": "alice", "permissionLevel": 1})],
    )
    out = _probe(_cfg())
    assert out["state"] == "matrix_l1"
    assert out["admin"] is True
    assert len(state["calls"]) == 2
    assert state["calls"][0][0] == f"{CTL}/api/v1/me"
    assert state["calls"][1][0] == f"{CTL}/api/v1/me"


def test_me_retry_gives_up_after_one_retry(monkeypatch) -> None:
    """只轻量重试一次：两次都失败 → unreachable（不无限重试/不拖长等待）。"""
    state = _install_scripted(monkeypatch, [RAISE, RAISE])
    out = _probe(_cfg())
    assert out["state"] == "unreachable"
    assert len(state["calls"]) == 2


def test_me_retry_does_not_change_http_status_semantics(monkeypatch) -> None:
    """重试只针对连接/超时异常；HTTP 401 不重试（一次即定论）。"""
    state = _install_scripted(
        monkeypatch, [_Resp(401, {"error": "denied"})]
    )
    out = _probe(_cfg())
    assert out["state"] == "matrix_invalid"
    assert len(state["calls"]) == 1


# ── ③ /controller-auth 端点：D41 自动登录只在无有效 Matrix 身份时 ─────


def _app():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(router_mod.build_router())
    return TestClient(app)


def _payload(state: str) -> dict:
    return {
        "state": state,
        "name": "",
        "permissionLevel": 0,
        "accessibleTeams": [],
        "accessibleWorkers": [],
        "capabilities": [],
        "credentialSource": "matrix",
        "controllerTokenConfigured": False,
        "controllerTokenValid": False,
        "tokenRequired": False,
        "admin": state == "matrix_l1",
        "legacy": state == "legacy",
        "reachable": state != "unreachable",
    }


def _wire_endpoint(
    monkeypatch,
    cfg: dict,
    probe_states: list,
    ensure_result: object = None,
    ensure_raises: bool = False,
) -> dict:
    """装配 /controller-auth 端点测试：假配置 + 顺序假探测 + 假自动登录。"""
    rec = {
        "probe": [],
        "ensure": [],
        "invalidated": 0,
        "load_config": 0,
    }
    states = list(probe_states)

    async def fake_probe(c: dict) -> dict:
        rec["probe"].append(c)
        state = states.pop(0) if states else "matrix_l1"
        return _payload(state)

    async def fake_ensure(c: dict, force: bool = False) -> dict:
        rec["ensure"].append(c)
        if ensure_raises:
            raise RuntimeError("login backend down")
        if ensure_result is not None:
            return ensure_result
        return {"ok": False, "logged_in": False}

    def fake_load() -> dict:
        rec["load_config"] += 1
        return dict(cfg)

    def fake_invalidate() -> None:
        rec["invalidated"] += 1

    monkeypatch.setattr(config_mod, "load_config", fake_load)
    monkeypatch.setattr(controller_auth, "probe_controller_auth", fake_probe)
    monkeypatch.setattr(entry_auth, "ensure_admin_session", fake_ensure)
    monkeypatch.setattr(
        controller_auth, "invalidate_controller_auth_cache", fake_invalidate
    )
    return rec


def _get_auth(monkeypatch, cfg: dict, probe_states: list, **kw) -> tuple:
    rec = _wire_endpoint(monkeypatch, cfg, probe_states, **kw)
    with _app() as tc:
        r = tc.get("/controller-auth")
    return r, rec


def _entry_cfg(**extra) -> dict:
    cfg = {
        "entry_url": ENTRY,
        "controller_urls": [ENTRY],
        "admin_username": "admin",
        "admin_password": "pw",
        "matrix": {"access_token": MATRIX_TOKEN, "user_id": "@admin:hs"},
    }
    cfg.update(extra)
    return cfg


def test_endpoint_matrix_l1_skips_ensure_admin_session(monkeypatch) -> None:
    """已有有效 Matrix L1 身份：绝不调 ensure_admin_session（不额外打 /me）。"""
    r, rec = _get_auth(
        monkeypatch,
        _entry_cfg(),
        ["matrix_l1"],
        ensure_result={"ok": True, "logged_in": True},
    )
    assert r.status_code == 200
    assert r.json()["state"] == "matrix_l1"
    assert r.json()["admin"] is True
    assert rec["ensure"] == []
    assert len(rec["probe"]) == 1
    assert rec["invalidated"] == 0


def test_endpoint_matrix_scoped_skips_ensure_admin_session(monkeypatch) -> None:
    """Matrix L2（scoped）：同样不调 ensure_admin_session。"""
    r, rec = _get_auth(
        monkeypatch,
        _entry_cfg(),
        ["matrix_scoped"],
        ensure_result={"ok": True, "logged_in": True},
    )
    assert r.json()["state"] == "matrix_scoped"
    assert rec["ensure"] == []
    assert len(rec["probe"]) == 1


def test_endpoint_legacy_and_unreachable_skip_ensure(monkeypatch) -> None:
    """legacy / unreachable 不触发自动登录（避免为不需要/不可达的会话多打一轮）。"""
    for state in ("legacy", "unreachable"):
        r, rec = _get_auth(
            monkeypatch,
            _entry_cfg(),
            [state],
            ensure_result={"ok": True, "logged_in": True},
        )
        assert r.json()["state"] == state
        assert rec["ensure"] == [], state
        assert len(rec["probe"]) == 1


def test_endpoint_none_auto_logins_then_reprobes(monkeypatch) -> None:
    """state=none + 入口 + 管理员账密 → D41 自动登录；logged_in 后失效 + 重探。"""
    r, rec = _get_auth(
        monkeypatch,
        _entry_cfg(),
        ["none", "matrix_l1"],
        ensure_result={"ok": True, "logged_in": True, "user_id": "@admin:hs"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["state"] == "matrix_l1"
    assert body["admin"] is True
    assert len(rec["ensure"]) == 1
    assert rec["invalidated"] == 1
    assert len(rec["probe"]) == 2  # 先探测 none，登录后重探 matrix_l1


def test_endpoint_matrix_invalid_auto_logins_then_reprobes(monkeypatch) -> None:
    """state=matrix_invalid（token 被拒）→ 自动登录（D41 恢复）+ 重探。"""
    r, rec = _get_auth(
        monkeypatch,
        _entry_cfg(),
        ["matrix_invalid", "matrix_l1"],
        ensure_result={"ok": True, "logged_in": True, "user_id": "@admin:hs"},
    )
    body = r.json()
    assert body["state"] == "matrix_l1"
    assert len(rec["ensure"]) == 1
    assert rec["invalidated"] == 1
    assert len(rec["probe"]) == 2


def test_endpoint_none_without_admin_creds_skips_ensure(monkeypatch) -> None:
    """state=none 但未配管理员账密 → 不自动登录。"""
    cfg = _entry_cfg()
    cfg.pop("admin_password")
    r, rec = _get_auth(
        monkeypatch,
        cfg,
        ["none"],
        ensure_result={"ok": True, "logged_in": True},
    )
    assert r.json()["state"] == "none"
    assert rec["ensure"] == []
    assert len(rec["probe"]) == 1


def test_endpoint_none_without_entry_skips_ensure(monkeypatch) -> None:
    """state=none 但不是单入口（无 entry_url/entry_url_wan）→ 不自动登录。"""
    cfg = {
        "controller_urls": [CTL],
        "admin_username": "admin",
        "admin_password": "pw",
        "matrix": {"access_token": ""},
    }
    r, rec = _get_auth(
        monkeypatch,
        cfg,
        ["none"],
        ensure_result={"ok": True, "logged_in": True},
    )
    assert r.json()["state"] == "none"
    assert rec["ensure"] == []


def test_endpoint_none_ensure_not_logged_in_no_reprobe(monkeypatch) -> None:
    """自动登录未成功（logged_in=False）→ 不失效缓存、不重探，返回首探结果。"""
    r, rec = _get_auth(
        monkeypatch,
        _entry_cfg(),
        ["none", "matrix_l1"],
        ensure_result={"ok": True, "logged_in": False},
    )
    assert r.json()["state"] == "none"
    assert len(rec["ensure"]) == 1
    assert rec["invalidated"] == 0
    assert len(rec["probe"]) == 1


def test_endpoint_ensure_exception_does_not_break(monkeypatch) -> None:
    """ensure_admin_session 抛错 → 按原探测口径返回（不 500）。"""
    r, rec = _get_auth(
        monkeypatch,
        _entry_cfg(),
        ["none"],
        ensure_raises=True,
    )
    assert r.status_code == 200
    assert r.json()["state"] == "none"
    assert rec["invalidated"] == 0
    assert len(rec["probe"]) == 1
