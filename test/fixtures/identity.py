import asyncio
import os
from pathlib import Path
import json


def create_worker(factory):
    calls = 0

    async def probe(value, context):
        nonlocal calls
        calls += 1
        before = context.principal
        if value.get("gate"):
            root = Path(factory.project_root)
            (root / f'started-{value["gate"]}').write_text("ready")
            while not (root / f'release-{value["gate"]}').exists():
                context.signal.throw_if_aborted()
                await asyncio.sleep(0.005)
        if value.get("crash"):
            os._exit(1)
        await asyncio.sleep(0.01)
        immutable = True
        if before is not None:
            try:
                context.principal = None
                immutable = False
            except AttributeError:
                pass
            try:
                before["subject"] = "forged"
                immutable = False
            except TypeError:
                pass
            try:
                before["scopes"][0] = "forged"
                immutable = False
            except TypeError:
                pass
        principal = None if context.principal is None else {
            **context.principal, "scopes": list(context.principal["scopes"])
        }
        return {"content": [], "structuredContent": {
            "principal": principal, "same": before is context.principal,
            "immutable": immutable, "factoryHasPrincipal": hasattr(factory, "principal"),
            "calls": calls, "pid": os.getpid(),
        }}

    def sync(value, context):
        return asyncio.run(probe(value, context))

    async def read(value, context):
        result = await probe({}, context)
        return {"contents": [{"uri": value["uri"], "text": json.dumps(result["structuredContent"])}]}

    async def render(value, context):
        result = await probe({}, context)
        return {"messages": [{"role": "user", "content": {
            "type": "text", "text": json.dumps(result["structuredContent"])
        }}]}

    return {"tools": {"probe": probe, "sync": sync}, "resources": {"read": read}, "prompts": {"render": render}}
