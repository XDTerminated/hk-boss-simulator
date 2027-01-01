"""Export a boss fight's GameObjects so src/bosses/kit.ts can build them without hand-copied values.

usage: python export_boss.py <boss id> [--list]       (run from tools/; ids are in BOSSES)

For the boss's scene roots, plus every prefab they reference (FSM actions, EnemyDeathEffects, pools…), writes
  ../public/extracted/bosses/<id>/objects.json
      roots / prefabs: node = {n, id, tag, layer, on, p, rz, ry, s, tk?, sr?, rb?, col?, audio?, ps?, mb?, fsm?, c?}
        tk   tk2dSprite + animator {lib, clip, auto, color, scale, mesh}      lib = key of `libs`
        sr   SpriteRenderer {sprite, color, mesh, order, layer}
        rb   Rigidbody2D {type, g, drag, adrag, con, m, sim}
        col  2D colliders {t, o, size | r | paths, trig, on, f, b}
        audio  AudioSource {clip, loop, awake, vol, pitch, …rolloff}
        mb   other scripts {name: [fields…]}, object references as "file:pathID|name"
        fsm  PlayMakerFSM ids into fsm.json
  .../fsm.json         {id: FSM dump}
  ../public/extracted/bosses/libs/<key>/   tk2d libraries with colliders.json
  ../public/extracted/audio/<id>/          every clip the fight's FSMs and components name
"""
import json
import math
import os
import re
import struct
import subprocess
import sys

os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
sys.dont_write_bytecode = True
import dump_fsm  # noqa: E402
import hkassets  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "extracted")

# id: room (level of the SceneManager), scene objects (level file, GameObject names), clips played by components only
BOSSES = {
    "hornet": {
        "room": "level132",
        "roots": [("level133", ["Hornet Saver", "Hornet Boss 1"]),
                  ("level132", ["Battle Gate A", "Battle Gate (1)", "Camera Locks Boss"])],
        "audio": ["resources.assets:enemy_damage", "resources.assets:enemy_death_sword", "sharedassets40.assets:Boss Defeat"],
    },
    "mawlek": {
        "room": "level45",
        "roots": [("level45", ["Battle Scene", "Battle Gate", "Battle Gate 1", "Mawlek Body"])],
        "audio": ["resources.assets:enemy_damage", "resources.assets:enemy_death_sword", "sharedassets40.assets:Boss Defeat"],
    },
    "mantis_lords": {
        "room": "level179",
        "roots": [("level180", ["Mantis Battle", "Shot Mantis Lord"])],
        "audio": ["resources.assets:enemy_damage", "resources.assets:enemy_death_sword", "sharedassets40.assets:Boss Defeat"],
    },
}
SKIP_SCRIPTS = {"PlayMakerFSM", "tk2dSprite", "tk2dSpriteAnimator", "PlayMakerFixedUpdate", "PlayMakerCollisionEnter2D",
                "PlayMakerUnity2DProxy", "PersistentBoolItem"}
# prefabs with their own port (render/effects.ts, render/fx.ts, heroDeath…) or that only make sound
KNOWN = re.compile(r"^(Audio Player|Geo |Particle Rock|Spatter|Slam Effect|Hero|Knight|Strike Nail|Slash Impact|Nail(?! Clash)|Fireball|Sharp Shadow"
                   r"|Journal Update Msg|Arrow Prompt|dream_essence|Corpse Splat|Dream Impact|Block Hit|Hit (Crack|Flash|Puff)|Death (Wave|Puff|Explode)|Dust (Hit|Land)|Blood)")


class Files:
    def __init__(self):
        self.envs = {}
        self.classes = hkassets.script_classes()

    def objs(self, f):
        if f not in self.envs:
            self.envs[f] = {o.path_id: o for o in hkassets.load(f).objects}
        return self.envs[f]


F = Files()
CACHE = {}


def rd(f, pid):
    k = (f, pid)
    if k not in CACHE:
        CACHE[k] = F.objs(f)[pid].read_typetree(check_read=False)
    return CACHE[k]


def r5(v):
    return round(v, 5) if isinstance(v, float) and math.isfinite(v) else (1e30 if isinstance(v, float) else v)


def ref(obj, p):
    """PPtr -> (file, pathID) or None"""
    if not p or not p.get("m_PathID"):
        return None
    return hkassets.external_name(obj, p["m_FileID"]), p["m_PathID"]


def obj_name(f, pid):
    try:
        t = rd(f, pid)
    except Exception:  # noqa: BLE001
        return None
    if "m_Name" in t and t["m_Name"]:
        return t["m_Name"]
    if "m_GameObject" in t:
        return rd(f, t["m_GameObject"]["m_PathID"]).get("m_Name")
    return None


def go_of(f, pid):
    """GameObject pathID of a GameObject or component"""
    o = F.objs(f).get(pid)
    if o is None:
        return None
    if o.type.name == "GameObject":
        return pid
    if o.type.name == "MonoBehaviour":
        return struct.unpack_from("<iq", o.get_raw_data(), 0)[1] or None
    return rd(f, pid).get("m_GameObject", {}).get("m_PathID") or None


def compact(obj, v, found):
    if isinstance(v, dict):
        if set(v) == {"m_FileID", "m_PathID"}:
            r = ref(obj, v)
            if not r:
                return None
            n = None
            if r[0].endswith(".assets") or r[0].startswith("level"):
                n = obj_name(*r)
                found.append(r)
            return f"{r[0]}:{r[1]}|{n or ''}"
        if "m_Curve" in v:
            return [[r5(k["time"]), r5(k["value"]), r5(k["inSlope"]), r5(k["outSlope"])] for k in v["m_Curve"]]
        if v and set(v) <= {"x", "y", "z", "w"}:
            return [r5(x) for x in v.values()]
        return {k: compact(obj, x, found) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [compact(obj, x, found) for x in v]
    return r5(v)


LIBS = {}
CLIPS = set()
FSMS = {}
SPRITES = {}


def lib_key(r):
    k = f"{r[0].replace('.assets', '')}_{r[1]}"
    LIBS[k] = r
    return k


def rolloff(t):
    c = lambda k: [[r5(x["time"]), r5(x["value"]), r5(x["inSlope"]), r5(x["outSlope"])] for x in t[k]["m_Curve"]]  # noqa: E731
    return {"blend": c("panLevelCustomCurve"), "spread": c("spreadCustomCurve"), "curve": c("rolloffCustomCurve"), "mode": t["rolloffMode"],
            "min": r5(t["MinDistance"]), "max": r5(t["MaxDistance"]), "doppler": r5(t["DopplerLevel"]), "pan": r5(t["Pan2D"])}


def node(f, gid, refs):
    go = rd(f, gid)
    n = {"n": go["m_Name"], "id": f"{f}:{gid}", "layer": go["m_Layer"]}
    if go.get("m_Tag"):
        n["tag"] = go["m_Tag"]
    if not go["m_IsActive"]:
        n["on"] = False
    kids = []
    for c in go["m_Component"]:
        pid = c["component"]["m_PathID"]
        o = F.objs(f).get(pid)
        if o is None:
            continue
        ty = o.type.name
        if ty == "MonoBehaviour":
            fid, spid = hkassets.mono_script_ref(o)
            cls = F.classes.get(spid, "?")
            if cls == "PlayMakerFSM":
                if not o.get_raw_data()[12]:  # m_GameObject (fileID, pathID), m_Enabled: a disabled component never runs
                    print(f"  {n['n']}: FSM component {pid} is disabled")
                    continue
                n.setdefault("fsm", []).append(f"{f}:{pid}")
                continue
            if cls in ("PlayMakerFixedUpdate", "PlayMakerUnity2DProxy", "PersistentBoolItem"):
                continue
            try:
                t = rd(f, pid)
            except Exception as e:  # noqa: BLE001
                print(f"  ! {n['n']}/{cls}: {e}")
                continue
            if cls in ("tk2dSprite", "tk2dSpriteAnimator"):
                tk = n.setdefault("tk", {})
                if cls == "tk2dSprite":
                    col = t["_color"]
                    tk["sprite"] = t["_spriteId"]
                    tk["coll"] = ":".join(map(str, ref(o, t["collection"]) or ("", 0)))
                    tk["color"] = [r5(col[x]) for x in "rgba"]
                    tk["scale"] = [r5(t["_scale"]["x"]), r5(t["_scale"]["y"])]
                else:
                    r = ref(o, t["library"])
                    if r:
                        tk["lib"] = lib_key(r)
                        clips = rd(*r)["clips"]
                        i = t["defaultClipId"]
                        tk["clip"] = clips[i]["name"] if 0 <= i < len(clips) else None
                        tk["auto"] = bool(t["playAutomatically"])
                continue
            data = {k: compact(o, v, refs) for k, v in t.items() if not k.startswith("m_")}
            data["enabled"] = bool(t.get("m_Enabled", 1))
            n.setdefault("mb", {}).setdefault(cls, []).append(data)
            continue
        t = rd(f, pid)
        if ty in ("Transform", "RectTransform"):
            q = [t["m_LocalRotation"][x] for x in "xyzw"]
            n["p"] = [r5(t["m_LocalPosition"][x]) for x in "xyz"]
            n["s"] = [r5(t["m_LocalScale"][x]) for x in "xyz"]
            if abs(q[0]) < 1e-4 and abs(q[1]) < 1e-4:
                rz = math.degrees(2 * math.atan2(q[2], q[3]))
                if abs(rz) > 1e-4:
                    n["rz"] = r5(rz)
            elif abs(q[0]) < 1e-4 and abs(q[2]) < 1e-4 and abs(q[3]) < 1e-3:
                n["ry"] = 180
            else:
                n["q"] = [r5(x) for x in q]
            kids = [ch["m_PathID"] for ch in t["m_Children"]]
        elif ty == "MeshRenderer":
            n["mesh"] = bool(t["m_Enabled"])
        elif ty == "SpriteRenderer":
            col = t["m_Color"]
            r = ref(o, t["m_Sprite"])
            n["sr"] = {"sprite": f"{r[0]}:{r[1]}" if r else None, "color": [r5(col[x]) for x in "rgba"], "order": t["m_SortingOrder"],
                       "layer": t["m_SortingLayer"], "on": bool(t["m_Enabled"]), "flip": [bool(t["m_FlipX"]), bool(t["m_FlipY"])]}
            if r:
                SPRITES[f"{r[0]}:{r[1]}"] = r
        elif ty == "Rigidbody2D":
            n["rb"] = {"type": t["m_BodyType"], "g": r5(t["m_GravityScale"]), "drag": r5(t.get("m_LinearDamping", t.get("m_LinearDrag", 0))),
                       "adrag": r5(t.get("m_AngularDamping", t.get("m_AngularDrag", 0.05))), "con": t["m_Constraints"],
                       "m": r5(t["m_Mass"]), "sim": bool(t["m_Simulated"])}
        elif ty in ("BoxCollider2D", "CircleCollider2D", "PolygonCollider2D", "EdgeCollider2D"):
            cd = {"t": ty[:-10].lower(), "o": [r5(t["m_Offset"][x]) for x in "xy"], "trig": bool(t["m_IsTrigger"]), "on": bool(t["m_Enabled"])}
            if ty == "BoxCollider2D":
                cd["size"] = [r5(t["m_Size"][x]) for x in "xy"]
            elif ty == "CircleCollider2D":
                cd["r"] = r5(t["m_Radius"])
            elif ty == "PolygonCollider2D":
                cd["paths"] = [[[r5(p["x"]), r5(p["y"])] for p in path] for path in t["m_Points"]["m_Paths"]]
            else:
                cd["pts"] = [[r5(p["x"]), r5(p["y"])] for p in t["m_Points"]]
            m = ref(o, t["m_Material"])
            if m:
                try:
                    mt = rd(*m)
                    cd["f"], cd["b"] = r5(mt["friction"]), r5(mt["bounciness"])
                except Exception:  # noqa: BLE001
                    pass
            n.setdefault("col", []).append(cd)
        elif ty == "AudioSource":
            r = ref(o, t.get("m_Resource") or t["m_audioClip"])
            a = {"clip": obj_name(*r) if r else None, "loop": bool(t["Loop"]), "awake": bool(t["m_PlayOnAwake"]), "vol": r5(t["m_Volume"]),
                 "pitch": r5(t["m_Pitch"]), **rolloff(t)}
            g = ref(o, t["OutputAudioMixerGroup"])
            a["group"] = obj_name(*g) if g else None
            if r:
                CLIPS.add(f"{r[0]}:{r[1]}")
            n["audio"] = a
        elif ty == "ParticleSystem":
            n["ps"] = True
    ch = [node(f, rd(f, k)["m_GameObject"]["m_PathID"], refs) for k in kids]
    if ch:
        n["c"] = ch
    return n


def fsm_refs(d, refs):
    """every asset reference in a dumped FSM"""
    if isinstance(d, dict):
        if "pathID" in d and "file" in d and "type" in d:
            refs.append((d["file"], d["pathID"]))
            if d["type"] == "AudioClip":
                CLIPS.add(f"{d['file']}:{d['pathID']}")
            elif d["type"] == "MonoBehaviour":
                audio_of(d["file"], d["pathID"])
            return
        for v in d.values():
            fsm_refs(v, refs)
    elif isinstance(d, list):
        for v in d:
            fsm_refs(v, refs)


def audio_of(f, pid):
    """clips of a ScriptableObject (RandomAudioClipTable, MusicCue)"""
    try:
        o = F.objs(f)[pid]
        if o.type.name != "MonoBehaviour":
            return
        if struct.unpack_from("<iq", o.get_raw_data(), 0)[1]:
            return  # a component, not an asset
        found = []
        t = compact(o, {k: v for k, v in rd(f, pid).items() if k not in ("m_Script", "m_GameObject", "m_Enabled")}, found)
        clips = [f"{r[0]}:{r[1]}" for r in found if (x := F.objs(r[0]).get(r[1])) is not None and x.type.name == "AudioClip"]
        if clips:
            CLIPS.update(clips)
            TABLES[t["m_Name"]] = t
    except Exception:  # noqa: BLE001
        pass


TABLES = {}


def add_fsms(n):
    refs = []

    def walk(x):
        for k in x.get("fsm", []):
            f, pid = k.rsplit(":", 1)
            FSMS[k] = dump_one(f, int(x["id"].rsplit(":", 1)[1]), int(pid))
            fsm_refs(FSMS[k], refs)
        for c in x.get("c", []):
            walk(c)
    walk(n)
    return refs


DUMPS = {}


def dump_one(f, gid, pid):
    if (f, gid) not in DUMPS:
        tmp = os.path.join(HERE, "..", ".tools", "cache", "fsmtmp")
        os.makedirs(tmp, exist_ok=True)
        DUMPS[(f, gid)] = {d["componentPathID"]: d for d in
                           (json.load(open(p[0], encoding="utf-8")) for p in dump_fsm.dump(f, gid, out=tmp, verbose=False))}
    return DUMPS[(f, gid)][pid]


def run(*a):
    p = subprocess.run([sys.executable, *map(str, a)], cwd=HERE, capture_output=True, text=True, encoding="utf-8",
                       env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8"))
    bad = [x for x in (p.stdout + p.stderr).splitlines() if x.lstrip().startswith(("!", "FAIL"))]
    if p.returncode or bad:
        print("  !", a[0], a[1:3], "\n   ".join(bad or p.stderr.strip().splitlines()[-4:]))


def room_settings(lv):
    """the room's SceneManager: music and atmosphere cues with their snapshots"""
    for o in F.objs(lv).values():
        if o.type.name == "MonoBehaviour" and F.classes.get(hkassets.mono_script_ref(o)[1]) == "SceneManager":
            t = rd(lv, o.path_id)
            for k in ("musicCue", "atmosCue"):
                r = ref(o, t[k])
                if r:
                    audio_of(*r)
            atmos = {}
            r = ref(o, t["atmosCue"])
            on = rd(*r)["isChannelEnabled"] if r else []
            for a in F.objs("resources.assets").values():  # the AudioManager's looping source of each enabled channel
                if a.type.name == "MonoBehaviour" and F.classes.get(hkassets.mono_script_ref(a)[1]) == "AudioManager":
                    for en, sp in zip(on, rd("resources.assets", a.path_id)["atmosSources"]):
                        src = F.objs("resources.assets")[sp["m_PathID"]]
                        st = rd("resources.assets", sp["m_PathID"])
                        c, g = ref(src, st["m_Resource"]), ref(src, st["OutputAudioMixerGroup"])
                        if en and c and g:
                            atmos[obj_name(*g)] = obj_name(*c)
                            CLIPS.add(f"{c[0]}:{c[1]}")
            keep = ("atmosCue", "musicCue", "musicSnapshot", "musicTransitionTime", "atmosSnapshot", "transitionTime", "environmentType", "mapZone")
            out = {k: v.split("|")[1] if isinstance(v, str) else v for k, v in compact(o, {k: t[k] for k in keep}, []).items()}
            return {**out, "atmosChannels": atmos}
    return {}


def main():
    if "--list" in sys.argv or len(sys.argv) < 2:
        print("\n".join(BOSSES))
        return
    bid = sys.argv[1]
    cfg = BOSSES[bid]
    roots, prefabs, queue, seen, gos = [], {}, [], set(), set()
    for f, names in cfg["roots"]:
        for o in list(F.objs(f).values()):
            if o.type.name != "Transform":
                continue
            gid = rd(f, o.path_id)["m_GameObject"]["m_PathID"]
            if rd(f, gid)["m_Name"] in names:
                refs = []
                n = node(f, gid, refs)
                # an object inside a folder ("_Enemies/Mawlek Body"): its world position, and the path it has in the room
                path, up = n["n"], rd(f, o.path_id)["m_Father"]["m_PathID"]
                while up:
                    t = rd(f, up)
                    path = rd(f, t["m_GameObject"]["m_PathID"])["m_Name"] + "/" + path
                    n["p"] = [r5(a + t["m_LocalPosition"][x]) for a, x in zip(n["p"], "xyz")]
                    up = t["m_Father"]["m_PathID"]
                n["path"], n["level"] = path, f
                roots.append(n)
                seen.add((f, gid))
                queue += refs + add_fsms(n)
    queue += [(f, p) for f, p in cfg.get("prefabs", [])]
    while queue:
        f, pid = queue.pop()
        if not f.endswith(".assets") or (f, pid) in seen:
            continue
        seen.add((f, pid))
        if F.objs(f).get(pid) is not None and F.objs(f)[pid].type.name == "GameObject":
            gos.add(f"{f}:{pid}")
        if F.objs(f).get(pid) is None:
            continue
        ty = F.objs(f)[pid].type.name
        if ty == "MonoBehaviour":
            audio_of(f, pid)
        if ty == "AudioClip":
            CLIPS.add(f"{f}:{pid}")
        if ty not in ("GameObject", "MonoBehaviour", "ParticleSystem", "Rigidbody2D", "Transform"):
            continue
        gid = go_of(f, pid)
        if not gid or f"{f}:{gid}" in {p["id"] for p in prefabs.values()}:
            continue
        # the prefab's root
        tr = next(c["component"]["m_PathID"] for c in rd(f, gid)["m_Component"]
                  if F.objs(f)[c["component"]["m_PathID"]].type.name in ("Transform", "RectTransform"))
        while rd(f, tr)["m_Father"]["m_PathID"]:
            tr = rd(f, tr)["m_Father"]["m_PathID"]
        gid = rd(f, tr)["m_GameObject"]["m_PathID"]
        name = rd(f, gid)["m_Name"]
        if name in prefabs or KNOWN.match(name) or name.startswith("_") or name in ("GameManager", "Knight"):
            continue
        refs = []
        n = node(f, gid, refs)
        prefabs[name] = n
        queue += refs + add_fsms(n)

    room = room_settings(cfg["room"])
    d = os.path.join(OUT, "bosses", bid)
    os.makedirs(d, exist_ok=True)
    sprites = {}
    if SPRITES:
        import export_sprites
        sd = os.path.join(d, "sprites")
        os.makedirs(sd, exist_ok=True)
        for k, (f, pid) in SPRITES.items():
            try:
                sprites[k] = export_sprites.unity_sprite(f, pid, k.replace(":", "_").replace(".assets", ""), sd)[1]
            except Exception as e:  # noqa: BLE001
                print("  ! sprite", k, e)
    for k, (f, pid) in LIBS.items():
        ld = os.path.join(OUT, "bosses", "libs", k)
        if not os.path.exists(os.path.join(ld, "colliders.json")) or "--force" in sys.argv:
            os.makedirs(ld, exist_ok=True)
            run("export_tk2d.py", f, pid, ld)
            run("export_tk2d_colliders.py", f, pid, os.path.join(ld, "colliders.json"))
    with open(os.path.join(d, "objects.json"), "w", encoding="utf-8") as fh:
        json.dump({"roots": roots, "prefabs": prefabs, "libs": {k: f"/extracted/bosses/libs/{k}" for k in LIBS}, "tables": TABLES, "room": room,
                   "sprites": sprites, "goRefs": sorted(gos)}, fh, separators=(",", ":"))
    with open(os.path.join(d, "fsm.json"), "w", encoding="utf-8") as fh:
        json.dump(FSMS, fh, separators=(",", ":"))
    clips = sorted(CLIPS | set(cfg.get("audio", [])))
    if clips:
        run("export_audio.py", "export", clips[0].split(":")[0], *clips, "--out", os.path.join(OUT, "audio", bid), "--manifest")
    print(f"{bid}: {len(roots)} roots, {len(prefabs)} prefabs {sorted(prefabs)}, {len(FSMS)} FSMs, {len(LIBS)} libraries, {len(clips)} clips")


if __name__ == "__main__":
    main()
