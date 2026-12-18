"""Offline Codex CLI for the isolated provider-switch test."""
import json
import sys
from pathlib import Path


def send(**event):
    print(json.dumps(event), flush=True)


for line in sys.stdin:
    req = json.loads(line)
    if "id" not in req:
        continue
    result = {
        "initialize": {},
        "account/read": {"account": {"type": "chatgpt"}},
        "config/read": {"config": {"mcp_servers": {}}},
        "model/list": {"data": [{"model": "fixture", "isDefault": True}]},
        "thread/start": {"thread": {"id": "fixture"}},
        "turn/start": {"turn": {"id": "1"}},
    }[req["method"]]
    send(id=req["id"], result=result)
    if req["method"] == "turn/start":
        with Path("inputs").open("a") as log:
            print(req["params"]["input"][0]["text"], file=log)
        send(method="item/agentMessage/delta", params={
            "threadId": "fixture", "turnId": "1",
            "delta": json.dumps({"action": "", "arguments": "", "text": "orchid"}),
        })
        send(method="turn/completed", params={
            "threadId": "fixture", "turn": {"id": "1", "status": "completed"},
        })
