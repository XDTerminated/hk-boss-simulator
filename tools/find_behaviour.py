"""Find MonoBehaviours by script class name across all asset files and dump them to JSON.

usage: python find_behaviour.py <ClassName> [<ClassName>...] [--out DIR] [--first] [--name SUBSTR]
                                 [--files GLOB]
--name filters on the behaviour's m_Name or its GameObject's name (case-insensitive substring).
"""
import fnmatch
import json
import os
import sys

import hkassets


def main():
    args = sys.argv[1:]
    out_dir = "."
    first = "--first" in args
    def opt(flag):
        if flag in args:
            i = args.index(flag)
            val = args[i + 1]
            del args[i:i + 2]
            return val
        return None

    out_dir = opt("--out") or out_dir
    name_filter = (opt("--name") or "").lower()
    files_glob = opt("--files")
    names = {a for a in args if not a.startswith("--")}
    os.makedirs(out_dir, exist_ok=True)

    classes = hkassets.script_classes()
    wanted = {pid for pid, n in classes.items() if n in names}
    print(f"script ids: {[(classes[p], p) for p in wanted]}")

    found = 0
    for fname in hkassets.asset_files():
        if files_glob and not fnmatch.fnmatch(fname, files_glob):
            continue
        try:
            env = hkassets.load(fname)
        except Exception as e:  # noqa: BLE001
            print(f"skip {fname}: {e}")
            continue
        for obj in env.objects:
            if obj.type.name != "MonoBehaviour":
                continue
            try:
                fid, pid = hkassets.mono_script_ref(obj)
                if pid not in wanted or not hkassets.external_name(obj, fid).startswith("globalgamemanagers"):
                    continue
                tree = obj.read_typetree()
            except Exception as e:  # noqa: BLE001
                print(f"  {fname}#{obj.path_id}: {e}")
                continue
            go = tree.get("m_GameObject", {})
            go_name = ""
            try:
                go_name = obj.assets_file.objects[go["m_PathID"]].read().m_Name if go.get("m_FileID") == 0 else ""
            except Exception:  # noqa: BLE001
                pass
            cls = classes[pid]
            if name_filter and name_filter not in (tree.get("m_Name", "") + "|" + go_name).lower():
                continue
            path = os.path.join(out_dir, f"{cls}__{fname}__{obj.path_id}.json")
            with open(path, "w") as f:
                json.dump(tree, f, indent=1, default=str)
            print(f"FOUND {cls} '{tree.get('m_Name', '')}' on '{go_name}' in {fname} #{obj.path_id} -> {path}", flush=True)
            found += 1
            if first:
                return
    print(f"done, {found} found")


if __name__ == "__main__":
    main()
