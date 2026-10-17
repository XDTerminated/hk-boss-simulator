"""Compact, resolved summary of GameObject subtrees (scene objects or prefabs) for porting a boss.

usage: python summarize_objects.py <assets file> <GameObject name | pathID>... --out OUT.json
                                   [--no-subtree] [--print]

For every GameObject in each subtree: local + world transform, layer, active flags, and every component
with its serialized fields. PPtrs are resolved across asset files to {file, pathID, type, name}
(tk2d collections/libraries, AudioClips, prefabs, PhysicsMaterial2D ...). Component-specific extras:
  tk2dSprite          -> collection name/file/pathID, sprite name
  tk2dSpriteAnimator  -> library name/file/pathID, default clip name
  Box/Circle/Polygon  -> world-space rect / centre (from the world matrix), material friction/bounciness
  Rigidbody2D         -> material friction/bounciness
  AudioSource         -> clip name, mixer group name
  PlayMakerFSM        -> FSM name only (dump with dump_fsm.py)
  ParticleSystem*     -> omitted (name only)
Names: the first argument matching a GameObject name dumps every match (root objects in prefab files too).
"""
import argparse
import json
import math
import os
import sys

import numpy as np

import audiolib
import hkassets

SKIP_KEYS = {"m_GameObject", "m_Script", "m_ObjectHideFlags", "m_CorrespondingSourceObject",
             "m_PrefabInstance", "m_PrefabAsset", "m_EditorHideFlags", "m_EditorClassIdentifier"}
MAX_LIST = 64


def trs(p, q, s):
    x, y, z, w = q["x"], q["y"], q["z"], q["w"]
    r = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])
    m = np.eye(4)
    m[:3, :3] = r * np.array([s["x"], s["y"], s["z"]])[None, :]
    m[:3, 3] = [p["x"], p["y"], p["z"]]
    return m


def r5(v):
    return round(float(v), 5)


class Summ:
    def __init__(self, fname):
        self.db = audiolib.AssetDB()
        self.fname = self.db.load(fname)
        self.classes = hkassets.script_classes()
        self.layer_names = self._layers()
        self.names = {}

    def _layers(self):
        try:
            env = hkassets.load("globalgamemanagers")
            for o in env.objects:
                if o.type.name == "TagManager":
                    return o.read_typetree(check_read=False)["layers"]
        except Exception:  # noqa: BLE001
            pass
        return []

    def tt(self, f, o):
        try:
            return self.db.tree(f, o)
        except Exception as e:  # noqa: BLE001
            return {"_error": repr(e)[:200]}

    def script_of(self, o):
        try:
            _, spid = hkassets.mono_script_ref(o)
            return self.classes.get(spid, str(spid))
        except Exception:  # noqa: BLE001
            return "?"

    def ref(self, f, pptr):
        """Resolve a PPtr to a small description, or None."""
        if not isinstance(pptr, dict) or pptr.get("m_PathID", 0) == 0:
            return None
        tf, o = self.db.resolve(f, pptr)
        if o is None:
            return {"fileID": pptr["m_FileID"], "pathID": pptr["m_PathID"], "unresolved": True}
        key = (tf, o.path_id)
        if key not in self.names:
            t = o.type.name
            d = {"file": tf, "pathID": o.path_id, "type": t}
            try:
                if t == "GameObject":
                    d["name"] = self.tt(tf, o).get("m_Name")
                elif t in ("Transform", "RectTransform"):
                    go = self.tt(tf, o)["m_GameObject"]
                    _, gobj = self.db.resolve(tf, go)
                    d["gameObject"] = self.tt(tf, gobj).get("m_Name") if gobj else None
                elif t == "MonoBehaviour":
                    d["script"] = self.script_of(o)
                    tr = self.tt(tf, o)
                    if tr.get("m_Name"):
                        d["name"] = tr["m_Name"]
                    go = tr.get("m_GameObject", {})
                    if go.get("m_PathID"):
                        _, gobj = self.db.resolve(tf, go)
                        if gobj is not None:
                            d["gameObject"] = self.tt(tf, gobj).get("m_Name")
                else:
                    n = o.peek_name()
                    if n:
                        d["name"] = n
            except Exception as e:  # noqa: BLE001
                d["_err"] = repr(e)[:120]
            self.names[key] = d
        return self.names[key]

    def clean(self, f, v, depth=0):
        if isinstance(v, dict):
            if set(v.keys()) == {"m_FileID", "m_PathID"}:
                return self.ref(f, v)
            return {k: self.clean(f, x, depth + 1) for k, x in v.items() if k not in SKIP_KEYS}
        if isinstance(v, list):
            if len(v) > MAX_LIST:
                return [self.clean(f, x, depth + 1) for x in v[:MAX_LIST]] + [f"... {len(v) - MAX_LIST} more"]
            return [self.clean(f, x, depth + 1) for x in v]
        if isinstance(v, float):
            return r5(v) if math.isfinite(v) else str(v)
        if isinstance(v, (bytes, bytearray)):
            return f"<{len(v)} bytes>"
        return v

    def material(self, f, pptr):
        tf, o = self.db.resolve(f, pptr) if pptr and pptr.get("m_PathID") else (None, None)
        if o is None:
            return None
        d = self.tt(tf, o)
        return {"name": d.get("m_Name"), "friction": r5(d.get("friction", 0)), "bounciness": r5(d.get("bounciness", 0))}

    def component(self, f, cobj, M):
        t = cobj.type.name
        e = {"type": t, "pathID": cobj.path_id}
        if t.startswith("ParticleSystem"):
            return e
        d = self.tt(f, cobj)
        if t == "MonoBehaviour":
            s = self.script_of(cobj)
            e["script"] = s
            if s == "PlayMakerFSM":
                try:
                    import fsmdecode
                    fd = fsmdecode.read_fsm_component(cobj)
                    e["fsm"] = fd.get("fsm", {}).get("name")
                    e["enabled"] = fd.get("m_Enabled")
                    tpl = fd.get("fsmTemplate")
                    if isinstance(tpl, dict) and tpl.get("m_PathID"):
                        e["fsmTemplate"] = self.ref(f, tpl)
                except Exception as ex:  # noqa: BLE001
                    e["fsm"] = None
                    e["_err"] = repr(ex)[:120]
                return e
        e["data"] = self.clean(f, d)
        dd = e["data"]
        if t in ("BoxCollider2D", "CircleCollider2D", "PolygonCollider2D", "EdgeCollider2D", "Rigidbody2D"):
            m = self.material(f, d.get("m_Material"))
            if m:
                e["physicsMaterial"] = m
        if t == "BoxCollider2D":
            off, size = d["m_Offset"], d["m_Size"]
            pts = []
            for px, py in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                lx, ly = off["x"] + px * size["x"] / 2, off["y"] + py * size["y"] / 2
                w = M @ np.array([lx, ly, 0, 1])
                pts.append((w[0], w[1]))
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            e["worldRect"] = [r5(min(xs)), r5(min(ys)), r5(max(xs) - min(xs)), r5(max(ys) - min(ys))]
        elif t == "CircleCollider2D":
            off = d["m_Offset"]
            w = M @ np.array([off["x"], off["y"], 0, 1])
            e["worldCenter"] = [r5(w[0]), r5(w[1])]
            e["worldRadius"] = r5(d["m_Radius"] * max(abs(np.linalg.norm(M[:3, 0])), abs(np.linalg.norm(M[:3, 1]))))
        if t == "MonoBehaviour":
            s = e["script"]
            if s == "tk2dSprite" or s == "tk2dSlicedSprite" or s == "tk2dTiledSprite":
                c = dd.get("collection")
                tf, co = self.db.resolve(f, d.get("collection")) if d.get("collection") else (None, None)
                if co is not None:
                    cd = self.tt(tf, co)
                    sid = d.get("_spriteId", 0)
                    defs = cd.get("spriteDefinitions", [])
                    e["tk2d"] = {"collectionName": cd.get("spriteCollectionName"), "file": tf, "pathID": co.path_id,
                                 "spriteId": sid, "spriteName": defs[sid]["name"] if sid < len(defs) else None}
                if c:
                    pass
            elif s == "tk2dSpriteAnimator":
                tf, lo = self.db.resolve(f, d.get("library")) if d.get("library") else (None, None)
                if lo is not None:
                    ld = self.tt(tf, lo)
                    clips = ld.get("clips", [])
                    cid = d.get("defaultClipId", 0)
                    e["tk2dAnim"] = {"library": ld.get("m_Name"), "file": tf, "pathID": lo.path_id,
                                     "defaultClip": clips[cid]["name"] if cid < len(clips) else None,
                                     "clipCount": len(clips), "playAutomatically": d.get("playAutomatically")}
        return e

    def go_node(self, f, go_obj, parentM, path, subtree=True):
        god = self.tt(f, go_obj)
        node = {"name": god.get("m_Name"), "path": path, "file": f, "pathID": go_obj.path_id,
                "layer": god.get("m_Layer"), "activeSelf": bool(god.get("m_IsActive")), "components": [],
                "children": []}
        if self.layer_names and god.get("m_Layer") is not None:
            node["layerName"] = self.layer_names[god["m_Layer"]]
        comps = []
        tr = None
        for c in god.get("m_Component", []):
            tf, co = self.db.resolve(f, c["component"])
            if co is None:
                continue
            if co.type.name in ("Transform", "RectTransform"):
                tr = self.tt(tf, co)
            else:
                comps.append((tf, co))
        M = parentM
        if tr:
            p, q, s = tr["m_LocalPosition"], tr["m_LocalRotation"], tr["m_LocalScale"]
            M = parentM @ trs(p, q, s)
            ang = math.degrees(math.atan2(2 * (q["w"] * q["z"] + q["x"] * q["y"]), 1 - 2 * (q["y"] ** 2 + q["z"] ** 2)))
            node["local"] = {"pos": [r5(p["x"]), r5(p["y"]), r5(p["z"])], "rotZ": r5(ang),
                             "scale": [r5(s["x"]), r5(s["y"]), r5(s["z"])]}
            wsx = np.linalg.norm(M[:2, 0])
            wsy = np.linalg.norm(M[:2, 1])
            if M[0, 0] * M[1, 1] - M[0, 1] * M[1, 0] < 0:
                wsx = -wsx  # mirrored: report as negative x scale
            node["world"] = {"pos": [r5(M[0, 3]), r5(M[1, 3]), r5(M[2, 3])],
                             "rotZ": r5(math.degrees(math.atan2(M[1, 0] / wsx, M[0, 0] / wsx))) if wsx else 0.0,
                             "scaleSigned": [r5(wsx), r5(wsy)], "matrix2d": [r5(M[0, 0]), r5(M[1, 0]), r5(M[0, 1]),
                                                                            r5(M[1, 1]), r5(M[0, 3]), r5(M[1, 3])]}
        for tf, co in comps:
            node["components"].append(self.component(tf, co, M))
        if tr and subtree:
            for ch in tr.get("m_Children", []):
                tf, cto = self.db.resolve(f, ch)
                if cto is None:
                    continue
                ctr = self.tt(tf, cto)
                _, cgo = self.db.resolve(tf, ctr["m_GameObject"])
                if cgo is not None:
                    node["children"].append(self.go_node(tf, cgo, M, path + "/" + str(self.tt(tf, cgo).get("m_Name")), subtree))
        return node

    def find(self, target):
        objs = self.db.objs[self.fname]
        if target.isdigit() and int(target) in objs:
            return [objs[int(target)]]
        out = []
        for o in objs.values():
            if o.type.name == "GameObject":
                try:
                    if self.tt(self.fname, o).get("m_Name") == target:
                        out.append(o)
                except Exception:  # noqa: BLE001
                    pass
        return out

    def path_of(self, go_obj):
        names = []
        cur = go_obj
        f = self.fname
        while cur is not None:
            god = self.tt(f, cur)
            names.append(god.get("m_Name"))
            tr = None
            for c in god.get("m_Component", []):
                _, co = self.db.resolve(f, c["component"])
                if co is not None and co.type.name in ("Transform", "RectTransform"):
                    tr = self.tt(f, co)
                    break
            if not tr or not tr["m_Father"]["m_PathID"]:
                break
            _, ftr = self.db.resolve(f, tr["m_Father"])
            _, cur = self.db.resolve(f, self.tt(f, ftr)["m_GameObject"])
        return "/".join(reversed(names)), None

    def parent_matrix(self, go_obj):
        f = self.fname
        god = self.tt(f, go_obj)
        tr = None
        for c in god.get("m_Component", []):
            _, co = self.db.resolve(f, c["component"])
            if co is not None and co.type.name in ("Transform", "RectTransform"):
                tr = self.tt(f, co)
        M = np.eye(4)
        chain = []
        while tr and tr["m_Father"]["m_PathID"]:
            _, ftr = self.db.resolve(f, tr["m_Father"])
            tr = self.tt(f, ftr)
            chain.append(tr)
        for t in reversed(chain):
            M = M @ trs(t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"])
        return M


def show(n, depth=0):
    comps = []
    for c in n["components"]:
        if c["type"] == "MonoBehaviour":
            comps.append(c.get("script", "?") + (f"<{c['fsm']}>" if c.get("fsm") else ""))
        else:
            comps.append(c["type"])
    w = n.get("world", {}).get("pos", ["?", "?", "?"])
    print("  " * depth + f"{n['name']} [{n['pathID']}] {'' if n['activeSelf'] else '[off] '}L{n['layer']} "
          f"world=({w[0]},{w[1]},{w[2]}) : {', '.join(comps)}")
    for c in n["children"]:
        show(c, depth + 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("targets", nargs="+")
    ap.add_argument("--out", required=True)
    ap.add_argument("--no-subtree", action="store_true")
    ap.add_argument("--print", action="store_true")
    a = ap.parse_args()
    S = Summ(a.file)
    roots = []
    for t in a.targets:
        found = S.find(t)
        if not found:
            print("not found:", t, file=sys.stderr)
        for go in found:
            path, _ = S.path_of(go)
            node = S.go_node(S.fname, go, S.parent_matrix(go), path, not a.no_subtree)
            roots.append(node)
            if a.print:
                show(node)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf8") as fh:
        json.dump(roots, fh, indent=1, ensure_ascii=False, default=str)
    print("wrote", a.out, len(roots), "root(s)")


if __name__ == "__main__":
    main()
