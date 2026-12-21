from __future__ import annotations

from typing import Any

import httpx


def _headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Token {token}",
        "Content-Type": "application/json",
    }


def test_siyuan_connection(base_url: str, token: str) -> dict[str, Any]:
    if not base_url or not token:
        return {"ok": False, "message": "请先填写 SiYuan URL 和 API Token。"}
    url = base_url.rstrip("/") + "/api/notebook/lsNotebooks"
    try:
        resp = httpx.post(url, headers=_headers(token), json={}, timeout=8.0)
        data = resp.json()
        if data.get("code") == 0:
            notebooks = [
                {"id": nb.get("id"), "name": nb.get("name"), "closed": nb.get("closed", False)}
                for nb in (data.get("data", {}).get("notebooks") or [])
            ]
            return {
                "ok": True,
                "message": f"思源笔记连接成功，共发现 {len(notebooks)} 个笔记本。",
                "notebooks": notebooks,
            }
        return {"ok": False, "message": f"思源返回异常：{data.get('msg', '未知错误')}"}
    except Exception as exc:
        return {"ok": False, "message": f"无法连接到思源笔记（请确认客户端已打开）：{exc}"}


def push_markdown_to_siyuan(
    base_url: str,
    token: str,
    notebook_id: str,
    doc_path: str,
    markdown: str,
) -> dict[str, Any]:
    if not base_url or not token or not notebook_id:
        return {"ok": False, "message": "请先在设置页填写思源 URL、Token 和目标笔记本 ID。"}
    url = base_url.rstrip("/") + "/api/filetree/createDocWithMd"
    payload = {
        "notebook": notebook_id,
        "path": doc_path,
        "markdown": markdown,
    }
    try:
        resp = httpx.post(url, headers=_headers(token), json=payload, timeout=10.0)
        data = resp.json()
        if data.get("code") == 0:
            return {
                "ok": True,
                "message": f"已成功推送到思源笔记：{doc_path}",
                "doc_id": data.get("data"),
            }
        return {"ok": False, "message": f"推送失败：{data.get('msg', '未知错误')}"}
    except Exception as exc:
        return {"ok": False, "message": f"推送到思源笔记失败：{exc}"}
