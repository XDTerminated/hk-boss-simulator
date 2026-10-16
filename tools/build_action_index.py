"""Build an index of PlayMaker action classes (public fields + types) and enums from decompiled C#.

The FSM decoder (fsmdecode.py) uses it to resolve enum parameter names (e.g. iTween.EaseType)
and field types. Decompile first, e.g.:
    ilspycmd -p -o <DIR> "<HK>/hollow_knight_Data/Managed/Assembly-CSharp.dll"

usage: python build_action_index.py <decompiled dir> [<decompiled dir>...]
       [--out ../reference/decompiled/action_index.json]
"""
import json
import os
import re
import sys

DECL_RE = re.compile(r"\b(class|struct|enum|interface)\s+(\w+)(?:<[^>{]*>)?\s*(?::\s*([^{]+?))?\s*(?:where\b[^{]*)?$")
FIELD_RE = re.compile(
    r"^\s*public\s+(?:readonly\s+)?(?!static\b|const\b|override\b|virtual\b|abstract\b|event\b|delegate\b|"
    r"class\b|enum\b|struct\b|interface\b|new\b|sealed\b|partial\b|unsafe\b)"
    r"([\w\.]+(?:<[^;=()]*?>)?(?:\[\])?)\s+(\w+)\s*(?:=[^;]*)?;")
ENUM_MEMBER_RE = re.compile(r"^\s*(?:\[[^\]]*\]\s*)*(\w+)\s*(?:=\s*([^,]+?))?\s*,?\s*$")


def parse_file(path, classes, enums):
    try:
        with open(path, encoding="utf-8-sig") as f:
            lines = f.read().split("\n")
    except OSError:
        return
    ns = ""
    stack = []  # (kind, fullname, depth_at_body)
    depth = 0
    pending = None  # declaration seen, waiting for '{'
    enum_next = 0
    for line in lines:
        s = line.strip()
        if s.startswith("//"):
            continue
        m = re.match(r"namespace\s+([\w\.]+)\s*;", s)
        if m:
            ns = m.group(1)
            continue
        m = re.match(r"namespace\s+([\w\.]+)\s*$", s)
        if m:
            ns = m.group(1)
        if pending is None:
            code = re.sub(r"\[[^\]]*\]", "", s)
            m = DECL_RE.search(code)
            if m and "(" not in code.split(m.group(1))[0] and not code.endswith(";"):
                kind, name, bases = m.group(1), m.group(2), m.group(3)
                outer = next((fn for k, fn, _ in reversed(stack) if k in ("class", "struct")), None)
                full = f"{outer}+{name}" if outer else (f"{ns}.{name}" if ns else name)
                pending = (kind, full, bases)
        # field / enum member collection happens at the body depth of the innermost type
        if stack and pending is None:
            kind, full, body_depth = stack[-1]
            if depth == body_depth:
                if kind in ("class", "struct"):
                    fm = FIELD_RE.match(line)
                    if fm and "(" not in fm.group(1):
                        classes[full]["fields"][fm.group(2)] = fm.group(1)
                elif kind == "enum" and s not in ("{", "}"):
                    em = ENUM_MEMBER_RE.match(s)
                    if em:
                        val = em.group(2)
                        if val is not None:
                            try:
                                v = int(val, 0)
                            except ValueError:
                                v = enum_next
                        else:
                            v = enum_next
                        enums[full].setdefault(str(v), em.group(1))
                        enum_next = v + 1
        opens, closes = line.count("{"), line.count("}")
        if pending is not None and opens:
            kind, full, bases = pending
            pending = None
            depth += 1
            stack.append((kind, full, depth))
            if kind == "enum":
                enums[full] = {}
                enum_next = 0
            elif kind in ("class", "struct"):
                base = None
                if bases:
                    base = re.sub(r"<.*", "", bases.split(",")[0].strip())
                classes[full] = {"base": base, "ns": ns, "file": path, "fields": {}}
            opens -= 1
        depth += opens - closes
        while stack and depth < stack[-1][2]:
            stack.pop()


def main():
    args = sys.argv[1:]
    out = os.path.join(os.path.dirname(__file__), "..", "reference", "decompiled", "action_index.json")
    if "--out" in args:
        i = args.index("--out")
        out = args[i + 1]
        del args[i:i + 2]
    classes, enums = {}, {}
    for d in args:
        for root, _, files in os.walk(d):
            for fn in files:
                if fn.endswith(".cs"):
                    before = set(classes)
                    parse_file(os.path.join(root, fn), classes, enums)
                    for n in set(classes) - before:
                        classes[n]["file"] = os.path.relpath(classes[n]["file"], d).replace("\\", "/")
                        classes[n]["src"] = args.index(d)
    # keep only FsmStateAction subclasses (+ their bases) and classes referenced as custom param types
    def is_action(name, seen=()):
        c = classes.get(name)
        if not c or name in seen:
            return False
        b = c["base"]
        if not b:
            return False
        if b.split(".")[-1] == "FsmStateAction":
            return True
        return any(is_action(cand, seen + (name,)) for cand in resolve_names(b, c["ns"], classes))
    actions = {n: c for n, c in classes.items() if is_action(n)}
    keep = dict(actions)
    for n, c in list(actions.items()):  # bases
        b = c["base"]
        while b:
            cands = resolve_names(b, classes[n]["ns"], classes)
            if not cands:
                break
            keep[cands[0]] = classes[cands[0]]
            b = classes[cands[0]]["base"]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w") as f:
        json.dump({"sources": [os.path.abspath(a) for a in args], "classes": keep, "enums": enums}, f, indent=0)
    print(f"{len(actions)} action classes, {len(keep)} kept, {len(enums)} enums -> {out}")


def resolve_names(short, ns, classes):
    out = []
    nested = "+".join(short.rsplit(".", 1)) if "." in short else None  # Outer.Inner -> Outer+Inner
    for cand in (short, nested, f"{ns}.{short}" if ns else None, f"{ns}.{nested}" if ns and nested else None,
                 f"HutongGames.PlayMaker.{short}", f"HutongGames.PlayMaker.Actions.{short}"):
        if cand and cand in classes:
            out.append(cand)
    return out


if __name__ == "__main__":
    main()
