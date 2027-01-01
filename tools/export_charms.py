"""Unity-sprite art of the charm effects, for src/hero/charms.ts.

usage: python export_charms.py <out dir>

  <out>/sprites/*.png + sprites.json   Baldur Shell bits, Carefree Melody's shield, the soft glow ("haze") sprite
  <out>/carefree.json                  the Brumm_Shield AnimationClip, decoded: {length, curves: {path: {attr: keys}}},
                                       keys = [time, c3, c2, c1, c0] (Unity streamed-clip cubics, t relative to the key)
"""
import json
import os
import struct
import sys
import zlib

from PIL import Image

import export_sprites
import hkassets

SPRITES = {"bit1": 2197, "bit2": 2415, "bit3": 3101, "bit4": 2738, "bit5": 1966,
           "shield_core": 1774, "shield_core1": 1831, "shield_core2": 2175, "shield_core3": 2719,
           "shield_piece": 2508, "haze": 3023, "haze_red": 3023, "haze_purple": 3023, "haze_pink": 3023, "orange_flash": 3613}
# SpriteRenderer colours baked into the image: Brumm_shield/haze2, Dung Explosion/orange flash
TINTS = {"haze_red": (0.9706, 0.2783, 0.2783), "orange_flash": (0.4044, 0.2632, 0.0476),
         "haze_purple": (0.3304, 0.1219, 0.4044), "haze_pink": (0.9047, 0.6569, 0.9926)}  # SD Charge Glow / Burst Glow
CAREFREE_CLIP = 1074
PATHS = ["Shield_core", "Shield_ring", "Shield_ring/brumm_shield_pieces_0000_Layer-2",
         "Shield_ring/brumm_shield_pieces_0000_Layer-2 (1)", "grimm_flame_particle", "haze2"]
SIZES = {1: 3, 2: 4, 3: 3, 4: 3}  # transform attributes: position, rotation, scale, euler
TRANSFORM = {1: "pos", 2: "rot", 3: "scale", 4: "euler"}
FLOATS = {zlib.crc32(n.encode()): n for n in (
    "m_IsActive", "m_Color.r", "m_Color.g", "m_Color.b", "m_Color.a", "m_Enabled", "m_Volume", "m_Pitch")}


def streamed_keys(words, n):
    """Muscle-clip StreamedClip: frames of (time, count, count × (curve index, c3, c2, c1, c0))."""
    f = lambda w: struct.unpack("<f", struct.pack("<I", w))[0]
    curves = [[] for _ in range(n)]
    i = 0
    while i < len(words):
        t, count = f(words[i]), words[i + 1]
        i += 2
        for _ in range(count):
            k = words[i]
            c = [f(w) for w in words[i + 1:i + 5]]
            if t < 1e30:
                curves[k].append([max(t, 0.0) if t > -1e30 else 0.0, *c])
            i += 5
    for c in curves:  # the -inf frame only matters before t = 0
        while len(c) > 1 and c[1][0] <= 0:
            c.pop(0)
    return curves


def carefree():
    env = hkassets.load("resources.assets")
    objs = next(x for x in env.files.values() if hasattr(x, "objects")).objects
    a = objs[CAREFREE_CLIP].read_typetree(check_read=False)
    names = {zlib.crc32(p.encode()): p for p in PATHS}
    clip = a["m_MuscleClip"]["m_Clip"]["data"]["m_StreamedClip"]
    curves = streamed_keys(clip["data"], clip["curveCount"] + clip.get("discreteCurveCount", 0))
    out, i = {}, 0
    for b in a["m_ClipBindingConstant"]["genericBindings"]:
        path = names.get(b["path"], str(b["path"]))
        attr = b["attribute"]
        if b["typeID"] == 4:
            n, key = SIZES[attr], TRANSFORM[attr]
        else:
            n, key = 1, FLOATS.get(attr, str(attr))
        if i + n > len(curves):
            break
        out.setdefault(path, {})[key] = [[[round(v, 6) for v in k] for k in c] for c in curves[i:i + n]]
        i += n
    return {"length": a["m_MuscleClip"]["m_StopTime"], "curves": out}


def main():
    out = sys.argv[1]
    sp = os.path.join(out, "sprites")
    os.makedirs(sp, exist_ok=True)
    meta = {n: export_sprites.unity_sprite("resources.assets", pid, n, sp)[1] for n, pid in SPRITES.items()}
    for n, rgb in TINTS.items():
        path = os.path.join(sp, n + ".png")
        bands = Image.open(path).convert("RGBA").split()
        Image.merge("RGBA", [b.point(lambda v, k=k: round(v * k)) for b, k in zip(bands, rgb)] + [bands[3]]).save(path)
    with open(os.path.join(sp, "sprites.json"), "w") as f:
        json.dump(meta, f, indent=1)
    with open(os.path.join(out, "carefree.json"), "w") as f:
        json.dump(carefree(), f)


if __name__ == "__main__":
    main()
