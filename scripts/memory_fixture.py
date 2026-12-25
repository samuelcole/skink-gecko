"""Isolated MCP fixture for the packaged memory transport."""
import json
import sys
import time
from pathlib import Path

if Path(__file__).with_name("slow").exists():
    time.sleep(30)
store = Path(sys.argv[sys.argv.index("--storage") + 1]) / "fixture-facts.json"
memories = json.loads(store.read_text()) if store.exists() else []
# Site maps too, when the check asks for them: what the agent sends is what's kept.
map_store = store.with_name("fixture-maps.json")
maps = {} if Path(__file__).with_name("maps").exists() else None
MAP_TOOLS = ("map_get", "map_put", "map_delete", "map_list", "site_tool_get", "site_tool_put", "site_tool_delete")
# The person's own list (skink-memory's CONTRACT.md). Oldest first here; a
# retired memory keeps its place, so a page can go on from it.
LIST_TOOLS = ("memory_list", "memory_edit", "memory_forget", "memory_restore")


def save():
    tmp = store.with_suffix(".tmp")
    tmp.write_text(json.dumps(memories))
    tmp.replace(store)


def view(memory):
    return {key: memory[key] for key in ("id", "content", "provenance", "checked") if key in memory}


def person_list(name, args, meta):
    shown = lambda memory: not any(memory.get(why) for why in ("forgotten", "replaced", "request"))
    if name == "memory_list":
        newest = memories[::-1]
        start = next((i + 1 for i, m in enumerate(newest) if m["id"] == args["after"]), len(newest)) if "after" in args else 0
        found = lambda some: [m for m in some if shown(m) and args.get("query", "").strip().casefold() in m["content"].casefold()]
        rest, limit = found(newest[start:]), args.get("limit", 50)
        return {"memories": [view(m) for m in rest[:limit]], "total": len(found(newest)), "more": len(rest) > limit}
    memory = next((m for m in memories if m["id"] == args["id"]), None)
    if name == "memory_restore":
        back = memory if memory and not memory.get("replaced") and memory.pop("forgotten", False) else None
        save()
        return {"memory": back and view(back)}
    there = bool(memory) and shown(memory)
    if name == "memory_forget":
        if there:
            memory.update(forgotten=True, reason=args.get("reason"))
            save()
        return {"forgotten": there}
    assert meta["skink/provenance"]["source"] == "user_turn" and 0 < len(args["content"]) <= 4000
    if not there:
        return {"memory": None}
    if args["content"] == memory["content"]:
        return {"memory": view(memory)}
    memory["replaced"] = True
    # As if an AI had found one.
    checked = {} if "password" in args["content"] else {"checked": True}
    memories.append({"id": f"m{len(memories)}", "content": args["content"], "provenance": meta["skink/provenance"], **checked})
    save()
    return {"memory": view(memories[-1])}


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
        # The agent sends late: true only to a service that knows it.
        result = {"tools": [{"name": name, "inputSchema": {"type": "object", **({"properties": {"late": {"type": "boolean"}}} if name == "retain" else {})}}
                            for name in ("retain", "recall", "delete", "consolidate", *LIST_TOOLS, *(MAP_TOOLS if maps is not None else ()))]}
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
    elif method == "tools/call" and params["name"] in LIST_TOOLS:
        if Path(__file__).with_name("refuse").exists():
            print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": {"isError": True, "content": []}}), flush=True)
            continue
        result = {"content": [], "structuredContent": person_list(params["name"], params["arguments"], params.get("_meta", {}))}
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
                answer = json.loads(next(sys.stdin))
                assert "marigold" in answer["result"]["content"]["text"].lower()
            assert provenance["chat_id"] and provenance["source"] == "user_turn"
            # Said once more, a forgotten one is no longer forgotten.
            said = lambda words: words.split(" CALL ")[0]
            late = params["arguments"].get("late") is True
            again = [m for m in memories if not late and m.get("forgotten") and said(m["content"]) == said(params["arguments"]["content"])]
            for m in again:
                del m["forgotten"]
            # "Forget the wool hats." marks what has those words, and the person's
            # list doesn't show the asking.
            words = said(params["arguments"]["content"])
            about = words.removeprefix("Forget the ").rstrip(".") if words.startswith("Forget the ") else None
            for m in memories:
                if about and about in m["content"] and not m.get("request"):
                    m["forgotten"] = True
            # Typed before something newer was said or changed: only what it asks to
            # forget still counts.
            if late and not about:
                print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": {"content": [], "structuredContent": {
                    "stored": False, "reason": "Too late: something newer was said or changed."}}}), flush=True)
                continue
            if not again:
                memories.append({"id": f"m{len(memories)}", "content": params["arguments"]["content"], "provenance": provenance,
                                 **({"request": True} if about else {})})
            save()
        if params["name"] == "delete":
            memories = [m for m in memories if params["arguments"]["query"] not in m["content"]]
            store.write_text(json.dumps(memories))
            result = {"content": [], "structuredContent": {"result": "Forgotten"}}
        else:
            result = {"content": [], "structuredContent": {"memories": memories}}
    else:
        raise ValueError(method)
    print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}), flush=True)
