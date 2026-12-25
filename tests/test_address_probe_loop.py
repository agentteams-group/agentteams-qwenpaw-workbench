# -*- coding: utf-8 -*-
"""address_probe 后台循环回归：Event.wait(timeout) 曾经在首次调度抛
TypeError，导致地址自动重排循环从未真正运行。

本测试让 _run 在首轮探测后立即置 stop，断言探测实际发生且循环正常退出。
"""
from __future__ import annotations

import asyncio

import pytest

from agentteams_connector import address_probe as ap
from agentteams_connector import config as cfgmod
from agentteams_connector import selfcheck


@pytest.mark.asyncio
async def test_address_probe_run_reaches_first_round(monkeypatch):
    monkeypatch.setattr(ap, "_STARTUP_DELAY", 0.0)
    monkeypatch.setattr(ap, "_stop_event", asyncio.Event())
    monkeypatch.setattr(ap, "_running", False)
    monkeypatch.setattr(ap, "_stable_count", 0)
    calls: list[str] = []

    async def fake_refresh(cfg, kinds):
        calls.append(",".join(kinds))
        ap._stop_event.set()
        return {"controller": "http://b.test"}

    monkeypatch.setattr(
        cfgmod,
        "load_config",
        lambda: {
            "controller_urls": ["http://a.test", "http://b.test"],
            "matrix_homeservers": [],
            "sglang": {"urls": []},
        },
    )
    monkeypatch.setattr(selfcheck, "refresh_effective", fake_refresh)
    monkeypatch.setattr(
        selfcheck, "_working_cache", lambda: {"controller": "http://b.test"}
    )
    await asyncio.wait_for(ap._run(), timeout=2.0)
    assert calls == ["controller"]
