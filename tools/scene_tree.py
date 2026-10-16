"""Print a scene's GameObject tree with component types (and PlayMakerFSM names).

usage: python scene_tree.py <levelN> [--filter SUBSTR] [--depth N]
"""
import sys

import hkassets


def main():
    fname = sys.argv[1]
    flt = sys.argv[sys.argv.index("--filter") + 1].lower() if "--filter" in sys.argv else None
    max_depth = int(sys.argv[sys.argv.index("--depth") + 1]) if "--depth" in sys.argv else 99
    env = hkassets.load(fname)
    objs = {o.path_id: o for o in env.objects}
    classes = hkassets.script_classes()
    cache = {}

    def rd(pid):
        if pid not in cache:
            cache[pid] = objs[pid].read_typetree(check_read=False)
        return cache[pid]

    transforms = [o for o in env.objects if o.type.name in ("Transform", "RectTransform")]
    roots = [o for o in transforms if rd(o.path_id)["m_Father"]["m_PathID"] == 0]

    def comp_desc(go):
        out = []
        for c in go["m_Component"]:
            o = objs.get(c["component"]["m_PathID"])
            if not o:
                continue
            t = o.type.name
            if t in ("Transform", "RectTransform"):
                continue
            if t == "MonoBehaviour":
                fid, spid = hkassets.mono_script_ref(o)
                n = classes.get(spid, "?")
                if n == "PlayMakerFSM":
                    raw = o.get_raw_data()
                    # fsm name is not at a fixed offset; parse leniently
                    try:
                        fsm = o.read_typetree(check_read=False)
                        n += f"<{fsm['fsm']['name']}>"
                    except Exception:  # noqa: BLE001
                        pass
                out.append(n)
            else:
                out.append(t)
        return out

    def walk(tr_obj, depth, path, show):
        tr = rd(tr_obj.path_id)
        go = rd(tr["m_GameObject"]["m_PathID"])
        name = go["m_Name"]
        p = f"{path}/{name}" if path else name
        hit = show or (flt is None) or (flt in p.lower())
        if hit and depth <= max_depth:
            pos = tr["m_LocalPosition"]
            print("  " * depth + f"{name} ({pos['x']:.2f},{pos['y']:.2f},{pos['z']:.2f})"
                  f"{'' if go['m_IsActive'] else ' [off]'} L{go['m_Layer']} : {', '.join(comp_desc(go))}")
        for ch in tr["m_Children"]:
            walk(objs[ch["m_PathID"]], depth + 1, p, hit and flt is not None and flt in p.lower())

    for r in roots:
        walk(r, 0, "", False)


if __name__ == "__main__":
    main()
