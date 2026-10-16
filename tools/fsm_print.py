"""Compact, human-readable view of an FSM JSON dump (from dump_fsm.py).

usage: python fsm_print.py <fsm.json> [--state NAME]
"""
import json
import sys


def val(v):
    if isinstance(v, dict):
        if v.get("useVariable") or (v.get("name") and "value" not in v):
            return "$" + str(v.get("name"))
        if "ownerOption" in v:
            return "Owner" if v["ownerOption"] == "UseOwner" else "GO:" + str(v.get("gameObject", {}).get("name") if isinstance(v.get("gameObject"), dict) else v.get("gameObject"))
        if "value" in v:
            x = v["value"]
            if isinstance(x, float):
                return f"{x:g}"
            if isinstance(x, dict) and "name" in x:
                return f"<{x.get('type', '')}:{x['name']}>"
            return json.dumps(x) if not isinstance(x, str) else repr(x)
        if v.get("isNone"):
            return "none"
        if "name" in v and "type" in v:
            return f"<{v['type']}:{v['name']}>"
        return json.dumps(v)[:80]
    if isinstance(v, list):
        return "[" + ", ".join(val(x) for x in v) + "]"
    if isinstance(v, float):
        return f"{v:g}"
    return repr(v) if isinstance(v, str) else str(v)


def main():
    d = json.load(open(sys.argv[1], encoding="utf8"))
    only = sys.argv[sys.argv.index("--state") + 1] if "--state" in sys.argv else None
    print(f"FSM {d['name']} on {d.get('gameObject')}  start={d['startState']}")
    if not only:
        print("vars:", json.dumps(d["variables"]))
        if d.get("globalTransitions"):
            print("global:", ", ".join(f"{t['event']}->{t['toState']}" for t in d["globalTransitions"]))
    for s in d["states"]:
        if only and s["name"] != only:
            continue
        print(f"\n[{s['name']}]")
        for a in s["actions"]:
            if not a.get("enabled", True):
                continue
            params = ", ".join(f"{k}={val(v)}" for k, v in a.get("params", {}).items()
                               if not (isinstance(v, dict) and v.get("isNone")))
            print(f"  {a['type']}({params})")
        for t in s["transitions"]:
            print(f"  -> {t['event']}: {t['toState']}")


if __name__ == "__main__":
    main()
