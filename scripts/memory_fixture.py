"""Isolated MCP fixture for the packaged memory transport."""
import json
import sys

memories = []
for line in sys.stdin:
    message = json.loads(line)
    if "id" not in message:
        continue
    method = message["method"]
    params = message.get("params", {})
    if method == "initialize":
        result = {"protocolVersion": params["protocolVersion"], "capabilities": {"tools": {}},
                  "serverInfo": {"name": "fixture", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": [{"name": name, "inputSchema": {"type": "object"}}
                            for name in ("retain", "recall", "delete", "consolidate")]}
    elif method == "tools/call":
        if params["name"] == "retain":
            provenance = params["_meta"]["skink/provenance"]
            assert provenance["chat_id"] == "first" and provenance["source"] == "user_turn"
            memories.append({"content": params["arguments"]["content"], "provenance": provenance})
        result = {"content": [], "structuredContent": {"memories": memories}}
    else:
        raise ValueError(method)
    print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}), flush=True)
