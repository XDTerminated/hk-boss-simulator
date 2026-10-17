"""Export individual Unity Sprites and tk2d sprite definitions to PNGs + sprites.json.

usage: python export_sprites.py --out DIR <spec>...
  <spec> = <assets file>:<Sprite pathID>[=name]                     Unity Sprite (SpriteRenderer art)
         | tk2d:<assets file>:<collection pathID>:<sprite name>[=name]  one tk2d sprite definition

Writes/merges DIR/sprites.json in the export_hero_death.py format:
  {name: {file, w, h, ppu, pivot: [px, py] (normalized, from the bottom-left), rect: [w, h], source}}
For tk2d sprites the pivot is derived from the definition's mesh bounds (local origin = GameObject pivot),
and "ox"/"oy" (local top-left in units, as in export_tk2d.py anim.json) are added.
"""
import json
import os
import sys

from PIL import Image

import hkassets
from export_tk2d import render_sprite

_envs = {}


def objs_of(fname):
    if fname not in _envs:
        env = hkassets.load(fname)
        sf = next(f for f in env.files.values() if hasattr(f, "objects"))
        _envs[fname] = sf.objects
    return _envs[fname]


def unity_sprite(fname, pid, name, out):
    o = objs_of(fname)[pid]
    s = o.read()
    img = s.image
    tree = o.read_typetree(check_read=False)
    name = name or tree["m_Name"]
    img.save(os.path.join(out, f"{name}.png"))
    rect, piv = tree["m_Rect"], tree["m_Pivot"]
    # Tight-packed sprites: the image is the textureRect, placed at textureRectOffset inside m_Rect. The pivot is
    # written relative to the exported image so drawing it centred on its pivot is correct.
    off = tree["m_RD"]["textureRectOffset"]
    tr = tree["m_RD"]["textureRect"]
    pw = tr["width"] or img.width
    ph = tr["height"] or img.height
    px = (piv["x"] * rect["width"] - off["x"]) / pw
    py = (piv["y"] * rect["height"] - off["y"]) / ph
    return name, {"file": f"{name}.png", "w": img.width, "h": img.height, "ppu": tree["m_PixelsToUnits"],
                  "pivot": [round(px, 6), round(py, 6)], "rect": [rect["width"], rect["height"]],
                  "rectPivot": [round(piv["x"], 6), round(piv["y"], 6)],
                  "textureRectOffset": [round(off["x"], 4), round(off["y"], 4)], "source": f"{fname}:{pid}"}


def tk2d_sprite(fname, col_id, sprite_name, name, out):
    objs = objs_of(fname)
    col = objs[col_id].read_typetree(check_read=False)
    sdef = next(d for d in col["spriteDefinitions"] if d["name"] == sprite_name)
    tex = objs[col["textures"][sdef["materialId"]]["m_PathID"]].read()
    img, ox, oy, texel = render_sprite(sdef, tex.image.convert("RGBA"))
    name = name or sprite_name
    img.save(os.path.join(out, f"{name}.png"))
    wu, hu = img.width * texel, img.height * texel
    piv = [round(-ox / wu, 6) if wu else 0.5, round((hu - oy) / hu, 6) if hu else 0.5]
    return name, {"file": f"{name}.png", "w": img.width, "h": img.height, "ppu": round(1 / texel, 4),
                  "pivot": piv, "rect": [img.width, img.height], "ox": round(ox, 6), "oy": round(oy, 6),
                  "source": f"tk2d:{fname}:{col_id}:{sprite_name}"}


def main():
    args = sys.argv[1:]
    out = args[args.index("--out") + 1]
    specs = [a for i, a in enumerate(args) if a != "--out" and (i == 0 or args[i - 1] != "--out")]
    os.makedirs(out, exist_ok=True)
    meta_path = os.path.join(out, "sprites.json")
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    for spec in specs:
        spec, _, alias = spec.partition("=")
        parts = spec.split(":")
        if parts[0] == "tk2d":
            n, m = tk2d_sprite(parts[1], int(parts[2]), parts[3], alias or None, out)
        else:
            n, m = unity_sprite(parts[0], int(parts[1]), alias or None, out)
        meta[n] = m
        print(n, (m["w"], m["h"]), "ppu", m["ppu"], "pivot", m["pivot"])
    with open(meta_path, "w") as f:
        json.dump(meta, f, indent=1)
    print("wrote", meta_path)


if __name__ == "__main__":
    main()
