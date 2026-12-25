"""代理重定向/二进制体修复回归（F1 尾斜杠 / F2 Location 改写 / F3 二进制体）。

实测定位的问题（宿主侧 curl 证据）：
1. GET /api/agentteams-proxy/controller/api/v1/humans/alice/files → 301 且无
   Location 头：旧归一化 split 丢空段把尾斜杠吃掉（/files/ → /files），
   上游 301，_passthrough_headers 又不透传 Location → 客户端只能点 body
   里的链接，落进宿主不存在的 /api/v1/... 路径（宿主 404）；
2. PUT octet-stream 上传 → 200 但 {"size":0}：旧版一律 request.json()
   → 二进制解析失败 body=None → 上游收空体，文件被清空。

护栏（8 例）：
- T1  尾斜杠保留：上游收到 /files/（不是 /files）；
- T1b 连续双斜杠仍被压成单个；
- T2  同源绝对 Location → 改写为代理内部路径，status/body 不变；
- T2b Location 已是 /api/agentteams-proxy/ 开头 → 原样，不重复加前缀；
- T3  外部域 Location → 原样透传，不改写；
- T4  二进制体（octet-stream）→ 上游收到原始字节 + 原 Content-Type + Authorization；
- T5  JSON 体（application/json）→ 上游收到 json=（解析后等值，不回归）；
- T6  非法 JSON（CT 是 json 但内容不是）→ 回退原始字节，不是 None。
"""
from __future__ import annotations

import json

import httpx
import pytest

from conftest import patch_shared_name

from agentteams_connector import config as cfgmod
from agentteams_connector import router as router_mod
from agentteams_connector.routers import approval_api

LAN = "http://10.0.0.1:8090"
WAN = "http://10.0.0.2:8090"
FILES = "/api/v1/humans/alice/files"
TRASH = "/api/v1/humans/alice/trash"
TRASH_ID = "20261225T120000Z-abcdef12"
RESTORE = f"{TRASH}/{TRASH_ID}/restore"


class _Resp:
    def __init__(
        self,
        status_code: int,
        content: bytes = b"",
        json_body: object = None,
        headers: dict | None = None,
    ):
        self.status_code = status_code
        self.content = content
        self._json_body = json_body
        self.headers = headers or {"content-type": "application/json"}

    def json(self):
        if self._json_body is None:
            raise ValueError("no json body")
        return self._json_body

    @property
    def text(self) -> str:
        return self.content.decode("utf-8", "replace")


class _Client:
    """httpx.AsyncClient 替身：记录每次 (method, url, kwargs)。

    spec = [(url 子串, _Resp)]，按插入序首中。
    """

    def __init__(self, spec: list) -> None:
        self.spec = spec
        self.calls: list[tuple[str, str, dict]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a, **k):
        return False

    async def request(self, method: str, url: str, **k) -> _Resp:
        self.calls.append((method, url, k))
        for key, resp in self.spec:
            if key in url:
                return resp
        return _Resp(404)

    async def get(self, url, **k) -> _Resp:
        return await self.request("GET", url, **k)

    async def head(self, url, **k) -> _Resp:
        return await self.request("HEAD", url, **k)


@pytest.fixture
def prb(monkeypatch):
    state = {
        "controller_urls": [LAN],
        "controller_token": "ctok",
        "matrix_homeservers": ["http://matrix.example"],
        "matrix": {"user_id": "@me:matrix.example", "access_token": "mtok"},
    }

    def fake_load():
        return json.loads(json.dumps(state))

    monkeypatch.setattr(cfgmod, "load_config", fake_load)
    clients: list[_Client] = []
    spec: list = []  # [(url 子串, _Resp)]，测试填充

    def factory(*a, **k):
        c = _Client(spec)
        clients.append(c)
        return c

    patch_shared_name(monkeypatch, "GatedAsyncClient", factory)
    monkeypatch.setattr(router_mod, "_working_cache", {})
    return clients, spec


@pytest.fixture
def prb_two_addrs(monkeypatch):
    """双 Controller 地址（次地址带覆盖凭据）：验证 trash guard 的列表
    查询可跨地址 failover、且按地址套用 _headers_for 覆盖凭据。"""
    state = {
        "controller_urls": [
            LAN,
            {"url": WAN, "auth": {"type": "bearer", "token": "wantok"}},
        ],
        "controller_token": "ctok",
        "matrix_homeservers": ["http://matrix.example"],
        "matrix": {"user_id": "@me:matrix.example", "access_token": "mtok"},
    }

    def fake_load():
        return json.loads(json.dumps(state))

    monkeypatch.setattr(cfgmod, "load_config", fake_load)
    clients: list[_Client] = []
    spec: list = []

    def factory(*a, **k):
        c = _Client(spec)
        clients.append(c)
        return c

    patch_shared_name(monkeypatch, "GatedAsyncClient", factory)
    monkeypatch.setattr(router_mod, "_working_cache", {})
    return clients, spec


def _app():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(router_mod.build_router())
    # 301 断言必须关掉自动跟随：否则 TestClient 会跟到 /api/v1/...
    # （catch-all 看到 target="api" → 400），测试永远拿不到 302。
    return TestClient(app, follow_redirects=False)


def _last_call(clients: list[_Client]) -> tuple[str, str, dict]:
    for c in reversed(clients):
        if c.calls:
            return c.calls[-1]
    raise AssertionError("未记录到任何上游调用")


def _all_calls(clients: list[_Client]) -> list[tuple[str, str, dict]]:
    return [call for c in clients for call in c.calls]


def _trash_list(entries: list[dict]) -> _Resp:
    """trash 列表响应（Controller listTrash 形状：{"entries": [...]}）。"""
    return _Resp(
        200,
        json.dumps({"entries": entries}).encode(),
        {"entries": entries},
    )


def _arm_restore(spec: list, entries: list[dict] | None) -> None:
    """装配 restore 测试的 spec：restore 全 URL 必须先于 /trash 列表——
    _Client 按插入序首中，而 /trash 是 restore URL 的前缀。"""
    spec.append(
        (
            f"{LAN}{RESTORE}",
            _Resp(200, b'{"restored":true}', {"restored": True}),
        )
    )
    if entries is not None:
        spec.append((f"{LAN}{TRASH}", _trash_list(entries)))


# ── F1 尾斜杠 ──────────────────────────────────────────────────────────


def test_trailing_slash_preserved(prb):
    """T1：/controller/api/v1/humans/alice/files/ → 上游 path 保留 /files/ 结尾。"""
    clients, spec = prb
    spec.append((LAN, _Resp(401, b"")))
    with _app() as tc:
        tc.get(f"/controller{FILES}/")
    _m, u, _k = _last_call(clients)
    assert u == f"{LAN}{FILES}/", f"尾斜杠被吃掉: {u}"


def test_consecutive_slashes_still_collapsed(prb):
    """T1b：连续双斜杠仍被压成单个（含 path 自带前导 / 的畸形输入）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(401, b"")))
    with _app() as tc:
        tc.get("/controller//api//v1/humans/alice/files")
    _m, u, _k = _last_call(clients)
    assert u == f"{LAN}{FILES}", f"连续斜杠未压平: {u}"


# ── F2 Location 改写 ───────────────────────────────────────────────────


def test_location_same_origin_absolute_rewritten(prb):
    """T2：上游 301 同源绝对 Location → 代理内部路径，status/body 不变。"""
    clients, spec = prb
    body = b'<a href="/api/v1/humans/alice/files/">Moved Permanently</a>.'
    spec.append(
        (
            LAN,
            _Resp(
                301,
                body,
                headers={
                    "content-type": "text/html; charset=utf-8",
                    "location": f"{LAN}{FILES}/",
                },
            ),
        )
    )
    with _app() as tc:
        r = tc.get(f"/controller{FILES}")
    assert r.status_code == 301
    assert r.content == body
    assert r.headers.get("location") == f"/api/agentteams-proxy/controller{FILES}/"


def test_location_already_proxy_path_untouched(prb):
    """T2b：Location 已是 /api/agentteams-proxy/ 开头 → 原样，不重复加前缀。"""
    clients, spec = prb
    loc = f"/api/agentteams-proxy/controller{FILES}/"
    spec.append(
        (
            LAN,
            _Resp(
                301,
                b"moved",
                headers={"content-type": "text/plain", "location": loc},
            ),
        )
    )
    with _app() as tc:
        r = tc.get(f"/controller{FILES}")
    assert r.status_code == 301
    assert r.headers.get("location") == loc


def test_location_external_untouched(prb):
    """T3：外部域 Location → 原样透传，不改写。"""
    clients, spec = prb
    spec.append(
        (
            LAN,
            _Resp(
                302,
                b"see other",
                headers={"content-type": "text/plain", "location": "https://example.com/x"},
            ),
        )
    )
    with _app() as tc:
        r = tc.get(f"/controller{FILES}")
    assert r.status_code == 302
    assert r.headers.get("location") == "https://example.com/x"


# ── F3 请求体 ──────────────────────────────────────────────────────────


def test_binary_body_forwarded_with_content_type(prb):
    """T4：PUT octet-stream → 上游收到原始字节 + 原 Content-Type + Authorization。"""
    clients, spec = prb
    payload = b"\x00binary\xff"
    spec.append((LAN, _Resp(200, b'{"size":9}', {"size": 9})))
    with _app() as tc:
        r = tc.put(
            f"/controller{FILES}/probe-test.txt",
            content=payload,
            headers={"Content-Type": "application/octet-stream"},
        )
    assert r.status_code == 200
    _m, _u, k = _last_call(clients)
    assert k.get("content") == payload, "二进制体未原样转发"
    assert "json" not in k
    h = k.get("headers") or {}
    assert h.get("Content-Type") == "application/octet-stream"
    assert h.get("Authorization") == "Bearer ctok"


def test_json_body_unchanged(prb):
    """T5：PUT application/json → 上游收到 json=（解析后等值，不回归）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"ok":true}', {"ok": True})))
    with _app() as tc:
        r = tc.put(
            f"/controller{FILES}/probe-test.json",
            json={"a": 1},
        )
    assert r.status_code == 200
    _m, _u, k = _last_call(clients)
    assert k.get("json") == {"a": 1}, "JSON 体语义回归"
    assert "content" not in k


def test_bad_json_falls_back_to_raw_body(prb):
    """T6：CT 是 application/json 但内容不是 JSON → 上游收到原始字节，不是 None。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"ok":true}', {"ok": True})))
    with _app() as tc:
        r = tc.put(
            f"/controller{FILES}/probe-test.txt",
            content=b"not-json",
            headers={"Content-Type": "application/json"},
        )
    assert r.status_code == 200
    _m, _u, k = _last_call(clients)
    assert k.get("content") == b"not-json", "非法 JSON 未回退原始体"
    assert "json" not in k
    h = k.get("headers") or {}
    assert h.get("Content-Type") == "application/json"


# ── F4 条件写头透传（#429 共享文件动作 / #428 SHA 校验删除）─────────────


def test_controller_put_forwards_if_none_match(prb):
    """T7：PUT create-only 的 If-None-Match:* 必须到达 Controller（否则 428）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(204, b"")))
    with _app() as tc:
        r = tc.put(
            "/controller/api/v1/teams/alpha-team/shared-files/a.txt",
            content=b"hello",
            headers={
                "Content-Type": "application/octet-stream",
                "If-None-Match": "*",
            },
        )
    assert r.status_code == 204
    _m, _u, k = _last_call(clients)
    h = k.get("headers") or {}
    assert h.get("If-None-Match") == "*"
    assert h.get("Authorization") == "Bearer ctok"


def test_controller_delete_forwards_file_sha256(prb):
    """T8：DELETE 的 X-File-SHA256 必须到达 Controller（否则 412）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(204, b"")))
    digest = "a" * 64
    with _app() as tc:
        r = tc.delete(
            "/controller/api/v1/humans/alice/files/a.txt",
            headers={"X-File-SHA256": digest},
        )
    assert r.status_code == 204
    _m, _u, k = _last_call(clients)
    h = k.get("headers") or {}
    assert h.get("X-File-SHA256") == digest
    assert h.get("Authorization") == "Bearer ctok"


def test_controller_get_does_not_forward_conditional_headers(prb):
    """T9：GET 不转发条件头（本次只开放变更类方法，不改所有读缓存语义）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"entries":[]}')))
    with _app() as tc:
        r = tc.get(
            f"/controller{FILES}/a.txt",
            headers={"If-None-Match": "e1", "X-File-SHA256": "b" * 64},
        )
    assert r.status_code == 200
    _m, _u, k = _last_call(clients)
    h = k.get("headers") or {}
    assert "If-None-Match" not in h
    assert "X-File-SHA256" not in h


# ── F5 `.agent-exports` 只读写保护（#428；AT 1.3.1 服务端不拒绝本人写入）──


@pytest.mark.parametrize("method", ["put", "delete", "post"])
def test_agent_exports_write_blocked_403(prb, method):
    """human files 根级 `.agent-exports` 的变更方法 → 403，不转发上游。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"ok":true}')))
    with _app() as tc:
        args = ("/controller/api/v1/humans/alice/files/.agent-exports/report.md",)
        r = getattr(tc, method)(*args, **({} if method == "delete" else {"content": b"x"}))
    assert r.status_code == 403, r.text
    assert "read-only" in r.text
    assert not [c for c in clients if c.calls], "只读拦截不应拨号上游"


def test_agent_exports_read_allowed(prb):
    """GET `.agent-exports` 仍放行（Agent 文件只读视图要读列表/内容）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"entries":[]}')))
    with _app() as tc:
        r = tc.get("/controller/api/v1/humans/alice/files/.agent-exports/")
    assert r.status_code == 200
    assert _last_call(clients)[0] == "GET"


def test_normal_human_writes_still_forwarded(prb):
    """普通路径写入不受影响（只拦 `.agent-exports`）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"ok":true}')))
    with _app() as tc:
        r = tc.put(
            "/controller/api/v1/humans/alice/files/docs/a.txt",
            content=b"x",
            headers={"Content-Type": "application/octet-stream"},
        )
    assert r.status_code == 200
    _m, u, _k = _last_call(clients)
    assert u.endswith("/api/v1/humans/alice/files/docs/a.txt")


# ── F6 `.agent-exports` 路径归一（A1）──────────────────────────────────
#
# A1 根因：旧 `_is_agent_exports_write` 只做一次 unquote，不解析 `.`/`..`、
# 反斜杠与多重编码。Controller 的 Go mux/文件路径校验会把 `..` 归一后再
# 落盘，于是 `docs/../.agent-exports/x` 这类路径能绕过正则。下面同时用
# TestClient（会把字面 `..`/`.` 提前归一，故必须带编码变体）与纯函数
# （直接喂字面点段/反斜杠）两侧覆盖。


@pytest.mark.parametrize(
    "path",
    [
        # 字面点段（TestClient 会先归一成 /files/.agent-exports/...）
        "/controller/api/v1/humans/alice/files/docs/../.agent-exports/report.md",
        "/controller/api/v1/humans/alice/files/./.agent-exports/report.md",
        # 连续斜杠
        "/controller/api/v1/humans/alice/files//.agent-exports/report.md",
        # 编码点段（到 handler 仍是 ../ 或 ./）
        "/controller/api/v1/humans/alice/files/docs/%2e%2e/.agent-exports/report.md",
        "/controller/api/v1/humans/alice/files/%2e/.agent-exports/report.md",
        "/controller/api/v1/humans/alice/files/docs/%252e%252e/.agent-exports/report.md",
        # 编码的 `.agent-exports` 本身
        "/controller/api/v1/humans/alice/files/%2eagent-exports/report.md",
        # 反斜杠（字面与编码）视作分隔符：docs\..\.agent-exports
        "/controller/api/v1/humans/alice/files/docs\\..\\.agent-exports\\report.md",
        "/controller/api/v1/humans/alice/files/docs%5C..%5C.agent-exports%5Creport.md",
        # 编码斜杠构造成点段
        "/controller/api/v1/humans/alice/files%2Fdocs%2F..%2F.agent-exports%2Freport.md",
    ],
)
def test_agent_exports_write_blocks_normalized_variants(prb, path):
    """归一后命中根级 `.agent-exports` 的写入变体 → 403 且不拨号上游。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"ok":true}')))
    with _app() as tc:
        r = tc.put(path, content=b"x")
    assert r.status_code == 403, f"{path} 未被拦截: {r.status_code} {r.text}"
    assert "read-only" in r.text
    assert not _all_calls(clients), f"{path} 被拦截仍拨号上游"


def test_agent_exports_write_delete_blocks_encoded_dot_segment(prb):
    """DELETE 同样走归一化 guard；`..` 不能在 DELETE 上绕过。"""
    clients, spec = prb
    spec.append((LAN, _Resp(204, b"")))
    with _app() as tc:
        r = tc.delete(
            "/controller/api/v1/humans/alice/files/docs/%2e%2e/"
            ".agent-exports/report.md"
        )
    assert r.status_code == 403, r.text
    assert not _all_calls(clients)


def test_agent_exports_guard_pure_normalization():
    """纯函数侧直接喂字面点段/反斜杠/多重编码（不依赖客户端归一）。"""
    blocked = [
        "/api/v1/humans/alice/files/docs/../.agent-exports/x",
        "/api/v1/humans/alice/files/./.agent-exports/x",
        "/api/v1/humans/alice/files//.agent-exports/x",
        "/api/v1/humans/alice/files/sub/../../files/.agent-exports/x",
        "/api/v1/humans/alice/files/docs\\..\\.agent-exports\\x",
        "/api/v1/humans/alice/files\\.agent-exports\\x",
        "/api/v1/humans/alice/files/docs/%2e%2e/.agent-exports/x",
        "/api/v1/humans/alice/files/docs/%252e%252e/.agent-exports/x",
        "/api/v1/humans/alice/files/%2eagent-exports/x",
        "/api/v1/humans/alice/files/.agent-exports",
    ]
    for p in blocked:
        assert approval_api._is_agent_exports_write("PUT", p), p
        assert approval_api._is_agent_exports_write("DELETE", p), p
    # 读方法恒放行
    assert not approval_api._is_agent_exports_write(
        "GET", "/api/v1/humans/alice/files/.agent-exports/x"
    )
    # 安全路径与嵌套 .agent-exports 不误伤（只保护根级）
    assert not approval_api._is_agent_exports_write(
        "PUT", "/api/v1/humans/alice/files/docs/a.txt"
    )
    assert not approval_api._is_agent_exports_write(
        "PUT", "/api/v1/humans/alice/files/docs/.agent-exports/x"
    )
    # 越出 files/ 再落到根级 .agent-exports 的路径仍命中
    assert approval_api._is_agent_exports_write(
        "PUT", "/api/v1/humans/alice/files/../../alice/files/.agent-exports/x"
    )


@pytest.mark.parametrize(
    "path",
    [
        "/controller/api/v1/humans/alice/files/.agent-exports/",
        "/controller/api/v1/humans/alice/files/docs/%2e%2e/.agent-exports/",
        "/controller/api/v1/humans/alice/files/docs\\..\\.agent-exports\\",
    ],
)
def test_agent_exports_read_allowed_normalized(prb, path):
    """读（GET）即使路径归一后指向 `.agent-exports` 仍放行（只读视图）。"""
    clients, spec = prb
    spec.append((LAN, _Resp(200, b'{"entries":[]}')))
    with _app() as tc:
        r = tc.get(path)
    assert r.status_code == 200, r.text
    calls = _all_calls(clients)
    assert calls and calls[-1][0] == "GET"


# ── F7 回收站恢复 guard（A1）──────────────────────────────────────────
#
# 恢复请求 URL 只有 trash id，原路径在 Controller trash 列表里。guard 在
# 转发前用同一上游凭据 GET `/api/v1/humans/{name}/trash`，按 id 找原
# path：归一后位于根 `.agent-exports` → 403 不转发恢复；列表失败/条目
# 无法确认 → 502 fail-closed；安全路径正常转发；列表成功但 id 不存在 →
# 转发由上游按 404 处理（取舍见证据）。


@pytest.mark.parametrize(
    "orig_path",
    [
        "files/.agent-exports/report.md",
        "files/docs/../.agent-exports/report.md",
        "files\\docs\\..\\.agent-exports\\report.md",
        "files/%2eagent-exports/report.md",
    ],
)
@pytest.mark.parametrize("query", ["", "?overwrite=1"])
def test_trash_restore_protected_path_blocked_403(prb, orig_path, query):
    """原路径归一后位于根 `.agent-exports` → 403，不转发恢复 POST。"""
    clients, spec = prb
    _arm_restore(spec, [{"id": TRASH_ID, "path": orig_path}])
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}{query}")
    assert r.status_code == 403, f"{orig_path}{query}: {r.status_code} {r.text}"
    assert "read-only" in r.text
    calls = _all_calls(clients)
    assert any(
        m == "GET" and u == f"{LAN}{TRASH}" for m, u, _ in calls
    ), "guard 应先用同上游 trash 列表确认原路径"
    assert not [c for c in calls if c[0] == "POST"], "受保护路径不得转发恢复 POST"


def test_trash_restore_safe_path_forwarded(prb):
    """安全原路径：查询列表后正常转发恢复；`?overwrite=1` 原样保留。"""
    clients, spec = prb
    _arm_restore(spec, [{"id": TRASH_ID, "path": "files/docs/a.txt"}])
    with _app() as tc:
        r = tc.post(
            f"/controller{RESTORE}?overwrite=1",
            headers={"If-Match": '"e1"'},
        )
    assert r.status_code == 200, r.text
    calls = _all_calls(clients)
    assert calls[0][0] == "GET" and calls[0][1] == f"{LAN}{TRASH}"
    probe_headers = calls[0][2].get("headers") or {}
    assert probe_headers.get("Authorization") == "Bearer ctok"
    assert "If-Match" not in probe_headers, "条件写头不应带给列表 GET"
    posts = [c for c in calls if c[0] == "POST"]
    assert len(posts) == 1
    assert posts[0][1] == f"{LAN}{RESTORE}?overwrite=1", "overwrite 查询参数未保留"
    post_headers = posts[0][2].get("headers") or {}
    assert post_headers.get("Authorization") == "Bearer ctok"
    assert post_headers.get("If-Match") == '"e1"'


def test_trash_restore_unrelated_get_is_not_guarded(prb):
    """GET trash 列表/文件读取不进入 restore guard（不额外查列表/不拦读）。"""
    clients, spec = prb
    spec.append((LAN, _trash_list([])))
    with _app() as tc:
        r = tc.get(f"/controller{TRASH}")
    assert r.status_code == 200, r.text
    calls = _all_calls(clients)
    assert [(m, u) for m, u, _ in calls] == [("GET", f"{LAN}{TRASH}")]


@pytest.mark.parametrize("list_status", [401, 404, 500])
def test_trash_restore_list_failure_fail_closed(prb, list_status):
    """trash 列表查询失败 → 502 明确错误，fail-closed 不转发恢复。"""
    clients, spec = prb
    spec.append(
        (f"{LAN}{RESTORE}", _Resp(200, b'{"restored":true}', {"restored": True}))
    )
    spec.append(
        (f"{LAN}{TRASH}", _Resp(list_status, b'{"message":"list failed"}'))
    )
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}")
    assert r.status_code == 502, f"list {list_status}: {r.status_code} {r.text}"
    assert "无法确认回收站条目原路径" in r.text
    assert "已拒绝恢复" in r.text
    assert not [c for c in _all_calls(clients) if c[0] == "POST"], (
        "列表查询失败不得静默放行恢复"
    )


@pytest.mark.parametrize(
    "bad_resp",
    [
        _Resp(200, b"not-json"),
        _Resp(200, b'{"entries":"oops"}', {"entries": "oops"}),
        _Resp(200, b'{"other":[]}', {"other": []}),
    ],
)
def test_trash_restore_list_malformed_fail_closed(prb, bad_resp):
    """列表 200 但响应不可解析/形状不对 → 502，不转发恢复。"""
    clients, spec = prb
    spec.append(
        (f"{LAN}{RESTORE}", _Resp(200, b'{"restored":true}', {"restored": True}))
    )
    spec.append((f"{LAN}{TRASH}", bad_resp))
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}")
    assert r.status_code == 502, r.text
    assert "无法确认回收站条目原路径" in r.text
    assert not [c for c in _all_calls(clients) if c[0] == "POST"]


def test_trash_restore_list_transport_error_fail_closed(prb, monkeypatch):
    """列表探测传输层错误（同址重试一次仍失败）→ 502，不转发恢复。"""
    _clients, spec = prb
    spec.append(
        (f"{LAN}{RESTORE}", _Resp(200, b'{"restored":true}', {"restored": True}))
    )
    attempts: list[tuple[str, str]] = []

    class _DownClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a, **k):
            return False

        async def get(self, url, **k):
            attempts.append(("GET", url))
            raise httpx.ConnectError("Connection refused")

        async def request(self, method, url, **k):
            attempts.append((method, url))
            raise AssertionError("列表失败后不得转发恢复")

    monkeypatch.setattr(
        approval_api, "GatedAsyncClient", lambda *a, **k: _DownClient()
    )
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}")
    assert r.status_code == 502, r.text
    assert "无法确认回收站条目原路径" in r.text
    assert [m for m, _ in attempts] == ["GET", "GET"], "应同址重试一次后失败"


@pytest.mark.parametrize(
    "entry",
    [
        {"id": TRASH_ID},  # path 缺失
        {"id": TRASH_ID, "path": ""},  # path 空
        {"id": TRASH_ID, "path": "etc/passwd"},  # 不在 files/ 下
        {"id": TRASH_ID, "path": "files/../../etc/passwd"},  # 越界
    ],
)
def test_trash_restore_unconfirmable_entry_fail_closed(prb, entry):
    """列表命中 id 但原路径无法确认 → 502（fail-closed）；不得当作安全放行。"""
    clients, spec = prb
    _arm_restore(spec, [entry])
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}")
    assert r.status_code == 502, f"{entry}: {r.status_code} {r.text}"
    assert "无法确认回收站条目原路径" in r.text
    assert not [c for c in _all_calls(clients) if c[0] == "POST"]


def test_trash_restore_absent_id_forwarded_for_upstream_404(prb):
    """列表成功但 id 不存在 → 转发给上游按 404 处理（明确取舍，见证据）。"""
    clients, spec = prb
    spec.append(
        (
            f"{LAN}{RESTORE}",
            _Resp(404, b'{"message":"trash entry not found"}'),
        )
    )
    spec.append(
        (f"{LAN}{TRASH}", _trash_list([{"id": "20260101T000000Z-00000000",
                                       "path": "files/docs/a.txt"}]))
    )
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}")
    assert r.status_code == 404, r.text
    calls = _all_calls(clients)
    assert [c[0] for c in calls] == ["GET", "POST"]
    assert calls[-1][1] == f"{LAN}{RESTORE}"


def test_trash_restore_list_failover_uses_second_address(prb_two_addrs):
    """首地址列表 500 → 换次地址 200 安全条目；恢复优先用同一地址，
    且两地址分别套用 _headers_for 的覆盖凭据。"""
    clients, spec = prb_two_addrs
    spec.append(
        (f"{WAN}{RESTORE}", _Resp(200, b'{"restored":true}', {"restored": True}))
    )
    spec.append((f"{LAN}{TRASH}", _Resp(500, b'{"message":"down"}')))
    spec.append(
        (f"{WAN}{TRASH}", _trash_list([{"id": TRASH_ID, "path": "files/docs/a.txt"}]))
    )
    with _app() as tc:
        r = tc.post(f"/controller{RESTORE}")
    assert r.status_code == 200, r.text
    calls = _all_calls(clients)
    assert [(m, u) for m, u, _ in calls] == [
        ("GET", f"{LAN}{TRASH}"),
        ("GET", f"{WAN}{TRASH}"),
        ("POST", f"{WAN}{RESTORE}"),
    ]
    assert (calls[0][2].get("headers") or {}).get("Authorization") == "Bearer ctok"
    assert (calls[1][2].get("headers") or {}).get("Authorization") == "Bearer wantok"
    assert (calls[2][2].get("headers") or {}).get("Authorization") == "Bearer wantok"
