# -*- coding: utf-8 -*-
"""ETag 归一/匹配单测（P2-12：conditional 单一实现）。

file_sync_engine 的 Controller 响应头带引号、manifest 存裸 hex；
canonical_etag 统一剥弱标记与双引号；etag_matches 保持 RFC 7232 列表/通配
语义不变。
"""
from __future__ import annotations

from agentteams_connector.conditional import canonical_etag, etag_matches


def test_canonical_etag_strips_weak_and_quotes():
    assert canonical_etag('"dab1d573"') == "dab1d573"
    assert canonical_etag('W/"dab1d573"') == "dab1d573"
    assert canonical_etag("dab1d573") == "dab1d573"
    assert canonical_etag("  W/\"abc\"  ") == "abc"
    assert canonical_etag("") == ""
    assert canonical_etag(None) == ""


def test_etag_matches_keeps_rfc7232_semantics():
    assert etag_matches("*", '"abc"') is True
    assert etag_matches('"abc"', '"abc"') is True
    assert etag_matches('W/"abc"', '"abc"') is True
    assert etag_matches('"x", W/"abc"', '"abc"') is True
    assert etag_matches('"x"', '"abc"') is False
    assert etag_matches("", '"abc"') is False
