"""Isolated MCP fixture for the packaged memory transport."""
import json
import sys
from pathlib import Path

store = Path(sys.argv[sys.argv.index("--storage") + 1]) / "fixture-facts.json"
memories = json.loads(store.read_text()) if store.exists() else []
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
            if not memories and Path(__file__).with_name("sample").exists():
                prompt = {"type": "text", "text": "Reply with only the word marigold."}
                print(json.dumps({"jsonrpc": "2.0", "id": "sample", "method": "sampling/createMessage",
                                  "params": {"messages": [{"role": "user", "content": prompt}],
                                             "maxTokens": 32}}), flush=True)
                answer = json.loads(next(sys.stdin))
                assert "marigold" in answer["result"]["content"]["text"].lower()
            assert provenance["chat_id"] and provenance["source"] == "user_turn"
            memories.append({"content": params["arguments"]["content"], "provenance": provenance})
            tmp = store.with_suffix(".tmp")
            tmp.write_text(json.dumps(memories))
            tmp.replace(store)
        if params["name"] == "delete":
            memories = [m for m in memories if params["arguments"]["query"] not in m["content"]]
            store.write_text(json.dumps(memories))
            result = {"content": [], "structuredContent": {"result": "Forgotten"}}
        else:
            result = {"content": [], "structuredContent": {"memories": memories}}
    else:
        raise ValueError(method)
    print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}), flush=True)
