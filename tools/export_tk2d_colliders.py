"""Export the per-sprite tk2d colliders of an animation library (companion to export_tk2d.py).

usage: python export_tk2d_colliders.py <assets file> <library pathID> <out.json>

tk2dBaseSprite.UpdateCollider() (TeamCherry.TK2D, Physics2D sprites) runs on every sprite change:
  colliderType Box  (2): BoxCollider2D enabled, offset = colliderVertices[0].xy * _scale,
                         size = |2 * colliderVertices[1].xy * _scale|
  colliderType None (1): BoxCollider2D (and polygon/edge colliders) disabled
  colliderType Unset(0): collider left untouched (keeps the previous frame's box)
  colliderType Mesh (3): polygonCollider2D paths from the definition (exported as "polygons")
So an animated object whose frames carry Box colliders moves/resizes its hitbox every frame.

Output: { library, collection, clips: {clipName: [ {sprite, type, box?: [cx, cy, w, h], polygons?: [...] } per frame ]},
          sprites: {spriteName: {...}} }   (local units, before the GameObject/tk2dSprite scale)
"""
import json
import os
import sys

import hkassets

TYPES = {0: "Unset", 1: "None", 2: "Box", 3: "Mesh", 4: "Circle"}


def r5(v):
    return round(float(v), 5)


def main():
    fname, lib_id, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    env = hkassets.load(fname)
    sf = next(f for f in env.files.values() if hasattr(f, "objects"))
    lib = sf.objects[lib_id].read_typetree(check_read=False)
    cols = {}

    def collection(pptr):
        fid, pid = pptr["m_FileID"], pptr["m_PathID"]
        key = (fid, pid)
        if key not in cols:
            if fid == 0:
                obj = sf.objects[pid]
            else:
                ext = os.path.basename(sf.externals[fid - 1].path)
                e2 = hkassets.load(ext)
                obj = next(f for f in e2.files.values() if hasattr(f, "objects")).objects[pid]
            cols[key] = obj.read_typetree(check_read=False)
        return cols[key]

    def sprite_info(sd):
        t = sd.get("colliderType", 0)
        e = {"sprite": sd["name"], "type": TYPES.get(t, str(t))}
        if sd.get("physicsEngine", 1) != 1:
            e["physicsEngine"] = sd.get("physicsEngine")
        cv = sd.get("colliderVertices") or []
        if t == 2 and len(cv) >= 2:
            e["box"] = [r5(cv[0]["x"]), r5(cv[0]["y"]), r5(abs(2 * cv[1]["x"])), r5(abs(2 * cv[1]["y"]))]
        elif t == 3:
            e["polygons"] = [[[r5(p["x"]), r5(p["y"])] for p in poly.get("points", [])]
                             for poly in sd.get("polygonCollider2D", [])]
        elif t == 4 and len(cv) >= 2:
            e["circle"] = [r5(cv[0]["x"]), r5(cv[0]["y"]), r5(cv[1]["x"])]
        return e

    clips, sprites, coll_name = {}, {}, None
    for c in lib["clips"]:
        if not c["name"] or not c["frames"]:
            continue
        frames = []
        for fr in c["frames"]:
            cd = collection(fr["spriteCollection"])
            coll_name = coll_name or cd.get("spriteCollectionName")
            sd = cd["spriteDefinitions"][fr["spriteId"]]
            info = sprite_info(sd)
            sprites[sd["name"]] = info
            frames.append(info)
        clips[c["name"]] = frames
    data = {"library": lib.get("m_Name") or lib_id, "file": fname, "libraryPathID": lib_id, "collection": coll_name,
            "note": "box = [offsetX, offsetY, sizeX, sizeY] in sprite-local units; multiply by tk2dSprite._scale",
            "clips": clips, "sprites": sprites}
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w") as f:
        json.dump(data, f, indent=1)
    n = sum(1 for s in sprites.values() if s["type"] != "Unset")
    print(f"{len(clips)} clips, {len(sprites)} sprites ({n} with collider info) -> {out}")


if __name__ == "__main__":
    main()
