"""Synthetic identity echo for local learning; no Python packages are required."""

import json


def identity(call):
    if call.principal is None:
        raise RuntimeError("Trusted identity required")
    return {
        "synthetic": True, "runtime": "python",
        "principal": {**call.principal, "scopes": list(call.principal["scopes"])},
    }


def create_worker(_context):
    def whoami(_args, call):
        result = identity(call)
        return {"content": [{"type": "text", "text": json.dumps(result)}], "structuredContent": result}

    def resource(args, call):
        return {"contents": [{"uri": args["uri"], "mimeType": "application/json", "text": json.dumps(identity(call))}]}

    def prompt(_args, call):
        return {"messages": [{"role": "user", "content": {"type": "text", "text": json.dumps(identity(call))}}]}

    return {"tools": {"whoami": whoami}, "resources": {"identity": resource}, "prompts": {"identity": prompt}}
