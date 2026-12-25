# -*- coding: utf-8 -*-
"""以当前 Matrix 用户身份直拨 Controller 的只读 BFF 助手。

room usage（Controller 1.3.1 ``/chat/usage``）与头像预设目录
（``/avatars/presets``、``/avatars/presets/{id}``）都要求「当前登录
人类」的 Matrix bearer（Controller 侧按 caller.MatrixUserID 判权限），
因此本助手与 secure-input 同口径：

- 凭据恒为 ``cfg.matrix.access_token``（不使用显式 controller token /
  保存的入口管理员凭据替代人类身份）；
- 地址按 ``router._ordered_addresses(cfg, "controller")`` 顺序尝试，
  仅地址相关/瞬时失败（``should_failover_status``：401/403/408/429、5xx）
  换下一个地址；确定性 4xx（400/404/405…）地址无关，原样返回；
- 每地址凭据经 ``router._headers_for``（地址配置覆盖 basic/bearer 时
  整体替换 Authorization，与全部 controller 拨号点同策略）；
- 不跟随 3xx、不写日志、不缓存响应体；返回 ``(status, body, content_type)``。

调用方负责把上游状态映射成自己的错误契约（如 usage 的 404 →
``{available:false}``）。
"""
from __future__ import annotations

from typing import Tuple

from fastapi import HTTPException

DEFAULT_TIMEOUT_SECONDS = 8.0

_Result = Tuple[int, bytes, str]


async def matrix_controller_get(
    path: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    accept: str = "application/json",
) -> _Result:
    """用当前 Matrix 用户 token GET Controller 路径（含查询串）。"""
    # 惰性导入：测试逐测 monkeypatch config.load_config / router 拨号点，
    # 与 secure_input_api 同款（模块顶层不绑定具体函数对象）。
    from .. import config as config_mod
    from .. import ctl_client
    from .. import router as router_mod

    cfg = config_mod.load_config()
    matrix = cfg.get("matrix") or {}
    token = str(matrix.get("access_token") or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="Matrix credential required")

    # 无地址与 502 文案保持原样（拨号/failover 本身唯一实现在 ctl_client）。
    if not router_mod._ordered_addresses(cfg, "controller"):
        raise HTTPException(status_code=502, detail="Controller address not configured")

    status, content, content_type = await ctl_client.ctl_request_raw(
        "GET",
        path,
        token,
        headers={"Accept": accept},
        timeout=timeout,
    )
    if status == 0:
        raise HTTPException(status_code=502, detail="Controller unreachable")
    return status, content, content_type
