"""Export Unity ParticleSystems (Shuriken) for the web simulator in src/render/particles.ts.

usage: python export_particles.py [--out ../public/extracted/particles] [--depth N] [--list]

Sources: every ParticleSystem in the fight scenes (level40 Crossroads_04, level46 Crossroads_10, level48
Crossroads_10_boss), the Knight prefab (resources.assets #3916), GlobalPrefabDefaults.bloodSplatterParticle, plus
every prefab reachable from those through GameObject references in MonoBehaviours / PlayMakerFSMs (depth-limited),
and a few prefabs listed in EXTRA_ROOTS.

Output:
  systems/<id>.json   one per distinct system: main/initial settings and every *enabled* module, with
                      MinMaxCurves {m: minMaxState, s: scalar, n: minScalar, c: maxCurve keys, d: minCurve keys} (keys
                      [time, value, inSlope, outSlope] or [.., weightedMode, inWeight, outWeight]), MinMaxGradients
                      {m, c0/c1 colours, g0/g1 gradients {c: [[t, r, g, b]], a: [[t, a]], f: fixed}}, the renderer and
                      its material (shader, blend, tint, _MainTex -> textures/<name>.png).
  textures/*.png      material main textures.
  index.json          {physics: {gravity3d}, trees: {key: node}, prefabs: {name: key}, debris: {...}}
                      node = {n, id?, p: [x,y,z], q: [x,y,z,w], s: [x,y,z], a: activeSelf, k: [scripts], x: {extras}, c: [...]}
                      Trees are pruned to the branches that contain a ParticleSystem. Scene keys are "level48" etc.
                      (roots list), prefab keys "file:pathID".
"""
import argparse
import hashlib
import json
import math
import os
import re
import struct
import sys

import numpy as np

import audiolib
import export_boss
import hkassets

SCENES = ["level40", "level46", "level48"] + sorted({lv for b in export_boss.BOSSES.values() for lv in [b["room"], *(r[0] for r in b["roots"])]})
# (file, GameObject pathID): roots that are not found by following references
EXTRA_ROOTS = [
    ("resources.assets", 3916),  # Knight (Hero Death children: Particle Wave, Shade Particles, Ash L/R …)
    # charm effects spawned by the Knight's FSMs: Knight Spore Cloud, Knight Dung Trail, Knight Dung Cloud, Dung
    # Explosion, Spell Fluke Dung (+ Lv1, Lv2), Knight Hatchling, Weaverling, Orbit Shield
    *[("resources.assets", p) for p in (5567, 5568, 5569, 5661, 4019, 4022, 4020, 4832, 7722, 7743)],
    # HUD: Health (low health and Fury particles), HP Up Particles (+ Hive, HiveB), Soul Orb (can heal, vessel drain)
    *[("resources.assets", p) for p in (5652, 5625, 5626, 5627, 5361)],
    ("resources.assets", 4381),  # SceneParticlesController "default_particles": the dust motes around the camera
]
# FSM dumps whose GameObject references (CreateObject, SpawnObjectFromGlobalPool, FlingObjects…) are prefab roots
FSM_DIRS = [os.path.join("..", "public", "extracted", "fsm"), os.path.join("..", "public", "extracted", "bosses"), os.path.join("..", "reference", "fsm")]
# Rigidbody2D "particles" (GameObjects, not ParticleSystems) spawned by SpawnRandomObjects / FlingObjects*:
# rigidbody, collider, sprite art and the small behaviours that drive them
DEBRIS = ["Particle Rock Small", "Particle Rock Large", "Particle Rock Small Transient", "Particle Rock Tiny Transient",
          "Particle Rock Tiny Transient Plain", "Spatter Orange", "Geo Small", "Geo Med", "Geo Large",
          "Particle Rock Small Shrinker"]


def r6(v):
    if isinstance(v, float):
        if not math.isfinite(v):
            return 0.0 if math.isnan(v) else math.copysign(1e30, v)  # stepped AnimationCurve tangents
        r = round(v, 6)
        return 0.0 if r == 0 else r
    return v


def slug(s):
    return re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_").lower() or "ps"


# ------------------------------------------------------------------------------------------- compact values

def is_mmc(v):
    return isinstance(v, dict) and "minMaxState" in v and "scalar" in v


def is_mmg(v):
    return isinstance(v, dict) and "minMaxState" in v and "maxGradient" in v


def curve_keys(c):
    out = []
    for k in c.get("m_Curve", []):
        row = [r6(k["time"]), r6(k["value"]), r6(k["inSlope"]), r6(k["outSlope"])]
        if k.get("weightedMode", 0):
            row += [k["weightedMode"], r6(k["inWeight"]), r6(k["outWeight"])]
        out.append(row)
    return out


def mmc(v):
    m = v["minMaxState"]
    o = {"m": m, "s": r6(v["scalar"])}
    if m in (2, 3):  # two curves / two constants use the minimum
        o["n"] = r6(v["minScalar"])
    if m in (1, 2):
        o["c"] = curve_keys(v["maxCurve"])
    if m == 2:
        o["d"] = curve_keys(v["minCurve"])
    return o


def col(c):
    return [r6(c["r"]), r6(c["g"]), r6(c["b"]), r6(c["a"])]


def gradient(g):
    nc, na = g.get("m_NumColorKeys", 2), g.get("m_NumAlphaKeys", 2)
    cs = [[r6(g[f"ctime{i}"] / 65535)] + col(g[f"key{i}"])[:3] for i in range(nc)]
    al = [[r6(g[f"atime{i}"] / 65535), r6(g[f"key{i}"]["a"])] for i in range(na)]
    o = {"c": cs, "a": al}
    if g.get("m_Mode", 0) == 1:
        o["f"] = 1  # GradientMode.Fixed
    return o


def mmg(v):
    m = v["minMaxState"]
    o = {"m": m}
    if m in (0, 2):
        o["c1"] = col(v["maxColor"])
    if m == 2:
        o["c0"] = col(v["minColor"])
    if m in (1, 3, 4):
        o["g1"] = gradient(v["maxGradient"])
    if m == 3:
        o["g0"] = gradient(v["minGradient"])
    return o


def compact(v):
    if is_mmg(v):
        return mmg(v)
    if is_mmc(v):
        return mmc(v)
    if isinstance(v, dict):
        if "m_Curve" in v and "m_PreInfinity" in v:
            return curve_keys(v)
        if set(v.keys()) == {"m_FileID", "m_PathID"}:
            return None
        if set(v.keys()) <= {"x", "y", "z", "w"} and v:
            return [r6(v[k]) for k in ("x", "y", "z", "w") if k in v]
        out = {}
        for k, x in v.items():
            cx = compact(x)
            if cx is not None:
                out[k] = cx
        return out
    if isinstance(v, list):
        return [compact(x) for x in v]
    return r6(v)


# modules whose data we keep when enabled (others are listed as unsupported if enabled)
MODULES = ["ShapeModule", "EmissionModule", "SizeModule", "RotationModule", "ColorModule", "UVModule", "VelocityModule",
           "InheritVelocityModule", "LifetimeByEmitterSpeedModule", "ForceModule", "ExternalForcesModule",
           "ClampVelocityModule", "NoiseModule", "SizeBySpeedModule", "RotationBySpeedModule", "ColorBySpeedModule",
           "CollisionModule", "TriggerModule", "SubModule", "LightsModule", "TrailModule", "CustomDataModule"]
MAIN_KEYS = ["lengthInSec", "simulationSpeed", "stopAction", "cullingMode", "ringBufferMode", "emitterVelocityMode",
             "looping", "prewarm", "playOnAwake", "useUnscaledTime", "autoRandomSeed", "startDelay", "moveWithTransform",
             "scalingMode", "randomSeed"]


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


# ------------------------------------------------------------------------------------------- exporter

class Exporter:
    def __init__(self, out, depth):
        self.out = out
        self.depth = depth
        self.db = audiolib.AssetDB()
        self.classes = hkassets.script_classes()
        self.sorting = []
        self.gravity3d = [0, -9.81, 0]
        self._globals()
        self.systems = {}  # id -> json
        self.ps_ids = {}  # (file, ps pathID) -> id
        self.textures = {}  # (file, pathID) -> png name
        self.trees = {}
        self.prefabs = {}  # name -> key
        self.queue = []  # (file, go pathID, depth)
        self.seen_roots = set()
        self.unsupported = {}
        self.shaders = {}
        self.debris = {}

    def _globals(self):
        env = hkassets.load("globalgamemanagers")
        for o in env.objects:
            t = o.type.name
            if t == "TagManager":
                d = o.read_typetree(check_read=False)
                self.sorting = [{"name": s["name"], "id": s["uniqueID"] & 0xFFFFFFFF} for s in d["m_SortingLayers"]]
            elif t == "PhysicsManager":
                d = o.read_typetree(check_read=False)
                g = d.get("m_Gravity", {"x": 0, "y": -9.81, "z": 0})
                self.gravity3d = [r6(g["x"]), r6(g["y"]), r6(g["z"])]

    def tt(self, f, o):
        return self.db.tree(f, o)

    def script(self, o):
        try:
            return self.classes.get(hkassets.mono_script_ref(o)[1], "?")
        except Exception:  # noqa: BLE001
            return "?"

    # ---- GameObject references (prefab discovery)

    def go_refs(self, f, data, out):
        """Collect GameObject PPtrs anywhere in a typetree."""
        if isinstance(data, dict):
            if set(data.keys()) == {"m_FileID", "m_PathID"}:
                if data["m_PathID"]:
                    tf, o = self.db.resolve(f, data)
                    if o is not None and o.type.name == "GameObject":
                        out.add((tf, o.path_id))
                return
            for x in data.values():
                self.go_refs(f, x, out)
        elif isinstance(data, list):
            for x in data:
                self.go_refs(f, x, out)

    # ---- walking

    def walk(self, f, go_obj, depth, refs):
        """Node for a GameObject subtree (None when no ParticleSystem below)."""
        god = self.tt(f, go_obj)
        node = {"n": god.get("m_Name"), "a": bool(god.get("m_IsActive"))}
        tr = None
        scripts = []
        extras = {}
        ps_obj = psr_obj = None
        for c in god.get("m_Component", []):
            tf, co = self.db.resolve(f, c["component"])
            if co is None:
                continue
            t = co.type.name
            if t in ("Transform", "RectTransform"):
                tr = self.tt(tf, co)
            elif t == "ParticleSystem":
                ps_obj = (tf, co)
            elif t == "ParticleSystemRenderer":
                psr_obj = (tf, co)
            elif t == "MonoBehaviour":
                s = self.script(co)
                scripts.append(s)
                if depth < self.depth:
                    try:
                        self.go_refs(tf, self.tt(tf, co), refs)
                    except Exception:  # noqa: BLE001
                        pass
                if s in ("SetParticleScale", "SetZRandom", "KeepWorldScalePositive", "ParticleSystemAutoRecycle",
                         "ParticleSystemAutoDestroy", "RandomScale", "SetZ"):
                    try:
                        d = self.tt(tf, co)
                        extras[s] = {k: r6(v) for k, v in d.items() if not k.startswith("m_")}
                    except Exception:  # noqa: BLE001
                        extras[s] = {}
        if tr:
            p, q, s = tr["m_LocalPosition"], tr["m_LocalRotation"], tr["m_LocalScale"]
            node["p"] = [r6(p["x"]), r6(p["y"]), r6(p["z"])]
            node["q"] = [r6(q["x"]), r6(q["y"]), r6(q["z"]), r6(q["w"])]
            node["s"] = [r6(s["x"]), r6(s["y"]), r6(s["z"])]
        if scripts:
            node["k"] = scripts
        if extras:
            node["x"] = extras
        if ps_obj:
            node["id"] = self.system(ps_obj, psr_obj, god.get("m_Name"), (f, tr))
        children = []
        if tr:
            for ch in tr.get("m_Children", []):
                tf, cto = self.db.resolve(f, ch)
                if cto is None:
                    continue
                _, cgo = self.db.resolve(tf, self.tt(tf, cto)["m_GameObject"])
                if cgo is not None:
                    cn = self.walk(tf, cgo, depth, refs)
                    if cn:
                        children.append(cn)
        if children:
            node["c"] = children
        if "id" not in node and not children:
            return None
        return node

    def add_root(self, f, pid, depth):
        key = f"{f}:{pid}"
        if key in self.seen_roots:
            return
        self.seen_roots.add(key)
        o = self.db.obj(f, pid)
        if o is None:
            return
        refs = set()
        node = self.walk(self.db.load(f), o, depth, refs)
        name = self.tt(f, o).get("m_Name")
        if node:
            self.trees[key] = node
            self.prefabs.setdefault(name, key)
        for tf, rp in sorted(refs):
            if tf.startswith("level"):
                continue  # scene objects are covered by the scene walk
            self.queue.append((tf, rp, depth + 1))

    def add_scene(self, level):
        f = self.db.load(level)
        roots = []
        refs = set()
        for o in self.db.objs[f].values():
            if o.type.name not in ("Transform", "RectTransform"):
                continue
            tr = self.tt(f, o)
            if tr["m_Father"]["m_PathID"]:
                continue
            _, go = self.db.resolve(f, tr["m_GameObject"])
            if go is None:
                continue
            n = self.walk(f, go, 0, refs)
            if n:
                roots.append(n)
        self.trees[level] = {"n": level, "c": roots}
        for tf, rp in sorted(refs):
            if not tf.startswith("level"):
                self.queue.append((tf, rp, 1))

    # ---- one ParticleSystem

    def world_matrix(self, f, tr):
        m = np.eye(4)
        chain = []
        while tr is not None:
            chain.append(tr)
            fa = tr["m_Father"]
            if not fa["m_PathID"]:
                break
            tf, fo = self.db.resolve(f, fa)
            tr = self.tt(tf, fo) if fo is not None else None
        for t in reversed(chain):
            m = m @ trs(t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"])
        return m

    def planes(self, f, md, own):
        """Collision planes (Transforms): point and normal (the plane's +y) in the system's local space."""
        out = []
        if not own or not own[1]:
            return out
        wps = self.world_matrix(own[0], own[1])
        inv = np.linalg.inv(wps)
        rot = wps[:3, :3] / np.maximum(np.linalg.norm(wps[:3, :3], axis=0), 1e-9)[None, :]
        for pp in md.get("m_Planes", []):
            tf, po = self.db.resolve(f, pp)
            if po is None:
                continue
            wp = self.world_matrix(tf, self.tt(tf, po))
            p = inv @ wp[:, 3]
            nw = wp[:3, 1] / (np.linalg.norm(wp[:3, 1]) or 1)  # the plane's up axis
            n = rot.T @ nw
            out.append({"p": [r6(float(x)) for x in p[:3]], "n": [r6(float(x)) for x in n]})
        return out

    def system(self, ps_obj, psr_obj, name, own=None):
        f, o = ps_obj
        k = (f, o.path_id)
        if k in self.ps_ids:
            return self.ps_ids[k]
        self.ps_ids[k] = None  # cycle guard (sub emitters)
        d = self.tt(f, o)
        sysd = {"name": name, "src": f"{f}:{o.path_id}"}
        main = {kk: compact(d[kk]) for kk in MAIN_KEYS if kk in d}
        init = compact(d["InitialModule"])
        init.pop("enabled", None)
        sysd["main"] = main
        sysd["initial"] = init
        mods = {}
        for m in MODULES:
            md = d.get(m)
            # the emission module is kept even when disabled: SetParticleEmission (enableEmission) turns it on at runtime
            if not isinstance(md, dict) or (not md.get("enabled") and m != "EmissionModule"):
                continue
            if m == "SubModule":
                subs = []
                for s in md.get("subEmitters", []):
                    tf, so = self.db.resolve(f, s["emitter"])
                    if so is None:
                        continue
                    sgo_f, sgo = self.db.resolve(tf, self.tt(tf, so)["m_GameObject"])
                    srend = None
                    for c in self.tt(sgo_f, sgo)["m_Component"]:
                        cf, co = self.db.resolve(sgo_f, c["component"])
                        if co is not None and co.type.name == "ParticleSystemRenderer":
                            srend = (cf, co)
                    sid = self.system((tf, so), srend, self.tt(sgo_f, sgo).get("m_Name"), None)
                    subs.append({"id": sid, "type": s["type"], "properties": s["properties"],
                                 "probability": r6(s.get("emitProbability", 1.0))})
                mods[m] = {"subEmitters": subs}
                continue
            if m == "CollisionModule":
                c = compact(md)
                c.pop("m_Planes", None)
                if c.get("type") == 0:
                    c["planes"] = self.planes(f, md, own)
                mods[m] = c
                continue
            if m == "UVModule":
                c = compact(md)
                c.pop("sprites", None)
                mods[m] = c
                continue
            mods[m] = compact(md)
            if m not in ("ShapeModule", "EmissionModule", "SizeModule", "RotationModule", "ColorModule", "UVModule",
                         "VelocityModule", "ForceModule", "ClampVelocityModule", "InheritVelocityModule"):
                self.unsupported.setdefault(m, []).append(name)
        # shape: mesh/sprite references are not needed for the shapes HK uses
        sysd["modules"] = mods
        sysd["renderer"] = self.renderer(psr_obj) if psr_obj else None
        body = json.dumps(sysd, sort_keys=True)
        sid = f"{slug(name)}_{hashlib.sha1(body.encode()).hexdigest()[:8]}"
        sysd["id"] = sid
        self.systems[sid] = sysd
        self.ps_ids[k] = sid
        return sid

    def renderer(self, psr_obj):
        f, o = psr_obj
        d = self.tt(f, o)
        slid = d.get("m_SortingLayerID", 0) & 0xFFFFFFFF
        sl = next((i for i, s in enumerate(self.sorting) if s["id"] == slid), 0)
        r = {
            "enabled": bool(d.get("m_Enabled", 1)),
            "renderMode": d.get("m_RenderMode", 0),
            "sortMode": d.get("m_SortMode", 0),
            "minParticleSize": r6(d.get("m_MinParticleSize", 0)),
            "maxParticleSize": r6(d.get("m_MaxParticleSize", 0.5)),
            "cameraVelocityScale": r6(d.get("m_CameraVelocityScale", 0)),
            "velocityScale": r6(d.get("m_VelocityScale", 0)),
            "lengthScale": r6(d.get("m_LengthScale", 2)),
            "sortingFudge": r6(d.get("m_SortingFudge", 0)),
            "renderAlignment": d.get("m_RenderAlignment", 0),
            "pivot": compact(d.get("m_Pivot", {"x": 0, "y": 0, "z": 0})),
            "flip": compact(d.get("m_Flip", {"x": 0, "y": 0, "z": 0})),
            "allowRoll": bool(d.get("m_AllowRoll", True)),
            "sortingLayer": sl,
            "sortingLayerName": self.sorting[sl]["name"] if self.sorting else "Default",
            "sortingOrder": d.get("m_SortingOrder", 0),
        }
        mesh = d.get("m_Mesh") or {}
        if mesh.get("m_PathID"):
            mf, mo = self.db.resolve(f, mesh)
            r["mesh"] = mo.peek_name() if mo is not None else "?"
        mats = d.get("m_Materials", [])
        r["material"] = self.material(f, mats[0]) if mats and mats[0].get("m_PathID") else None
        return r

    def material(self, f, pptr):
        tf, mo = self.db.resolve(f, pptr)
        if mo is None:
            return {"name": "?", "shader": "?"}
        m = self.tt(tf, mo)
        sh_name = "?"
        sf, so = self.db.resolve(tf, m["m_Shader"])
        if so is not None:
            try:
                sh = so.read()
                sh_name = sh.m_ParsedForm.m_Name
            except Exception:  # noqa: BLE001
                sh_name = so.peek_name() or "?"
        props = m.get("m_SavedProperties", {})
        out = {"name": m.get("m_Name"), "shader": sh_name}
        self.shaders[sh_name] = self.shaders.get(sh_name, 0) + 1
        colors = {}
        for kv in props.get("m_Colors", []):
            k, v = (kv[0], kv[1]) if isinstance(kv, (list, tuple)) else (kv.get("first"), kv.get("second"))
            if k in ("_TintColor", "_Color"):
                colors[k] = col(v)
        floats = {}
        for kv in props.get("m_Floats", []):
            k, v = (kv[0], kv[1]) if isinstance(kv, (list, tuple)) else (kv.get("first"), kv.get("second"))
            if k in ("_InvFade", "_Cutoff", "_Mode", "_SrcBlend", "_DstBlend", "_ColorMask", "_Glossiness"):
                floats[k] = r6(v)
        for kv in props.get("m_TexEnvs", []):
            k, v = (kv[0], kv[1]) if isinstance(kv, (list, tuple)) else (kv.get("first"), kv.get("second"))
            if k != "_MainTex":
                continue
            tex = v.get("m_Texture", {})
            if tex.get("m_PathID"):
                out["texture"] = self.texture(tf, tex)
                out["texScale"] = compact(v.get("m_Scale"))
                out["texOffset"] = compact(v.get("m_Offset"))
        if colors:
            out["colors"] = colors
        if floats:
            out["floats"] = floats
        return out

    def texture(self, f, pptr):
        tf, to = self.db.resolve(f, pptr)
        if to is None:
            return None
        key = (tf, to.path_id)
        if key not in self.textures:
            t = to.read()
            name = f"{slug(t.m_Name)}_{to.path_id}.png"
            path = os.path.join(self.out, "textures", name)
            if not os.path.exists(path):
                img = t.image
                img.save(path)
            self.textures[key] = {"file": name, "w": t.m_Width, "h": t.m_Height}
        return self.textures[key]

    # ---- debris rocks (sprite rigidbodies spawned by SpawnRandomObjects / FlingObjects)

    def add_debris(self):
        import export_sprites
        sp_out = os.path.join(self.out, "sprites")
        os.makedirs(sp_out, exist_ok=True)
        sprites = {}
        f = self.db.load("resources.assets")
        found = {}
        for o in self.db.objs[f].values():
            if o.type.name != "GameObject":
                continue
            n = o.peek_name()
            if n in DEBRIS and n not in found:
                found[n] = o
        libs = {}
        for n, o in found.items():
            god = self.tt(f, o)
            info = {"file": f, "pathID": o.path_id, "layer": god.get("m_Layer"), "scripts": []}
            for c in god["m_Component"]:
                tf, co = self.db.resolve(f, c["component"])
                if co is None:
                    continue
                t = co.type.name
                if t == "Rigidbody2D":
                    d = self.tt(tf, co)
                    info["rigidbody"] = {"mass": r6(d["m_Mass"]), "gravityScale": r6(d["m_GravityScale"]),
                                         "linearDamping": r6(d.get("m_LinearDamping", 0)),
                                         "angularDamping": r6(d.get("m_AngularDamping", 0.05)),
                                         "constraints": d.get("m_Constraints", 0), "bodyType": d.get("m_BodyType", 0)}
                elif t in ("BoxCollider2D", "CircleCollider2D"):
                    d = self.tt(tf, co)
                    mf, mo = self.db.resolve(tf, d["m_Material"]) if d["m_Material"]["m_PathID"] else (None, None)
                    md = self.tt(mf, mo) if mo is not None else {}
                    col = {"offset": compact(d["m_Offset"]), "isTrigger": bool(d.get("m_IsTrigger")),
                           "friction": r6(md.get("friction", 0.4)), "bounciness": r6(md.get("bounciness", 0))}
                    if t == "BoxCollider2D":
                        col["size"] = compact(d["m_Size"])
                        info["box"] = col
                    else:
                        col["radius"] = r6(d["m_Radius"])
                        info["circle"] = col
                elif t == "SpriteRenderer":
                    d = self.tt(tf, co)
                    info["spriteRenderer"] = {"color": col4(d.get("m_Color")), "sortingOrder": d.get("m_SortingOrder", 0)}
                elif t == "MonoBehaviour":
                    sname = self.script(co)
                    raw = co.get_raw_data()
                    info["scripts"].append(sname)
                    try:
                        if sname == "tk2dSprite":
                            d = self.tt(tf, co)
                            cf, cobj = self.db.resolve(tf, d["collection"])
                            cd = self.tt(cf, cobj)
                            names = [x["name"] for x in cd["spriteDefinitions"]]
                            info["collection"] = {"file": cf, "pathID": cobj.path_id, "name": cd.get("spriteCollectionName")}
                            info["sprite"] = names[d.get("_spriteId", 0)]
                            info["color"] = col4(d.get("_color"))
                        elif sname == "tk2dSpriteAnimator":
                            d = self.tt(tf, co)
                            lf, lo = self.db.resolve(tf, d["library"])
                            ld = self.tt(lf, lo)
                            info["library"] = {"file": lf, "pathID": lo.path_id, "name": ld.get("m_Name"),
                                               "dir": f"lib_{slug(ld.get('m_Name') or 'lib')}"}
                            libs[(lf, lo.path_id)] = info["library"]["dir"]
                        elif sname == "ObjectBounce":
                            d = self.tt(tf, co)
                            info["objectBounce"] = {"bounceFactor": r6(d["bounceFactor"]), "speedThreshold": r6(d["speedThreshold"])}
                        elif sname == "DebrisParticle":
                            info["debrisParticle"] = parse_debris(raw)
                        elif sname == "FinishingRigidBody":
                            info["finishingRigidBody"] = parse_tail(raw, "<ffiB", ["waitDuration", "shrinkDuration", "conclusion", "persistOffScreen"])
                        elif sname == "AutoRecycleSelf":
                            info["autoRecycleSelf"] = parse_tail(raw, "<ifB", ["afterEvent", "timeToWait", "isRealtime"])
                        elif sname == "DeactivateAfterDelay":
                            info["deactivateAfterDelay"] = parse_tail(raw, "<fBB", ["time", "stayInPlace", "isRealtime"])
                        elif sname == "SpatterOrange":
                            d = self.tt(tf, co)
                            names = []
                            for sp in d.get("sprites", []):
                                sf, so = self.db.resolve(tf, sp)
                                if so is None:
                                    continue
                                nm, meta = export_sprites.unity_sprite(sf, so.path_id, None, sp_out)
                                sprites[nm] = meta
                                names.append(nm)
                            info["spatterOrange"] = {"sprites": names, **{k: r6(d[k]) for k in (
                                "scaleModifierMin", "scaleModifierMax", "splashScaleMin", "splashScaleMax", "fps") if k in d}}
                        elif sname == "GeoControl":
                            d = self.tt(tf, co)
                            info["geoControl"] = {"type": d.get("type", 0), "sizes": [
                                {"idleAnim": z.get("idleAnim"), "airAnim": z.get("airAnim"), "value": z.get("value")} for z in d.get("sizes", [])]}
                    except Exception as e:  # noqa: BLE001
                        info.setdefault("errors", []).append(f"{sname}: {e!r}"[:200])
            # the tk2d sprites a debris rock can show
            if "collection" in info and "library" not in info:
                c = info["collection"]
                ids = (info.get("debrisParticle") or {}).get("randomSpriteIds") or [info["sprite"]]
                for nm in ids:
                    key = f"{slug(c['name'])}_{slug(nm)}"
                    if key not in sprites:
                        _, meta = export_sprites.tk2d_sprite(c["file"], c["pathID"], nm, key, sp_out)
                        sprites[key] = meta
                info["spriteKeys"] = [f"{slug(c['name'])}_{slug(nm)}" for nm in ids]
            self.debris[n] = info
        with open(os.path.join(sp_out, "sprites.json"), "w") as fh:
            json.dump(sprites, fh, indent=1)
        # tk2d libraries (geo coins) -> sprites/<dir>/ via export_tk2d.py
        import subprocess
        for (lf, lid), d in libs.items():
            subprocess.run([sys.executable, "export_tk2d.py", lf, str(lid), os.path.join(self.out, "sprites", d)], check=False,
                           stdout=subprocess.DEVNULL)

    # ---- run

    def run(self, listing=False):
        os.makedirs(os.path.join(self.out, "systems"), exist_ok=True)
        for fn in os.listdir(os.path.join(self.out, "systems")):
            if fn.endswith(".json"):
                os.remove(os.path.join(self.out, "systems", fn))  # ids are content hashes: drop stale ones
        os.makedirs(os.path.join(self.out, "textures"), exist_ok=True)
        for lv in SCENES:
            print("scene", lv, file=sys.stderr)
            self.add_scene(lv)
        gpd = self.blood_prefab()
        if gpd:
            self.queue.append((*gpd, 0))
        for f, pid in EXTRA_ROOTS:
            self.queue.append((f, pid, 0))
        for f, pid in [*fsm_refs(), *boss_refs()]:
            self.queue.append((f, pid, 1))
        while self.queue:
            f, pid, depth = self.queue.pop(0)
            if depth > self.depth:
                continue
            self.add_root(f, pid, depth)
        self.add_debris()
        for sid, s in self.systems.items():
            with open(os.path.join(self.out, "systems", f"{sid}.json"), "w", encoding="utf8") as fh:
                json.dump(s, fh, separators=(",", ":"))
        index = {
            "physics": {"gravity3d": self.gravity3d},
            "bloodPrefab": f"{gpd[0]}:{gpd[1]}" if gpd else None,
            "bloodDefaults": self.blood_defaults,
            "sortingLayers": [s["name"] for s in self.sorting],
            "trees": self.trees,
            "prefabs": self.prefabs,
            "debris": self.debris,
        }
        with open(os.path.join(self.out, "index.json"), "w", encoding="utf8") as fh:
            json.dump(index, fh, separators=(",", ":"))
        print(f"{len(self.systems)} systems, {len(self.textures)} textures, {len(self.trees)} trees, "
              f"{len(self.prefabs)} prefabs; shaders {self.shaders}")
        if self.unsupported:
            print("modules beyond the simulator's core set:", {k: sorted(set(v)) for k, v in self.unsupported.items()})
        if listing:
            def show(n, d=0):
                print("  " * d + n["n"] + (f"  [{n['id']}]" if n.get("id") else "") + ("" if n.get("a", True) else " (off)"))
                for c in n.get("c", []):
                    show(c, d + 1)
            for k, t in self.trees.items():
                print("==", k)
                show(t)

    def blood_prefab(self):
        f = self.db.load("resources.assets")
        ids = {k for k, v in self.classes.items() if v == "GlobalPrefabDefaults"}
        for o in self.db.objs[f].values():
            if o.type.name == "MonoBehaviour":
                try:
                    if hkassets.mono_script_ref(o)[1] in ids:
                        d = self.tt(f, o)
                        self.blood_defaults = {"speedMultiplier": r6(d["speedMultiplier"]), "amountMultiplier": r6(d["amountMultiplier"])}
                        tf, go = self.db.resolve(f, d["bloodSplatterParticle"])
                        return (tf, go.path_id)
                except Exception:  # noqa: BLE001
                    continue
        self.blood_defaults = None
        return None


def fsm_refs():
    """(file, pathID) of every prefab GameObject referenced from the FSM dumps."""
    pat = re.compile(r'"file":\s*"([^"]+)",\s*"pathID":\s*(\d+),\s*"type":\s*"GameObject"')
    out = set()
    for d in FSM_DIRS:
        for root, _, files in os.walk(d):
            for fn in files:
                if fn.endswith(".json"):
                    with open(os.path.join(root, fn), encoding="utf8") as fh:
                        for f, pid in pat.findall(fh.read()):
                            if not f.startswith("level"):
                                out.add((f.lower(), int(pid)))
    return sorted(out)


def boss_refs():
    """(file, pathID) of every prefab the exported bosses' objects reference (export_boss.py)."""
    out = set()
    for b in export_boss.BOSSES:
        p = os.path.join("..", "public", "extracted", "bosses", b, "objects.json")
        if os.path.exists(p):
            with open(p, encoding="utf8") as fh:
                out |= {(f, int(i)) for f, i in (r.rsplit(":", 1) for r in json.load(fh)["goRefs"])}
    return sorted(out)


def col4(c):
    if not isinstance(c, dict):
        return [1, 1, 1, 1]
    return [r6(c.get("r", 1)), r6(c.get("g", 1)), r6(c.get("b", 1)), r6(c.get("a", 1))]


def parse_tail(raw, fmt, names):
    """MonoBehaviour fields after the 32-byte header + empty m_Name (4-byte length)."""
    off = 12 + 4 + 12 + 4  # m_GameObject, m_Enabled(+pad), m_Script, m_Name length (empty)
    vals = struct.unpack_from(fmt, raw, off)
    return {n: r6(v) for n, v in zip(names, vals)}


def parse_debris(raw):
    """DebrisParticle: string[] randomSpriteIds, float startZ, scaleMin, scaleMax, blackChance."""
    off = 12 + 4 + 12 + 4
    n = struct.unpack_from("<i", raw, off)[0]
    off += 4
    ids = []
    for _ in range(n):
        ln = struct.unpack_from("<i", raw, off)[0]
        off += 4
        ids.append(raw[off:off + ln].decode("utf8"))
        off += ln
        off = (off + 3) & ~3
    startZ, smin, smax, black = struct.unpack_from("<ffff", raw, off)
    return {"randomSpriteIds": ids, "startZ": r6(startZ), "scaleMin": r6(smin), "scaleMax": r6(smax), "blackChance": r6(black)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join("..", "public", "extracted", "particles"))
    ap.add_argument("--depth", type=int, default=2)
    ap.add_argument("--list", action="store_true")
    a = ap.parse_args()
    Exporter(a.out, a.depth).run(a.list)


if __name__ == "__main__":
    main()
