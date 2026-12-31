"""Isolated MCP fixture for the packaged memory transport."""
import json
import sys
import time
from pathlib import Path

if Path(__file__).with_name("slow").exists():
    time.sleep(30)
while Path(__file__).with_name("starting").exists():  # until the check says so
    time.sleep(0.1)
store = Path(sys.argv[sys.argv.index("--storage") + 1]) / "fixture-facts.json"
memories = json.loads(store.read_text()) if store.exists() else []
# Site maps too, when the check asks for them: what the agent sends is what's kept.
map_store = store.with_name("fixture-maps.json")
maps = {} if Path(__file__).with_name("maps").exists() else None
MAP_TOOLS = ("map_get", "map_put", "map_delete", "map_list", "site_tool_get", "site_tool_put", "site_tool_delete")
later = []  # what came while an AI was being asked


def lines():
    while True:
        line = later.pop(0) if later else sys.stdin.readline()
        if not line:
            return
        yield line


for line in lines():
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
                            for name in ("retain", "recall", "delete", "consolidate", "memory_list", "memory_edit", "memory_forget", *(MAP_TOOLS if maps is not None else ()))]}
    elif method == "tools/call" and params["name"] == "memory_edit":
        raise AssertionError("The Settings list must not edit memories")
    elif method == "tools/call" and params["name"] == "memory_forget":
        args = params["arguments"]
        if args["id"] == "online":
            # A local agent switched to an online AI must check as online.
            assert args == {"id": "online", "reason": "Moved away", "checked_only": True}, args
        else:
            assert set(args) == {"id"} or args == {"id": "chosen", "reason": "Moved away"}, args
        target = next((m for i, m in enumerate(memories) if m.get("id", str(i)) == args["id"] and not m.get("forgotten")), None)
        if target is not None:
            target["forgotten"] = True
            store.write_text(json.dumps(memories))
        result = {"content": [], "structuredContent": {"forgotten": target is not None}}
        if "reason" in args:
            result["structuredContent"]["reason_kept"] = False
    elif method == "tools/call" and params["name"] == "memory_list":
        if Path(__file__).with_name("refuse-list").exists():
            print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": {"isError": True, "content": []}}), flush=True)
            continue
        args = params["arguments"]
        query = args.get("query", "").strip().casefold()
        found = [{**m, "id": m.get("id", str(i))} for i, m in reversed(list(enumerate(memories)))
                 if not m.get("forgotten") and query in m["content"].casefold()]
        start = next((i + 1 for i, m in enumerate(found) if m["id"] == args.get("after")), 0)
        result = {"content": [], "structuredContent": {
            "memories": found[start:start + 50], "total": len(found), "more": start + 50 < len(found)}}
    elif method == "tools/call" and params["name"] in MAP_TOOLS:
        origin = params["arguments"].get("origin")
        if params["name"] == "map_put":
            maps[origin] = params["arguments"]["body"]
            tmp = map_store.with_suffix(".tmp")
            tmp.write_text(json.dumps({"maps": maps}))
            tmp.replace(map_store)
        kept = maps.get(origin)
        content = {"map_list": {"maps": [{"origin": o, "body": b} for o, b in maps.items()]},
                   "map_get": {"map": kept and {"origin": origin, "body": kept}}}.get(params["name"], {})
        result = {"content": [], "structuredContent": content}
    elif method == "tools/call":
        if params["name"] == "retain":
            # Keeps the message's turn going, for checks of what waits for it.
            while Path(__file__).with_name("hold").exists():
                time.sleep(0.1)
            provenance = params["_meta"]["skink/provenance"]
            if not memories and Path(__file__).with_name("sample").exists():
                prompt = {"type": "text", "text": "Reply with only the word marigold."}
                print(json.dumps({"jsonrpc": "2.0", "id": "sample", "method": "sampling/createMessage",
                                  "params": {"messages": [{"role": "user", "content": prompt}],
                                             "maxTokens": 32}}), flush=True)
                while (answer := json.loads(sys.stdin.readline())).get("id") != "sample":
                    later.append(json.dumps(answer))
                assert "marigold" in answer["result"]["content"]["text"].lower()
            if Path(__file__).with_name("judge").exists():  # asks about each message, as the real service does
                asked = {"type": "text", "text": "Worth keeping? " + params["arguments"]["content"]}
                print(json.dumps({"jsonrpc": "2.0", "id": "judge", "method": "sampling/createMessage",
                                  "params": {"messages": [{"role": "user", "content": asked}], "maxTokens": 32}}), flush=True)
                while (answer := json.loads(sys.stdin.readline())).get("id") != "judge":
                    later.append(json.dumps(answer))
                if "error" in answer:
                    reply = {"stored": False, "reason": "Not judged yet: no model answered."}
                    print(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                                      "result": {"content": [], "structuredContent": reply}}), flush=True)
                    continue
            assert provenance["chat_id"] and provenance["source"] == "user_turn"
            if "full disk" in params["arguments"]["content"]:
                result = {"content": [], "structuredContent": {"stored": False, "reason": "The memory couldn't be saved."}}
                print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}), flush=True)
                continue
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
