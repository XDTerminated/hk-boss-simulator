"""Export the sprite side of the effect prefabs the trainer plays (jump, landing and dash effects, hit flashes, spell
impacts, focus effects…): object trees with transforms, SpriteRenderers (with their Animator's sprite clip),
tk2d animators and the few scripts that end or fade them.

usage: python export_fx.py <out dir>

Writes <out>/fx.json {sprites: {key: meta}, libs: {id: folder}, prefabs: {name: node}} and the sprites as PNGs.
  node = {n, p: [x, y, z], s: [x, y, z], r: z degrees, a: active, c: [children],
          spr: {f: sprite key, color, layer, order, blend?},                         SpriteRenderer
          anim: {len, loop, f: [sprite keys | null], curves: {child path: {pos|scale|euler|rot|m_Color.x|sprite: [keys…]}}},
                the Animator's clip; keys are [time, c3, c2, c1, c0] cubics, "sprite" evaluates to an index into f
          tk: {lib, clip, auto, sc: tk2dSprite scale, color},                        tk2dSprite(Animator)
          fade: SimpleSpriteFade seconds (to alpha 0, then off), once: DeactivateAfter2dtkAnimation,
          wave: [accelStart, scaleMultiplier] WaveEffectControl, rot: [min, max] RandomRotationRange, ps: true when the object has a ParticleSystem}
ParticleSystems themselves come from export_particles.py (same prefab trees).
"""
import json
import math
import os
import sys
import zlib

import hkassets
from export_charms import FLOATS, SIZES, TRANSFORM, streamed_keys
from export_sprites import objs_of, unity_sprite
from export_tk2d import blend_mode

KNIGHT = 3916
# name -> (assets file, GameObject)
ROOTS = {
    "Jump Effects": 4137, "Soft Land Effect": 4092, "Hard Land Effect": 4666, "Dash Effect": 6954, "Dash Burst": 5116,
    "Shadow Burst": 7760, "Shadow Burst Down": 7369, "Shadow Ring": 7524, "Shadow Recharge": 5449, "Double J Wings": 4011,
    "White Flash DJ": 4989, "Wall Puff": 4544, "Soul Burst": 4371, "Damage Effect": 7724, "Focus Effects": 6674, "Spells": 7298,
    "Fireball Hit": 6360, "Sharp Shadow Impact": 4817, "Hit Flash Orange": 6978, "Hit Flash Black": 6977, "Splat Explode Blue": 7029, "Blue Flash": 4524,
    "Fireball Top": 5396, "Fireball2 Top": 7224, "Fireball": 5757, "Fireball2 Spiral": 4942, "White Flash R": 5267,
    "Strike Nail R": 7281, "Slash Impact R": 4006, "Block Hit": 4956, "Geo Get": 7875, "Slash Effect GhostDark1": 4359, "double health hit": 6473, "Roar Wave Emitter Scream": 5709,
}
ROOTS = {k: ("resources.assets", v) for k, v in ROOTS.items()}
ROOTS["Strike Nail"] = ("sharedassets6.assets", 508)
ROOTS["Death Explode Boss"] = ("sharedassets32.assets", 234)
# tk2dSpriteAnimation library -> exported folder (tools/setup_assets.py TK2D)
LIBS = {20600: "knight", 23263: "spells", 23262: "effects/fireball", 21298: "effects/hit", 23373: "effects/dust",
        23737: "effects/focus", 20665: "ui/hud/hud_anim", 23266: "effects/geo_get"}
# branches for other floors: both arenas are environmentType 0 (dust)
SKIP = {"Grass", "Bone", "Metal", "Spa", "Wet", "Splash", "Water Cut"}


class Export:
    def __init__(self, out):
        self.out = out
        self.sprites = {}
        self.libs = {}
        self.classes = hkassets.script_classes()

    def deref(self, fname, ref):
        if not ref or not ref["m_PathID"]:
            return None, None
        if ref["m_FileID"]:
            af = next(iter(objs_of(fname).values())).assets_file
            fname = os.path.basename(af.externals[ref["m_FileID"] - 1].path)
            if not os.path.exists(os.path.join(hkassets.DATA_DIR, fname)):
                return None, None
        return fname, ref["m_PathID"]

    def sprite(self, fname, ref):
        f, pid = self.deref(fname, ref)
        if not f or pid not in objs_of(f):
            return None
        key = f"{f.split('.')[0]}_{pid}"
        if key not in self.sprites:
            self.sprites[key] = unity_sprite(f, pid, key, self.out)[1]
        return key

    def clip(self, fname, pid, names):
        """An AnimationClip's curves. Bindings number the curves of the streamed, dense and constant clips in turn."""
        a = objs_of(fname)[pid].read_typetree(check_read=False)
        c = a["m_MuscleClip"]["m_Clip"]
        c = c.get("data", c)
        st, dn = c["m_StreamedClip"], c["m_DenseClip"]
        curves = streamed_keys(st["data"], st["curveCount"] + st.get("discreteCurveCount", 0))
        n = dn["m_CurveCount"]
        for i in range(n):
            curves.append([[dn["m_BeginTime"] + k / dn["m_SampleRate"], 0, 0, 0, dn["m_SampleArray"][k * n + i]] for k in range(dn["m_FrameCount"])])
        curves += [[[0, 0, 0, 0, v]] for v in (c.get("m_ConstantClip") or {}).get("data", [])]
        out, i = {}, 0
        for b in a["m_ClipBindingConstant"]["genericBindings"]:
            if b["typeID"] == 4:
                k, key = SIZES[b["attribute"]], TRANSFORM[b["attribute"]]
            else:
                k, key = 1, "sprite" if b.get("isPPtrCurve") else FLOATS.get(b["attribute"])
            if key and b["path"] in names:
                out.setdefault(names[b["path"]], {})[key] = [[[round(v, 5) for v in q] for q in cu] for cu in curves[i:i + k]]
            i += k
        return {"len": round(a["m_MuscleClip"]["m_StopTime"], 4), "loop": bool(a["m_MuscleClip"]["m_LoopTime"]), "curves": out,
                "f": [self.sprite(fname, r) for r in a["m_ClipBindingConstant"]["pptrCurveMapping"]]}

    def node(self, fname, gid):
        objs = objs_of(fname)
        g = objs[gid].read_typetree(check_read=False)
        nd = {"n": g["m_Name"], "a": bool(g["m_IsActive"])}
        kids = []
        spr = anim = None
        for c in g["m_Component"]:
            o = objs.get(c["component"]["m_PathID"])
            if o is None:
                continue
            k = o.type.name
            if k == "Transform":
                t = o.read_typetree(check_read=False)
                q = t["m_LocalRotation"]
                nd["p"] = [round(t["m_LocalPosition"][i], 5) for i in "xyz"]
                nd["s"] = [round(t["m_LocalScale"][i], 5) for i in "xyz"]
                nd["r"] = round(math.degrees(2 * math.atan2(q["z"], q["w"])), 3)
                kids = [objs[x["m_PathID"]].read_typetree(check_read=False)["m_GameObject"]["m_PathID"] for x in t["m_Children"]]
            elif k == "SpriteRenderer":
                spr = o.read_typetree(check_read=False)
            elif k == "Animator":
                f, pid = self.deref(fname, o.read_typetree(check_read=False)["m_Controller"])
                if f:
                    clips = objs_of(f)[pid].read_typetree(check_read=False)["m_AnimationClips"]
                    cf, cp = self.deref(f, clips[0]) if clips else (None, None)
                    if cf:
                        anim = (cf, cp)
            elif k == "ParticleSystem":
                nd["ps"] = True
            elif k == "MonoBehaviour":
                cls = self.classes.get(hkassets.mono_script_ref(o)[1])
                if cls in ("tk2dSprite", "tk2dSpriteAnimator", "SimpleSpriteFade", "RandomRotationRange", "WaveEffectControl"):
                    m = o.read_typetree(check_read=False)
                    if cls == "tk2dSprite":
                        nd.setdefault("tk", {}).update(sc=[round(m["_scale"][i], 4) for i in "xy"], color=[round(m["_color"][i], 4) for i in "rgba"])
                    elif cls == "tk2dSpriteAnimator":
                        lf, lib = self.deref(fname, m["library"])
                        clip = objs_of(lf)[lib].read_typetree(check_read=False)["clips"][m["defaultClipId"]]["name"]
                        if lib not in LIBS:
                            raise SystemExit(f"! {g['m_Name']}: library {lib} is not exported")
                        self.libs[str(lib)] = LIBS[lib]
                        nd.setdefault("tk", {}).update(lib=str(lib), clip=clip, auto=bool(m.get("playAutomatically")))
                    elif cls == "SimpleSpriteFade":
                        nd["fade"] = round(m["fadeDuration"], 4)
                    elif cls == "WaveEffectControl":
                        nd["wave"] = [round(m["accelStart"], 4), round(m["scaleMultiplier"], 4)]
                    else:
                        nd["rot"] = [m["min"], m["max"]]
                elif cls == "DeactivateAfter2dtkAnimation":
                    nd["once"] = True
        if spr:
            s = {"f": self.sprite(fname, spr["m_Sprite"]), "color": [round(spr["m_Color"][i], 4) for i in "rgba"],
                 "layer": spr["m_SortingLayerID"], "order": spr["m_SortingOrder"]}
            b = blend_mode(next(iter(objs.values())).assets_file, spr["m_Materials"][0]) if spr["m_Materials"] else None
            if b:
                s["blend"] = b
            nd["spr"] = s
        ch = [self.node(fname, k) for k in kids if objs[k].read_typetree(check_read=False)["m_Name"] not in SKIP]
        if ch:
            nd["c"] = ch
        if anim:
            names = {0: ""}

            def paths(n, pre):
                for c in n.get("c", []):
                    names[zlib.crc32((pre + c["n"]).encode())] = pre + c["n"]
                    paths(c, pre + c["n"] + "/")
            paths(nd, "")
            nd["anim"] = self.clip(*anim, names)
        return nd


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    ex = Export(out)
    prefabs = {n: ex.node(f, g) for n, (f, g) in ROOTS.items()}
    with open(os.path.join(out, "fx.json"), "w", encoding="utf-8") as f:
        json.dump({"sprites": ex.sprites, "libs": ex.libs, "prefabs": prefabs}, f, separators=(",", ":"))
    print(f"{len(prefabs)} prefabs, {len(ex.sprites)} sprites, libraries {sorted(set(ex.libs.values()))}")


if __name__ == "__main__":
    main()
