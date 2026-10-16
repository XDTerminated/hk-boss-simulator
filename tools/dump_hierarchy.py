"""Dump a GameObject hierarchy (transforms + components) from an asset file to JSON.

usage: python dump_hierarchy.py <assets file> <GameObject pathID> <out.json> [--scripts]
--scripts also parses MonoBehaviours (slow-ish, needs typetree generator).
"""
import json
import sys

import hkassets


def main():
    fname, root_id, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    with_scripts = "--scripts" in sys.argv
    env = hkassets.load(fname)
    objs = {o.path_id: o for o in env.objects}
    classes = hkassets.script_classes() if with_scripts else {}

    def read(pid):
        o = objs[pid]
        try:
            return o.read_typetree(check_read=False)
        except Exception as e:  # noqa: BLE001
            return {"_error": str(e)}

    def walk(go_id, path):
        go = read(go_id)
        node = {"name": go.get("m_Name"), "path": path, "pathID": go_id, "layer": go.get("m_Layer"),
                "active": go.get("m_IsActive"), "components": [], "children": []}
        transform = None
        for comp in go.get("m_Component", []):
            ref = comp["component"]
            if ref["m_FileID"] != 0:
                continue
            o = objs[ref["m_PathID"]]
            t = o.type.name
            entry = {"type": t, "pathID": o.path_id}
            if t == "MonoBehaviour":
                fid, spid = hkassets.mono_script_ref(o)
                entry["script"] = classes.get(spid, spid)
                if with_scripts:
                    entry["data"] = read(o.path_id)
            else:
                entry["data"] = read(o.path_id)
            if t in ("Transform", "RectTransform"):
                transform = entry["data"]
            node["components"].append(entry)
        if transform:
            for ch in transform.get("m_Children", []):
                tr = read(ch["m_PathID"])
                child_go = tr["m_GameObject"]["m_PathID"]
                node["children"].append(walk(child_go, path + "/" + str(read(child_go).get("m_Name"))))
        return node

    root = walk(root_id, str(read(root_id).get("m_Name")))
    with open(out, "w") as f:
        json.dump(root, f, indent=1, default=str)

    def show(n, depth=0):
        comps = ",".join(c.get("script", c["type"]) if c["type"] == "MonoBehaviour" else c["type"] for c in n["components"])
        print("  " * depth + f"{n['name']} [L{n['layer']}{'' if n['active'] else ' off'}] {comps}")
        for c in n["children"]:
            show(c, depth + 1)
    show(root)


if __name__ == "__main__":
    main()
