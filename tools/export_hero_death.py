"""Export the art used by the Knight's death sequence (Knight/Hero Death and the prefabs its FSM spawns).

usage: python export_hero_death.py [out dir]   (default ../public/extracted/effects/death)

Writes sprites.json {name: {file, w, h, ppu, pivot: [px, py]}} plus one PNG per Unity Sprite / Texture2D:
  Corpse Nail Hero (SpriteRenderer sprite #2420), skull_chip1/2 (#1749, #2030),
  Death Crack AnimationClip "death_crack_new" sprites (#2708, #3567, #2658, #2557),
  particle textures particle_01 (#420, material Particle_Shade) and Particles_ash (#297, 1x3 sheet).
The Shade (library #22801) is exported separately: python export_tk2d.py resources.assets 22801 ../public/extracted/knight_shade
"""
import json
import os
import sys

import hkassets

SPRITES = {
    "corpse_nail": 2420,
    "skull_chip1": 1749,
    "skull_chip2": 2030,
    "death_crack0": 2708,
    "death_crack1": 3567,
    "death_crack2": 2658,
    "death_crack3": 2557,
}
TEXTURES = {"particle_01": 420, "particles_ash": 297}


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "../public/extracted/effects/death"
    os.makedirs(out, exist_ok=True)
    env = hkassets.load("resources.assets")
    objs = {o.path_id: o for o in env.objects}
    meta = {}
    for name, pid in SPRITES.items():
        s = objs[pid].read()
        img = s.image
        img.save(os.path.join(out, f"{name}.png"))
        tree = objs[pid].read_typetree(check_read=False)
        rect = tree["m_Rect"]
        piv = tree["m_Pivot"]
        meta[name] = {"file": f"{name}.png", "w": img.width, "h": img.height, "ppu": tree["m_PixelsToUnits"],
                      "pivot": [piv["x"], piv["y"]], "rect": [rect["width"], rect["height"]]}
        print(name, img.size, meta[name]["ppu"], meta[name]["pivot"])
    for name, pid in TEXTURES.items():
        t = objs[pid].read()
        t.image.save(os.path.join(out, f"{name}.png"))
        meta[name] = {"file": f"{name}.png", "w": t.image.width, "h": t.image.height}
        print(name, t.image.size)
    with open(os.path.join(out, "sprites.json"), "w") as f:
        json.dump(meta, f, indent=1)


if __name__ == "__main__":
    main()
