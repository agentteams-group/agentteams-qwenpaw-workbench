# -*- coding: utf-8 -*-
"""任务房归档域（/task-rooms/*）单测——AgentTeams 1.3.1 归档列表/状态/动作。

护栏（对照 v1.3.1 `task_room_archive.go` + `http.go:154-157`）：
- A1 归档列表：归一化 + 只认真实布尔能力 + 非法条目丢弃；过滤键白名单透传。
- A2 旧 Controller（列表 404）→ 404 task_room_archive_unsupported。
- A3 状态：200 归一化；M_NOT_FOUND → task_room_not_found；路由 404 →
  task_room_archive_unsupported；403/409/502 映射；非法 room id 400 且不拨号。
- A4 动作：POST archive/unarchive/delete 路径（room id 编码）、空 body、回执
  只带 Controller 透传的布尔值（不伪造 archived/deleted）。
- A5 无 Controller 凭据 → 503 且不拨号；Matrix 兜底凭据可用。
- A6 归档列表 403/409/5xx/传输失败 → 稳定错误码（前端按码映射文案）。
"""
from __future__ import annotations

import json

import pytest

from agentteams_connector import config as cfgmod
from agentteams_connector.router import build_router


@pytest.fixture
def client(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    state = {
        "controller_urls": ["http://10.0.0.1:8090"],
        "controller_token": "ctok123",
        "matrix_homeservers": ["http://matrix.example"],
        "matrix": {"user_id": "@alice:matrix.example", "access_token": ""},
    }

    def fake_load():
        return json.loads(json.dumps(state))

    monkeypatch.setattr(cfgmod, "load_config", fake_load)
    monkeypatch.delenv("AGENTTEAMS_CONTROLLER_TOKEN", raising=False)
    from agentteams_connector import controller_auth

    controller_auth.invalidate_controller_auth_cache()

    app = FastAPI()
    app.include_router(build_router())
    return TestClient(app), state, monkeypatch


def _patch_ctl(monkeypatch, st, data):
    """替换 task_room_api 模块命名空间的 _ctl_json（调用时解析）。"""
    from agentteams_connector.routers import task_room_api

    calls: list = []

    async def fake_ctl(method, url, token, json_body=None):
        calls.append((method, url, token, json_body))
        return st, data, (json.dumps(data) if data is not None else "")

    monkeypatch.setattr(task_room_api, "_ctl_json", fake_ctl)
    return calls


def _room(room_id="!task:hs", **over):
    room = {
        "room_id": room_id,
        "name": "TASK：p1",
        "joined_member_count": 3,
        "can_archive": True,
        "can_delete": True,
        "room_meta": {"teamName": "alpha", "taskId": "main-1", "roomKind": "task_room", "teamAdmin": {"userId": "@x:hs"}},
    }
    room.update(over)
    return room


# ── A1 归档列表：归一化 + 能力只认真布尔 + 过滤键透传 ─────────────────
def test_archived_list_normalized_and_filters_forwarded(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(
        monkeypatch,
        200,
        {
            "rooms": [
                _room(),
                _room("!second:hs", can_archive="yes", can_delete=1, name="   ", joined_member_count=-1),
                # 非法条目（缺/坏 room_id、非对象）→ 丢弃，不伪造。
                {"room_id": "task:hs"},
                {"name": "no id"},
                "junk",
            ]
        },
    )
    r = tc.get(
        "/task-rooms/archived",
        params={"team": "alpha", "team_admin": "@admin:hs", "human_member": "@bob:hs"},
    )
    assert r.status_code == 200, r.text
    rooms = r.json()["rooms"]
    assert [x["room_id"] for x in rooms] == ["!task:hs", "!second:hs"]
    first, second = rooms
    assert first["name"] == "TASK：p1"
    assert first["joined_member_count"] == 3
    assert first["can_archive"] is True and first["can_delete"] is True
    assert first["room_meta"] == {"teamName": "alpha", "taskId": "main-1", "roomKind": "task_room"}
    # 伪造字符串/数字能力值不当作 true；缺 name → None；负人数 → 0。
    assert second["can_archive"] is False and second["can_delete"] is False
    assert second["name"] is None
    assert second["joined_member_count"] == 0
    assert second["room_meta"] == {
        "teamName": "alpha",
        "taskId": "main-1",
        "roomKind": "task_room",
    }
    method, url, token, body = calls[0]
    assert method == "GET" and token == "ctok123"
    assert url.startswith("/api/v1/task-rooms/archived?")
    assert "team=alpha" in url and "team_admin=%40admin%3Ahs" in url
    assert "human_member=%40bob%3Ahs" in url
    assert body is None


def test_archived_list_without_filters_and_bad_filter(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(monkeypatch, 200, {"rooms": []})
    r = tc.get("/task-rooms/archived")
    assert r.status_code == 200 and r.json() == {"rooms": []}
    assert calls[0][1] == "/api/v1/task-rooms/archived"
    # 控制字符/超长过滤值 → 400 且不拨号。
    calls.clear()
    r = tc.get("/task-rooms/archived", params={"team": "a\x01b"})
    assert r.status_code == 400
    r = tc.get("/task-rooms/archived", params={"team": "x" * 201})
    assert r.status_code == 400
    assert calls == []


def test_archived_list_room_meta_absent(client):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, 200, {"rooms": [_room(room_meta=None)]})
    r = tc.get("/task-rooms/archived")
    assert r.status_code == 200
    assert r.json()["rooms"][0]["room_meta"] is None
    # 畸形响应（非对象/无 rooms）→ 空列表（不 500、不伪造）。
    _patch_ctl(monkeypatch, 200, {"rooms": "nope"})
    assert tc.get("/task-rooms/archived").json() == {"rooms": []}
    _patch_ctl(monkeypatch, 200, ["junk"])
    assert tc.get("/task-rooms/archived").json() == {"rooms": []}


# ── A2 旧 Controller（列表 404）→ unsupported ─────────────────────────
def test_archived_list_unsupported_on_404(client):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, 404, {"message": "not found"})
    r = tc.get("/task-rooms/archived")
    assert r.status_code == 404
    assert r.json()["detail"] == "task_room_archive_unsupported"


# ── A3 状态归一化与错误映射 ───────────────────────────────────────────
def test_status_normalized(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(
        monkeypatch,
        200,
        {"is_task_room": True, "archived": True, "can_archive": 1, "can_delete": "true"},
    )
    r = tc.get("/task-rooms/%21task%3Ahs/archive")
    assert r.status_code == 200, r.text
    assert r.json() == {
        "is_task_room": True,
        "archived": True,
        "can_archive": False,
        "can_delete": False,
    }
    assert calls[0][0] == "GET"
    assert calls[0][1] == "/api/v1/task-rooms/%21task%3Ahs/archive"


def test_status_room_not_found_vs_unsupported(client):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, 404, {"errcode": "M_NOT_FOUND", "error": "Room not found"})
    r = tc.get("/task-rooms/%21gone%3Ahs/archive")
    assert r.status_code == 404
    assert r.json()["detail"] == "task_room_not_found"
    _patch_ctl(monkeypatch, 404, {"message": "not found"})
    r = tc.get("/task-rooms/%21task%3Ahs/archive")
    assert r.status_code == 404
    assert r.json()["detail"] == "task_room_archive_unsupported"
    _patch_ctl(monkeypatch, 405, {})
    assert tc.get("/task-rooms/%21task%3Ahs/archive").json()["detail"] == "task_room_archive_unsupported"


@pytest.mark.parametrize(
    "st,expected_status,expected_detail",
    [
        (400, 400, "task_room_invalid"),
        (401, 401, "task_room_unauthorized"),
        (403, 403, "task_room_forbidden"),
        (409, 409, "task_room_conflict"),
        (500, 502, "task_room_controller_error:500"),
        (503, 502, "task_room_controller_error:503"),
        (0, 502, "task_room_controller_unreachable"),
    ],
)
def test_status_error_mapping(client, st, expected_status, expected_detail):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, st, {"message": "boom"})
    r = tc.get("/task-rooms/%21task%3Ahs/archive")
    assert r.status_code == expected_status, r.text
    assert r.json()["detail"] == expected_detail


def test_invalid_room_id_rejected_before_dial(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(monkeypatch, 200, {})
    for bad in ["task", "%21", "%21bad%20room", "%21bad%3Froom", "%21bad%23room", "%21bad%5Croom"]:
        r = tc.get(f"/task-rooms/{bad}/archive")
        assert r.status_code == 400, (bad, r.status_code, r.text)
        assert r.json()["detail"] == "task_room_invalid"
    # 房间 id 里编码的斜杠会被路由拆段 → 404，同样不拨号。
    r = tc.get("/task-rooms/%21bad%2Froom/archive")
    assert r.status_code in (400, 404)
    assert calls == []


# ── A4 动作：路径/空 body/回执不伪造 ──────────────────────────────────
def test_archive_action_path_body_and_receipt(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(monkeypatch, 200, {})
    r = tc.post("/task-rooms/%21task%3Ahs/archive")
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "action": "archive", "room_id": "!task:hs"}
    method, url, _token, body = calls[0]
    assert method == "POST"
    assert url == "/api/v1/task-rooms/%21task%3Ahs/archive"
    assert body == {}


def test_unarchive_action_keeps_controller_archived_flag(client):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, 200, {"archived": False})
    r = tc.post("/task-rooms/%21task%3Ahs/unarchive")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "action": "unarchive", "room_id": "!task:hs", "archived": False}
    # 字符串 "true" 不是可信回执 → 不写 archived 字段。
    _patch_ctl(monkeypatch, 200, {"archived": "true"})
    r = tc.post("/task-rooms/%21task%3Ahs/archive")
    assert "archived" not in r.json()


def test_delete_action_receipt(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(
        monkeypatch,
        200,
        {"deleted": True, "failed_to_kick_users": []},
    )
    r = tc.post("/task-rooms/%21task%3Ahs/delete")
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "action": "delete", "room_id": "!task:hs", "deleted": True}
    assert calls[0][1] == "/api/v1/task-rooms/%21task%3Ahs/delete"
    assert calls[0][3] == {}


def test_action_errors_mapped(client):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, 409, {"message": "cancel or finish the task before permanently deleting its files"})
    r = tc.post("/task-rooms/%21task%3Ahs/delete")
    assert r.status_code == 409
    assert r.json()["detail"] == "task_room_conflict"
    _patch_ctl(monkeypatch, 403, {"message": "operation requires an authorized role and an eligible task room"})
    r = tc.post("/task-rooms/%21task%3Ahs/archive")
    assert r.status_code == 403
    assert r.json()["detail"] == "task_room_forbidden"
    _patch_ctl(monkeypatch, 404, {"message": "not found"})
    r = tc.post("/task-rooms/%21task%3Ahs/archive")
    assert r.status_code == 404
    assert r.json()["detail"] == "task_room_archive_unsupported"


def test_unknown_action_rejected_without_dial(client):
    tc, _, monkeypatch = client
    calls = _patch_ctl(monkeypatch, 200, {})
    r = tc.post("/task-rooms/%21task%3Ahs/destroy")
    assert r.status_code == 404
    assert r.json()["detail"] == "task_room_invalid"
    assert calls == []


# ── A5 无凭据 / Matrix 兜底 ────────────────────────────────────────────
def test_no_controller_credential_returns_503_without_dial(client):
    tc, state, monkeypatch = client
    state["controller_token"] = ""
    state["matrix"]["access_token"] = ""
    calls = _patch_ctl(monkeypatch, 200, {"rooms": []})
    for method, path in [
        ("get", "/task-rooms/archived"),
        ("get", "/task-rooms/%21task%3Ahs/archive"),
        ("post", "/task-rooms/%21task%3Ahs/archive"),
    ]:
        r = getattr(tc, method)(path)
        assert r.status_code == 503, (path, r.text)
        assert r.json()["detail"] == "task_room_controller_unavailable"
    assert calls == []


def test_matrix_token_fallback_when_no_explicit_token(client):
    tc, state, monkeypatch = client
    state["controller_token"] = ""
    state["matrix"]["access_token"] = "mtok456"
    calls = _patch_ctl(monkeypatch, 200, {"rooms": []})
    r = tc.get("/task-rooms/archived")
    assert r.status_code == 200
    assert calls[0][2] == "mtok456"


# ── A6 归档列表错误映射 ────────────────────────────────────────────────
@pytest.mark.parametrize(
    "st,expected_status,expected_detail",
    [
        (401, 401, "task_room_unauthorized"),
        (403, 403, "task_room_forbidden"),
        (409, 409, "task_room_conflict"),
        (502, 502, "task_room_controller_error:502"),
        (0, 502, "task_room_controller_unreachable"),
    ],
)
def test_archived_list_error_mapping(client, st, expected_status, expected_detail):
    tc, _, monkeypatch = client
    _patch_ctl(monkeypatch, st, {"message": "boom"})
    r = tc.get("/task-rooms/archived")
    assert r.status_code == expected_status, r.text
    assert r.json()["detail"] == expected_detail
