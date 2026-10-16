"""Regenerate reference/fsm/ (Gruz Mother, battle control, Knight + spell FSMs) and its README.md.

usage: python dump_reference_fsms.py [--no-clean]
Run from tools/. Uses dump_fsm.dump(); see dump_fsm.py for the single-object CLI.
"""
import collections
import json
import os
import shutil
import sys

import dump_fsm
import fsmdecode

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "reference", "fsm")
ACTIONS_SRC_OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "reference", "decompiled", "actions")

# (group dir, assets file, GameObject name or pathID, kwargs)
JOBS = [
    ("crossroads_04", "level40", "Giant Fly", {"all_in_subtree": True}),
    ("crossroads_04", "level40", "Battle Scene", {}),
    ("crossroads_04", "level40", "Battle Gate", {}),
    ("crossroads_04", "level40", "Battle Gate 1", {}),
    ("gg_gruz_mother", "level445", "Giant Fly", {"all_in_subtree": True}),
    ("gg_gruz_mother", "level445", "Battle Scene", {}),
    ("gg_gruz_mother", "level445", "Boss Scene Controller", {"all_in_subtree": True}),
    ("knight", "resources.assets", 3916, {}),  # Knight root
    ("knight", "resources.assets", 4333, {"fsm": "Set Spell Cost"}),  # Knight/Charm Effects
    ("knight/spells", "resources.assets", 7298, {"all_in_subtree": True}),  # Knight/Spells
    ("knight/attacks", "resources.assets", 4765, {"all_in_subtree": True}),  # Knight/Attacks
    ("knight/effects", "resources.assets", 7724, {"all_in_subtree": True}),  # Knight/Effects/Damage Effect
    ("knight/effects", "resources.assets", 7585, {}),  # Knight/Can Focus Particles
    ("spell_prefabs", "resources.assets", 5396, {"all_in_subtree": True}),  # Fireball Top (Vengeful Spirit)
    ("spell_prefabs", "resources.assets", 5757, {"all_in_subtree": True}),  # Fireball
    ("spell_prefabs", "resources.assets", 4671, {"all_in_subtree": True}),  # Fireball Blast
    ("spell_prefabs", "resources.assets", 7224, {"all_in_subtree": True}),  # Fireball2 Top (Shade Soul)
    ("spell_prefabs", "resources.assets", 4942, {"all_in_subtree": True}),  # Fireball2 Spiral
    ("spell_prefabs", "resources.assets", 5709, {"all_in_subtree": True}),  # Roar Wave Emitter Scream
]

GRUZ_GROUP = "crossroads_04"
GRUZ_OBJECTS = ("Giant Fly", "Snore", "Battle Range")


def iter_params(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from iter_params(v)
    elif isinstance(o, list):
        for v in o:
            yield from iter_params(v)


def main():
    if "--no-clean" not in sys.argv and os.path.isdir(ROOT):
        for d in os.listdir(ROOT):
            p = os.path.join(ROOT, d)
            if os.path.isdir(p):
                shutil.rmtree(p)
    results = []  # (group, relpath, result)
    for group, fname, target, kw in JOBS:
        out = os.path.join(ROOT, group)
        for path, res in dump_fsm.dump(fname, target, out=out, **kw):
            results.append((group, os.path.relpath(path, ROOT).replace("\\", "/"), res))
    decoder = dump_fsm._ctx["decoder"]

    all_counts = collections.Counter()
    gruz_counts = collections.Counter()
    spell_counts = collections.Counter()
    undecoded = collections.Counter()
    mismatches = []
    globals_used = collections.defaultdict(set)
    for group, rel, res in results:
        local = {n for kind in res["variables"].values() for n in kind}
        for st in res["states"]:
            for a in st["actions"]:
                all_counts[a["type"]] += 1
                if group == GRUZ_GROUP and res["gameObject"] in GRUZ_OBJECTS + ("Battle Scene", "Battle Gate", "Battle Gate 1"):
                    gruz_counts[a["type"]] += 1
                if res["name"] == "Spell Control":
                    spell_counts[a["type"]] += 1
                if "_paramMismatch" in a:
                    mismatches.append(f"{rel} / {st['name']} / {a['type']}")
                for p in iter_params(a["params"]):
                    if "_undecoded" in p:
                        undecoded[f"{p['_undecoded']} ({a['type']})"] += 1
                    if p.get("useVariable") and p.get("name") and p["name"] not in local:
                        globals_used[p["name"]].add(rel.split("/")[0])

    # copy decompiled sources of the used actions (if the decompiled tree is available)
    index = fsmdecode.ActionIndex()
    srcs = []
    if os.path.exists(fsmdecode.INDEX_PATH):
        with open(fsmdecode.INDEX_PATH) as f:
            srcs = json.load(f).get("sources", [])
    copied, missing_src = 0, []
    os.makedirs(ACTIONS_SRC_OUT, exist_ok=True)
    for t in sorted(all_counts):
        chain = index.class_chain(t)
        if not chain:
            missing_src.append(t)
        for cls in chain:
            c = index.classes[cls]
            if "src" not in c or c["src"] >= len(srcs):
                continue
            src = os.path.join(srcs[c["src"]], c["file"])
            dst = os.path.join(ACTIONS_SRC_OUT, os.path.basename(c["file"]))
            if os.path.exists(src):
                if not os.path.exists(dst):
                    shutil.copyfile(src, dst)
                    copied += 1
            elif not os.path.exists(dst):
                missing_src.append(cls)

    lines = ["# PlayMaker FSM dumps", "",
             "Generated by `tools/dump_reference_fsms.py` (single objects: `tools/dump_fsm.py`; decoder: "
             "`tools/fsmdecode.py`). Decoding mirrors `HutongGames.PlayMaker.ActionData` "
             "(`reference/decompiled/playmaker/`). Enum labels come from `reference/decompiled/action_index.json` "
             "(`tools/build_action_index.py`); decompiled sources of every action used below are in "
             "`reference/decompiled/actions/`.", "",
             "## JSON format", "",
             "- top level: `gameObject`, `gameObjectPath`, `file`, pathIDs, `name` (FSM name), `startState`, "
             "`fsmTemplate` (if the component uses an FsmTemplate: states come from the template, variables from the component), "
             "`events` (`isGlobal`/`isSystemEvent` flags), `globalTransitions` [{event, toState}], `variables` "
             "{Float|Int|Bool|String|Vector2|Vector3|Color|Rect|Quaternion|GameObject|Object|Material|Texture|Array|Enum: {name: initial value}}, "
             "`eventHandlers` (enabled handleXxx flags), `states` [{name, transitions [{event, toState}], actions}].",
             "- action: `{\"type\": full class name, \"enabled\": bool, \"customName\"?: str, \"params\": {field: value}}`.",
             "- `FsmFloat/FsmInt/FsmBool/FsmString/FsmVector*/FsmColor/FsmGameObject/FsmObject...`: `{\"value\": v}`; when bound to a "
             "variable also `\"useVariable\": true, \"name\": \"Var\"`. `\"isNone\": true` = PlayMaker \"None\" (useVariable with empty name; "
             "actions usually skip such params, e.g. SetVelocity2d x=None leaves x unchanged).",
             "- variable names not in the FSM's own `variables` are PlayMaker **global variables** (list below).",
             "- `FsmEvent` params: event name string or null. Plain enums: `{\"value\": int, \"enum\": type, \"label\": member}`.",
             "- `FsmOwnerDefault`: `{\"ownerOption\": \"UseOwner\"}` or `{\"ownerOption\": \"SpecifyGameObject\", \"gameObject\": FsmGameObject}`.",
             "- object references: `{\"file\", \"pathID\", \"type\", \"name\"}` (+ `script` for MonoBehaviours, `path` for scene GameObjects).",
             "- `FsmEventTarget`: `{\"target\": Self|GameObject|GameObjectFSM|FSMComponent|BroadcastAll|HostFSM|SubFSMs, ...}`.",
             "- arrays decode to JSON lists; custom classes to `{\"_class\": name, field: value...}`.", "",
             "## Dumped FSMs", "",
             "| file | GameObject path | FSM | states | actions |", "|---|---|---|---|---|"]
    for group, rel, res in results:
        n_act = sum(len(s["actions"]) for s in res["states"])
        tmpl = " (template)" if "fsmTemplate" in res else ""
        lines.append(f"| `{rel}` | {res['gameObjectPath']} ({res['file']}) | {res['name']}{tmpl} | "
                     f"{len(res['states'])} | {n_act} |")

    def table(counter):
        out = ["| action | count |", "|---|---|"]
        for t, n in sorted(counter.items(), key=lambda kv: (-kv[1], kv[0])):
            out.append(f"| `{t}` | {n} |")
        return out

    lines += ["", "## Spell prefabs (resources.assets)", "",
              "Spawned by Knight `Spell Control`: `Fireball Top` (pathID 5396, Vengeful Spirit; spawns `Fireball` 5757 "
              "and `Fireball Blast` 4671), `Fireball2 Top` (7224, Shade Soul; spawns `Fireball2 Spiral` 4942), "
              "`Roar Wave Emitter Scream` (5709). Quake/Scream hitboxes are children of the Knight prefab: "
              "`Knight/Spells/Q Slam`, `Q Slam 2`, `Q Mega`, `Q Fall Damage`, `Scr Heads`, `Scr Heads 2`, etc. "
              "(see `knight/spells/`).", ""]
    lines += ["", f"## Actions used by Gruz Mother + battle control (crossroads_04: {', '.join(GRUZ_OBJECTS)}, Battle Scene, Battle Gates)", ""]
    lines += table(gruz_counts)
    lines += ["", "## Actions used by Knight `Spell Control`", ""] + table(spell_counts)
    lines += ["", f"## All actions across all dumps ({len(all_counts)} classes)", ""] + table(all_counts)
    lines += ["", "## Global variables referenced", ""]
    for n in sorted(globals_used):
        lines.append(f"- `{n}` ({', '.join(sorted(globals_used[n]))})")
    lines += ["", "## Decoding gaps", ""]
    if undecoded:
        lines += [f"- `{k}`: {v}" for k, v in sorted(undecoded.items())]
    else:
        lines.append("- no `_undecoded` params in these dumps.")
    if mismatches:
        lines.append(f"- param count mismatches: {len(mismatches)}: " + "; ".join(mismatches[:20]))
    if missing_src:
        lines.append("- actions not found in the decompiled index (no enum labels / source): "
                     + ", ".join(f"`{m}`" for m in sorted(set(missing_src))))
    lines.append("- Enum labels are resolved by type name from decompiled sources; UnityEngine enums only for a small "
                 "built-in table (Space, ForceMode2D, ...). Unresolved enums keep the int `value` only.")
    with open(os.path.join(ROOT, "README.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"{len(results)} FSMs, {len(all_counts)} action classes, copied {copied} action sources, "
          f"undecoded={dict(undecoded)}, mismatches={len(mismatches)}, decoder.undecoded={decoder.undecoded}")


if __name__ == "__main__":
    main()
