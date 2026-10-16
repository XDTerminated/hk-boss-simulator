"""Dump every PlayMakerFSM on a GameObject to readable JSON.

usage: python dump_fsm.py <assets file> <GameObject name | pathID> [--fsm NAME] [--all-in-subtree]
                          [--out DIR] [--raw]

<assets file>   e.g. level40, level445, resources.assets (relative to hollow_knight_Data)
<GameObject>    exact GameObject name (all matches are dumped; pathID is appended to filenames when
                several match) or a numeric GameObject pathID
--fsm NAME      only dump FSMs with this name
--all-in-subtree  also dump FSMs on all descendants of the GameObject
--out DIR       output dir (default .); files are DIR/<GameObjectName>__<FsmName>.json
                (with --all-in-subtree, GameObject names that repeat in the subtree get their
                parent's name prefixed: <Parent>__<GameObject>__<FsmName>.json)
--raw           also write the undecoded serialized component next to it (*.raw.json)

Run from the tools/ directory. Enum labels need ../reference/decompiled/action_index.json
(see build_action_index.py).
"""
import argparse
import json
import os
import re

import hkassets
import fsmdecode


def safe(s):
    return re.sub(r'[<>:"/\\|?*]+', "_", s).strip() or "_"


def to_json(obj):
    """indent=1 but keep small leaf containers on one line."""
    def enc(o, ind):
        pad = " " * ind
        if isinstance(o, dict):
            if not o:
                return "{}"
            flat = json.dumps(o, ensure_ascii=False)
            if len(flat) <= 100 and not any(isinstance(v, (dict, list)) and v and len(json.dumps(v)) > 60
                                            for v in o.values()):
                return flat
            items = [f'{pad} {json.dumps(k, ensure_ascii=False)}: {enc(v, ind + 1)}' for k, v in o.items()]
            return "{\n" + ",\n".join(items) + "\n" + pad + "}"
        if isinstance(o, list):
            if not o:
                return "[]"
            flat = json.dumps(o, ensure_ascii=False)
            if len(flat) <= 100:
                return flat
            return "[\n" + ",\n".join(f"{pad} {enc(v, ind + 1)}" for v in o) + "\n" + pad + "]"
        if isinstance(o, float):
            r = round(o, 6)
            return json.dumps(int(r) if r == int(r) and abs(r) < 1e15 else r)
        return json.dumps(o, ensure_ascii=False)
    return enc(obj, 0) + "\n"


_ctx = {}


def _context(fname):
    """Load an assets file once per process (with a shared resolver/decoder)."""
    if "classes" not in _ctx:
        _ctx["classes"] = hkassets.script_classes()
        _ctx["resolver"] = fsmdecode.Resolver(_ctx["classes"])
        _ctx["decoder"] = fsmdecode.FsmDecoder(_ctx["resolver"])
    env = fsmdecode.Resolver.env(fname)
    af = next(f for f in env.files.values() if hasattr(f, "objects"))
    return af, _ctx["classes"], _ctx["resolver"], _ctx["decoder"]


def dump(fname, target, out=".", fsm=None, all_in_subtree=False, raw=False, verbose=True):
    """Dump PlayMakerFSMs on GameObject `target` (name or pathID) in `fname`. Returns list of
    (path, decoded dict)."""
    af, classes, resolver, decoder = _context(fname)
    objs = af.objects
    pm_ids = {pid for pid, n in classes.items() if n == "PlayMakerFSM"}

    def go_name(pid):
        return objs[pid].read_typetree(check_read=False)["m_Name"]

    target = str(target)
    if target.isdigit() and int(target) in objs and objs[int(target)].type.name == "GameObject":
        targets = [int(target)]
    else:
        targets = [o.path_id for o in objs.values() if o.type.name == "GameObject" and go_name(o.path_id) == target]
    if not targets:
        raise SystemExit(f"no GameObject '{target}' in {fname}")
    multi = len(targets) > 1

    def subtree(go_pid, parent=None):
        yield go_pid, parent
        go = objs[go_pid].read_typetree(check_read=False)
        tr = objs[go["m_Component"][0]["component"]["m_PathID"]].read_typetree(check_read=False)
        for ch in tr.get("m_Children", []):
            ch_tr = objs[ch["m_PathID"]].read_typetree(check_read=False)
            yield from subtree(ch_tr["m_GameObject"]["m_PathID"], go_pid)

    os.makedirs(out, exist_ok=True)
    written = []
    for root in targets:
        gos = list(subtree(root)) if all_in_subtree else [(root, None)]
        # file label: GameObject name; in a subtree, names that repeat get their parent's name prefixed
        counts = {}
        for pid, _ in gos:
            counts[go_name(pid)] = counts.get(go_name(pid), 0) + 1
        for go_pid, parent in gos:
            go = objs[go_pid].read_typetree(check_read=False)
            name = go["m_Name"]
            label = f"{go_name(parent)}__{name}" if counts[name] > 1 and parent is not None else name
            for c in go["m_Component"]:
                co = objs.get(c["component"]["m_PathID"])
                if co is None or co.type.name != "MonoBehaviour":
                    continue
                if hkassets.mono_script_ref(co)[1] not in pm_ids:
                    continue
                comp = fsmdecode.read_fsm_component(co)
                fsm_name = comp["fsm"]["name"]
                if fsm and fsm_name != fsm:
                    continue
                dec = decoder.decode(comp, af)
                result = {
                    "gameObject": name,
                    "gameObjectPath": resolver.go_path(af, go_pid),
                    "file": fname,
                    "gameObjectPathID": go_pid,
                    "componentPathID": co.path_id,
                    **dec,
                }
                base = f"{safe(label)}__{safe(fsm_name)}"
                if multi:
                    base += f"__{go_pid}"
                path = os.path.join(out, base + ".json")
                if path in [w[0] for w in written]:
                    path = os.path.join(out, f"{base}__{co.path_id}.json")
                with open(path, "w", encoding="utf-8") as f:
                    f.write(to_json(result))
                if raw:
                    with open(path[:-5] + ".raw.json", "w", encoding="utf-8") as f:
                        json.dump(comp, f, indent=1, default=str)
                written.append((path, result))
                if verbose:
                    n_act = sum(len(s["actions"]) for s in dec["states"])
                    print(f"{name} [{go_pid}] '{fsm_name}': {len(dec['states'])} states, {n_act} actions -> {path}")
    return written


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("target")
    ap.add_argument("--fsm")
    ap.add_argument("--all-in-subtree", action="store_true")
    ap.add_argument("--out", default=".")
    ap.add_argument("--raw", action="store_true")
    a = ap.parse_args()
    written = dump(a.file, a.target, out=a.out, fsm=a.fsm, all_in_subtree=a.all_in_subtree, raw=a.raw)
    if _ctx["decoder"].undecoded:
        print("undecoded param types:", _ctx["decoder"].undecoded)
    if not written:
        print("no PlayMakerFSMs found")


if __name__ == "__main__":
    main()
