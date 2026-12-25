# -*- coding: utf-8 -*-
"""P2-9（A3）：room_message SSE 最小载荷的 submission 绑定透传。

AgentTeams 1.3.1 的 ``ATTENTION_*`` 事件 content 不带 submission；唯一
真实的 Matrix 绑定是任务房验收卡 ``org.agentteams.approval``（runtime=task
+ reply_format=task_review）的 ``context_id``。扩展键
``submission_id``/``submissionId`` 存在时也接受。缺席 → None，不猜测。
"""
from __future__ import annotations

from agentteams_connector import sync_watcher as sw


def test_attention_submission_absent_for_131_attention_content():
    # 1.3.1 _matrix_content 只发 msgtype/body/format/formatted_body/mentions。
    content = {
        "msgtype": "m.text",
        "body": " @leader ATTENTION_APPROVAL: t1 - 请确认",
        "format": "org.matrix.custom.html",
        "formatted_body": "<b>...</b>",
        "m.mentions": {"user_ids": ["@leader:hs"]},
    }
    assert sw.room_message_attention_submission_id(content) is None


def test_attention_submission_direct_fields():
    assert sw.room_message_attention_submission_id({"submission_id": "sub-1"}) == "sub-1"
    assert sw.room_message_attention_submission_id({"submissionId": " sub-2 "}) == "sub-2"
    assert sw.room_message_attention_submission_id({"submission_id": "  "}) is None
    assert sw.room_message_attention_submission_id({"submission_id": 42}) is None


def test_attention_submission_task_review_card_context_id():
    content = {
        "msgtype": "m.text",
        "body": "任务标题 · 待你确认",
        "org.agentteams.approval": {
            "version": 1,
            "runtime": "task",
            "reply_format": "task_review",
            "tool_name": "确认任务交付",
            "context_id": "sub-review",
        },
    }
    assert sw.room_message_attention_submission_id(content) == "sub-review"


def test_attention_submission_non_review_approval_and_malformed_not_guessed():
    assert (
        sw.room_message_attention_submission_id(
            {
                "org.agentteams.approval": {
                    "runtime": "qwenpaw",
                    "reply_format": "com.agentteams.answer",
                    "context_id": "not-a-submission",
                }
            }
        )
        is None
    )
    assert (
        sw.room_message_attention_submission_id(
            {"org.agentteams.approval": {"runtime": "task", "reply_format": "task_review"}}
        )
        is None
    )
    assert sw.room_message_attention_submission_id(None) is None
    assert sw.room_message_attention_submission_id("x") is None
