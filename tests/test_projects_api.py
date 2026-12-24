from __future__ import annotations

from typing import Any, Dict

from fastapi import FastAPI
from fastapi.testclient import TestClient

from agentteams_connector.routers import projects_api


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(projects_api.build_projects_router())
    return TestClient(app)


def test_create_project_creates_project_room_then_calls_api(monkeypatch: Any) -> None:
    monkeypatch.setattr(projects_api.config_mod, "load_config", lambda: {"matrix": {"access_token": "tok"}})
    monkeypatch.setattr(projects_api, "_pick_address", lambda cfg, kind: "http://matrix")
    calls: Dict[str, Any] = {}

    def fake_create_room(homeserver: str, token: str, **kwargs: Any) -> Dict[str, Any]:
        calls["room"] = (homeserver, token, kwargs)
        return {"room_id": "!new:matrix"}

    def fake_set_room_meta(homeserver: str, token: str, room_id: str, content: Dict[str, Any]) -> Dict[str, Any]:
        calls["room_meta"] = (homeserver, token, room_id, content)
        return {}

    async def fake_post(cfg: Dict[str, Any], path: str, body: Dict[str, Any]) -> Dict[str, Any]:
        calls["post"] = (path, body)
        # The service mints project_uid; it is NOT the caller's project_key.
        return {"project_uid": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "project_key": body["project_key"], "name": body["name"]}

    async def fake_owner(cfg: Dict[str, Any], token: str) -> str:
        calls["owner"] = token
        return "alice"

    monkeypatch.setattr(projects_api.matrix_client, "create_room", fake_create_room)
    monkeypatch.setattr(projects_api.matrix_client, "set_room_meta", fake_set_room_meta)
    monkeypatch.setattr(projects_api, "_controller_post", fake_post)
    monkeypatch.setattr(projects_api, "_session_owner_human", fake_owner)
    r = _client().post("/projects/create", json={"name": "Demo", "team": "deepteam", "invite": ["@l:matrix"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["room_id"] == "!new:matrix" and body["project_key"].startswith("proj-")
    assert body["project"]["project_uid"] == "01ARZ3NDEKTSV4RRFFQ69G5FAV"
    path, req = calls["post"]
    assert path == "/api/v1/projects"
    assert req["project_room_id"] == "!new:matrix"
    assert req["project_room_kind"] == "project_room"
    assert req["owner_scope"] == "team" and req["owner_team_id"] == "deepteam"
    # R3: the connector must NOT mint project_uid; the caller key is project_key
    # and the server mints the canonical ULID (uid != key).
    assert "project_uid" not in req
    assert req["project_key"] == body["project_key"]
    assert body["project"]["project_uid"] != req["project_key"]
    assert req["owner_human_uid"] == "alice"
    assert calls["owner"] == "tok"
    room = calls["room"][2]
    assert room["initial_state"][0]["content"]["roomKind"] == "project_room"
    # The room exists before the row, so create can only write the key; after
    # create the room.meta identity is migrated to uid + key.
    assert room["initial_state"][0]["content"]["projectId"] == body["project_key"]
    meta_call = calls["room_meta"]
    assert meta_call[2] == "!new:matrix"
    synced = meta_call[3]
    assert synced["projectId"] == "01ARZ3NDEKTSV4RRFFQ69G5FAV"
    assert synced["projectKey"] == body["project_key"]
    assert synced["roomKind"] == "project_room"


def test_create_project_room_meta_sync_failure_keeps_created_project(monkeypatch: Any) -> None:
    monkeypatch.setattr(projects_api.config_mod, "load_config", lambda: {"matrix": {"access_token": "tok"}})
    monkeypatch.setattr(projects_api, "_pick_address", lambda cfg, kind: "http://matrix")

    def fake_create_room(homeserver: str, token: str, **kwargs: Any) -> Dict[str, Any]:
        return {"room_id": "!new:matrix"}

    async def fake_post(cfg: Dict[str, Any], path: str, body: Dict[str, Any]) -> Dict[str, Any]:
        return {"project_uid": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "project_key": body["project_key"]}

    async def fake_owner(cfg: Dict[str, Any], token: str) -> str:
        return "alice"

    def fail_set_room_meta(homeserver: str, token: str, room_id: str, content: Dict[str, Any]) -> Dict[str, Any]:
        raise RuntimeError("matrix down")

    monkeypatch.setattr(projects_api.matrix_client, "create_room", fake_create_room)
    monkeypatch.setattr(projects_api.matrix_client, "set_room_meta", fail_set_room_meta)
    monkeypatch.setattr(projects_api, "_controller_post", fake_post)
    monkeypatch.setattr(projects_api, "_session_owner_human", fake_owner)

    r = _client().post("/projects/create", json={"name": "Demo", "team": "deepteam"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["room_id"] == "!new:matrix"
    assert body["project"]["project_uid"] == "01ARZ3NDEKTSV4RRFFQ69G5FAV"
    assert body["room_meta_synced"] is False
    assert "room meta sync failed" in body["warning"]


def test_create_project_standalone_skips_room(monkeypatch: Any) -> None:
    monkeypatch.setattr(projects_api.config_mod, "load_config", lambda: {"matrix": {"access_token": "tok"}})
    monkeypatch.setattr(projects_api, "_pick_address", lambda cfg, kind: "http://matrix")
    calls: Dict[str, Any] = {}

    async def fake_post(cfg: Dict[str, Any], path: str, body: Dict[str, Any]) -> Dict[str, Any]:
        calls["post"] = body
        return {"project_uid": "p2", "name": body["name"]}

    async def fail_owner(cfg: Dict[str, Any], token: str) -> str:
        raise AssertionError("standalone create must not resolve a human owner")

    monkeypatch.setattr(projects_api, "_controller_post", fake_post)
    monkeypatch.setattr(projects_api, "_session_owner_human", fail_owner)
    r = _client().post("/projects/create", json={"name": "Solo"})
    assert r.status_code == 200, r.text
    assert r.json()["room_id"] == ""
    assert calls["post"]["standalone"] is True
    assert calls["post"]["owner_scope"] == "global"
    assert calls["post"]["project_room_id"] == ""
    assert "owner_human_uid" not in calls["post"]


def test_human_name_for_matrix_matches_active_human() -> None:
    humans = [
        {"name": "l2-tester", "matrixUserID": "@l2-tester:hs", "phase": "Active"},
        {"name": "admin", "matrixUserID": "@admin:hs", "phase": "Active"},
        {"name": "gone", "matrixUserID": "@gone:hs", "phase": "Inactive"},
    ]
    assert projects_api._human_name_for_matrix(humans, "@admin:hs") == "admin"
    assert projects_api._human_name_for_matrix({"humans": humans}, "@l2-tester:hs") == "l2-tester"
    assert projects_api._human_name_for_matrix(humans, "@gone:hs") == ""
    assert projects_api._human_name_for_matrix(humans, "@missing:hs") == ""


def test_session_owner_human_falls_back_to_human_list_for_admin(monkeypatch: Any) -> None:
    async def fake_get(cfg: Dict[str, Any], path: str, bearer: str) -> Any:
        if path == "/api/v1/me":
            return None
        if path == "/api/v1/humans":
            return [{"name": "admin", "matrixUserID": "@admin:hs", "phase": "Active"}]
        return None

    monkeypatch.setattr(projects_api, "_controller_get_json", fake_get)
    assert projects_api._session_owner_human.__name__ == "_session_owner_human"
    cfg = {"matrix": {"access_token": "tok", "user_id": "@admin:hs"}}
    import asyncio
    assert asyncio.run(projects_api._session_owner_human(cfg, "tok")) == "admin"
