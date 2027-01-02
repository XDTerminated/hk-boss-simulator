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
import fcntl
import json
import math
import os
import re
import struct
import sys

os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
sys.dont_write_bytecode = True
import dump_fsm  # noqa: E402
import hkassets  # noqa: E402
from export_tk2d import blend_mode  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "extracted")

# id: room (level of the SceneManager), scene objects (level file, GameObject names), clips played by components only
BOSSES = {
    "hornet": {
        "room": "level132",
        "roots": [("level133", ["Hornet Saver", "Hornet Boss 1"]),
                  ("level132", ["Battle Gate A", "Battle Gate (1)", "Camera Locks Boss", "Acid Control v2", "Acid Control v2 (1)"])],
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
    "moss_charger": {
        "room": "level156",
        "roots": [("level156", ["Mega Moss Charger"])],
        "audio": ["resources.assets:enemy_damage", "resources.assets:enemy_death_sword", "sharedassets40.assets:Boss Defeat"],
    },
    "soul_master": {
        "room": "level101",
        "roots": [("level102", ["Mage Lord", "Mage Lord Phase2", "Quake Fake Parent", "mage_window"]),
                  ("level101", ["Battle Gate", "Battle Gate (1)", "Roof Collider Battle", "CameraLockArea B2 Holder"])],
        "audio": ["resources.assets:enemy_damage", "resources.assets:enemy_death_sword", "sharedassets40.assets:Boss Defeat"],
    },
    "dung_defender": {
        "room": "level354",
        "roots": [("level355", ["Dung Defender"]),
                  ("level354", ["Battle Scene", "Battle Gate", "Battle Gate (1)", "Dung Corpse BG"])],
        "audio": ["resources.assets:enemy_damage", "resources.assets:enemy_death_sword", "sharedassets40.assets:Boss Defeat"],
    },
}
# the other fights: id -> room, {level: scene objects}
GATES = ["Battle Gate", "Battle Gate (1)"]
for _id, (_room, _roots) in {
    "vengefly_king": ("level148", {"level148": ["Giant Buzzer", "Marker R1", "Marker R2", "Buzzer Range"]}),
    "soul_warrior": ("level109", {"level109": ["Mage Knight", "Battle Scene v2", "CameraLockArea B", *GATES]}),
    "crystal_guardian": ("level260", {"level261": ["Battle Scene", "Mega Zombie Beam Miner (1)"],
                                      "level260": [*GATES, *[f"Laser Turret Mega ({i})" for i in (1, 2, 3, 4)]]}),
    "enraged_guardian": ("level271", {"level271": ["Battle Scene", *GATES, "Laser Turret Mega", *[f"Laser Turret Mega ({i})" for i in (1, 2, 3)]]}),
    "broken_vessel": ("level343", {"level343": ["Infected Knight", "Battle Start", "Battle Gate", "Camera Locks Boss", "IK Remains"]}),
    "lost_kin": ("level397", {"level397": ["Lost Kin", "Battle Start", "Camera Locks Boss"]}),
    "collector": ("level124", {"level126": ["Battle Scene"], "level124": GATES}),
    "watcher_knights": ("level113", {"level115": ["Battle Control"]}),
    "uumuu": ("level228", {"level229": ["Mega Jellyfish", "Battle Scene", "Battle Gate Archives", "Battle Gate Archives (1)", "Battle Gate Archives (2)"],
                           "level228": ["Acid Control v2 (3)"]}),
    "nosk": ("level290", {"level290": ["Battle Scene", "Mimic Spider", "Battle Gate Deepnest", *[f"Battle Gate Deepnest ({i})" for i in range(1, 6)]]}),
    "winged_nosk": ("level487", {"level487": ["Battle Scene"]}),
    "traitor_lord": ("level208", {"level209": ["Battle Scene"], "level208": GATES}),
    "hornet_sentinel": ("level324", {"level325": ["Hornet Boss 2", "Corpse Hornet Outskirts", "Hornet Outskirts Battle Encounter"],
                                     "level324": ["Battle Scene", "Battle Gate Outskirts", "Battle Gate Outskirts (1)", "Barb Region"]}),
    "flukemarm": ("level360", {"level361": ["Fluke Mother", "Hatcher Cage (2)"], "level360": ["Surface Water Region"]}),
    "god_tamer": ("level441", {"level441": ["Entry Object", "Colosseum Gate R"]}),
    "oblobbles": ("level456", {"level456": ["Mega Fat Bee", "Mega Fat Bee (1)", "Boss Title"]}),
    "hive_knight": ("level389", {"level389": ["Battle Scene"]}),
    "hollow_knight": ("level409", {"level409": ["Boss Control", "Death Break Chains", "Gate", "Rubble Fall", "Scene Blanker", "Scene Darken Object", "wispy smoke Phase4"]}),
    "radiance": ("level407", {"level407": ["Boss Control", "Cloud Hazard", "Radiant Nail Comb (1)", "dawn_set"]}),
    "failed_champion": ("level395", {"level395": ["False Knight Dream", "Battle Scene", "FK Barrel Summon Dream", "FK Floor", "Crack Dust", "Rage Dust", "Rubble Fall", "Ceiling Dust",
                                                "CameraLockArea B", "CameraLockArea B2"]}),
    "soul_tyrant": ("level396", {"level396": ["Dream Mage Lord", "Dream Mage Lord Phase2", "mage_window", "CameraLockArea", "CameraLockArea B2 Holder", "Stat5 Phase 2"]}),
    "white_defender": ("level398", {"level398": ["White Defender", "Battle Scene", "Battle Gate (1)", "Dung Pillar"]}),
    "grey_prince": ("level399", {"level399": ["Grey Prince", "Audience", "CamLock Intro", "CamLock Battle", "CamLock Roar", "Grey Prince Title", "Hero Roof", "Zoteling", *[f"Zoteling ({i})" for i in (1, 2, 3)],
                                              "Zote Balloon", *[f"Zote Balloon ({i})" for i in (1, 2, 3)]]}),
    "grimm": ("level391", {"level392": ["Grimm Boss", "Grimm Bats", "Grimm Spike Holder", "Crowd"], "level391": ["Grimm Holder", "Spotlight Appear"]}),
    "nightmare_king": ("level393", {"level393": ["Grimm Control", "Grimm Spike Holder", "Grimm_flare_pillar (1)", "Flame Trail"]}),
    "xero": ("level237", {"level238": ["Warrior", "Ghost Warrior NPC"]}),
    "gorb": ("level231", {"level232": ["Warrior", "Ghost Warrior NPC"]}),
    "elder_hu": ("level194", {"level194": ["Warrior", "Ghost Warrior NPC", "Ring Holder"]}),
    "marmu": ("level220", {"level221": ["Warrior", "Ghost Warrior NPC"]}),
    "no_eyes": ("level161", {"level161": ["Warrior", "Ghost Warrior NPC", "Cam Lock Control", "No Eyes Head"]}),
    "markoth": ("level314", {"level314": ["Warrior", "Ghost Warrior NPC"]}),
    "galien": ("level298", {"level298": ["Warrior", "Ghost Warrior NPC"]}),
    "sheo": ("level457", {"level457": ["Battle Scene"]}),
    "nailmasters": ("level454", {"level454": ["Brothers"]}),
    "sly": ("level460", {"level460": ["Battle Scene"]}),
    "pure_vessel": ("level447", {"level447": ["Battle Scene"]}),
    "absolute_radiance": ("level459", {"level459": ["Boss Control", "Cloud Hazard"]}),
    "sisters": ("level486", {"level486": ["Mantis Battle", "Shot Mantis Lord"]}),
}.items():
    BOSSES[_id] = {"room": _room, "roots": list(_roots.items()), "audio": BOSSES["hornet"]["audio"]}
# Godhome's versions of the fights that also have a room of their own: id -> [(level, scene)], the second one for the
# bosses whose Ascended and Radiant load another room (BossScene.tier2Scene and tier3Scene). Exported as gg_<id> and
# gg_<id>_v: every scene root that carries an FSM or an enemy.
GODHOME = {
    "vengefly_king": [(467, "GG_Vengefly"), (479, "GG_Vengefly_V")],
    "gruz_mother": [(445, "GG_Gruz_Mother"), (484, "GG_Gruz_Mother_V")],
    "false_knight": [(432, "GG_False_Knight")],
    "brooding_mawlek": [(426, "GG_Brooding_Mawlek"), (485, "GG_Brooding_Mawlek_V")],
    "hornet_protector": [(448, "GG_Hornet_1")],
    "moss_charger": [(453, "GG_Mega_Moss_Charger")],
    "mantis_lords": [(452, "GG_Mantis_Lords")],
    "soul_master": [(461, "GG_Soul_Master")],
    "dung_defender": [(430, "GG_Dung_Defender")],
    "soul_warrior": [(478, "GG_Mage_Knight"), (494, "GG_Mage_Knight_V")],
    "crystal_guardian": [(428, "GG_Crystal_Guardian")],
    "enraged_guardian": [(429, "GG_Crystal_Guardian_2")],
    "broken_vessel": [(425, "GG_Broken_Vessel")],
    "lost_kin": [(450, "GG_Lost_Kin")],
    "collector": [(427, "GG_Collector"), (495, "GG_Collector_V")],
    "watcher_knights": [(468, "GG_Watcher_Knights")],
    "uumuu": [(466, "GG_Uumuu"), (488, "GG_Uumuu_V")],
    "nosk": [(455, "GG_Nosk"), (496, "GG_Nosk_V")],
    "traitor_lord": [(464, "GG_Traitor_Lord")],
    "hornet_sentinel": [(449, "GG_Hornet_2")],
    "flukemarm": [(433, "GG_Flukemarm")],
    "hive_knight": [(446, "GG_Hive_Knight")],
    "failed_champion": [(431, "GG_Failed_Champion")],
    "soul_tyrant": [(462, "GG_Soul_Tyrant")],
    "white_defender": [(469, "GG_White_Defender")],
    "grey_prince": [(442, "GG_Grey_Prince_Zote")],
    "grimm": [(443, "GG_Grimm")],
    "nightmare_king": [(444, "GG_Grimm_Nightmare")],
    "xero": [(440, "GG_Ghost_Xero"), (493, "GG_Ghost_Xero_V")],
    "gorb": [(435, "GG_Ghost_Gorb"), (489, "GG_Ghost_Gorb_V")],
    "elder_hu": [(436, "GG_Ghost_Hu")],
    "marmu": [(438, "GG_Ghost_Marmu"), (491, "GG_Ghost_Marmu_V")],
    "no_eyes": [(439, "GG_Ghost_No_Eyes"), (492, "GG_Ghost_No_Eyes_V")],
    "markoth": [(437, "GG_Ghost_Markoth"), (490, "GG_Ghost_Markoth_V")],
    "galien": [(434, "GG_Ghost_Galien")],
}
for _id, _rooms in GODHOME.items():
    for (_lv, _), _v in zip(_rooms, ("", "_v")):
        BOSSES[f"gg_{_id}{_v}"] = {"room": f"level{_lv}", "roots": [(f"level{_lv}", None)], "audio": BOSSES["hornet"]["audio"]}
BOSSES["gg_dung_defender"]["roots"].append(("level430", ["Dung Corpse BG"]))  # (his fall into the background, inside the arena's frame)
# scene roots with FSMs that aren't part of the fight: managers, the arena's frame and its crowd, unlocks, drifting
# dust, leftovers of the rooms these were copied from; spikes and thorns come with the scene
NOT_THE_FIGHT = re.compile(r"^(_Managers|_SceneManager|GG_Arena_Prefab|Boss Scene Controller|.*Unlock.*|Key Giver|Buzzer Dust.*|mage_particles"
                           r"|Hive flying.*|Scuttler Spawner|Music Player Fix.*|Dreamer Scene.*|grave_round.*|Thorn Collider.*|Cave Spikes.*|World Edge.*|Godseeker Crowd|GameObject|Audio Player.*)$")
# prefabs with their own port (render/effects.ts, render/fx.ts, heroDeath…) or that only make sound
KNOWN = re.compile(r"^(Audio Player|Geo |Particle Rock|Spatter|Slam Effect|Hero|Knight|Strike Nail|Slash Impact|Nail(?! Clash)|Fireball|Sharp Shadow"
                   r"|Journal Update Msg|Arrow Prompt|dream_essence|Corpse Splat|Block Hit|Hit (Crack|Flash|Puff)|Death (Wave(?! Infected$)|Puff|Explode)|Dust (Hit|Land)|Blood)")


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


# TagManager: GameObjects store a number, the FSMs ask by name
TAGS = {1: "Respawn", 2: "Finish", 3: "EditorOnly", 5: "MainCamera", 6: "Player", 7: "GameController"}
for _o in hkassets.load("globalgamemanagers").objects:
    if _o.type.name == "TagManager":
        TAGS.update((20000 + i, t) for i, t in enumerate(_o.read_typetree(check_read=False)["tags"]))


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


BLENDS = {}


def blend(obj, material):
    """blend_mode of a renderer's material, looked up once per material (each lookup opens its asset file)"""
    k = ref(obj, material)
    if k not in BLENDS:
        BLENDS[k] = blend_mode(obj.assets_file, material)
    return BLENDS[k]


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
        n["tag"] = TAGS[go["m_Tag"]]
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
            b = blend(o, t["m_Materials"][0]) if t["m_Materials"] else None
            if b:
                n["sr"]["blend"] = b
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


def dump_one(f, gid, pid=None):
    if (f, gid) not in DUMPS:
        tmp = os.path.join(HERE, "..", ".tools", "cache", "fsmtmp", str(os.getpid()))  # (exports run side by side)
        os.makedirs(tmp, exist_ok=True)
        DUMPS[(f, gid)] = {d["componentPathID"]: d for d in
                           (json.load(open(p[0], encoding="utf-8")) for p in dump_fsm.dump(f, gid, out=tmp, verbose=False))}
    return DUMPS[(f, gid)].get(pid)


def run(*a):
    p = hkassets.run_exporter(a, HERE)
    bad = [x for x in (p.stdout + p.stderr).splitlines() if x.lstrip().startswith(("!", "FAIL"))]
    if p.returncode or bad:
        print("  !", a[0], a[1:3], f"exit {p.returncode}:", " / ".join(bad or p.stderr.strip().splitlines()[-4:]))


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


def fsm_ids(n):
    return [*n.get("fsm", []), *(k for c in n.get("c", []) for k in fsm_ids(c))]


def fight_roots(f):
    """the scene's root GameObjects that carry an FSM or an enemy, and the ones their FSMs point at or name (GODHOME)"""
    def busy(tr):
        for c in rd(f, rd(f, tr)["m_GameObject"]["m_PathID"])["m_Component"]:
            o = F.objs(f).get(c["component"]["m_PathID"])
            if o is not None and o.type.name == "MonoBehaviour" and F.classes.get(hkassets.mono_script_ref(o)[1]) in ("PlayMakerFSM", "HealthManager"):
                return True
        return any(busy(k["m_PathID"]) for k in rd(f, tr)["m_Children"])
    trs = [o.path_id for o in list(F.objs(f).values()) if o.type.name == "Transform" and not rd(f, o.path_id)["m_Father"]["m_PathID"]]
    named = {}
    for gid in (rd(f, tr)["m_GameObject"]["m_PathID"] for tr in trs):
        named[rd(f, gid)["m_Name"]] = named[TAGS.get(rd(f, gid).get("m_Tag"))] = gid
    named.pop(None, None)
    out, new = [], [rd(f, tr)["m_GameObject"]["m_PathID"] for tr in trs if busy(tr)]

    def names(d):  # FindGameObject & co., by name or tag
        if isinstance(d, str):
            if d in named:
                new.append(named[d])
        elif isinstance(d, (dict, list)):
            for v in d.values() if isinstance(d, dict) else d:
                names(v)
    while new:
        gid = new.pop()
        if gid in out or NOT_THE_FIGHT.match(rd(f, gid)["m_Name"]):
            continue
        out.append(gid)
        refs = []
        n = node(f, gid, refs)
        refs += add_fsms(n)
        for k in fsm_ids(n):
            names([s["actions"] for s in FSMS[k]["states"]])
        for rf, pid in refs:
            g = go_of(f, pid) if rf == f else None
            if not g:
                continue
            tr = transform_of(f, g)
            while rd(f, tr)["m_Father"]["m_PathID"]:
                tr = rd(f, tr)["m_Father"]["m_PathID"]
            new.append(rd(f, tr)["m_GameObject"]["m_PathID"])
    return out


def boss_scene(lv):
    """BossSceneController: the enemies whose deaths end the scene, the wait after that, and where the Knight comes in"""
    for o in F.objs(lv).values():
        if o.type.name == "MonoBehaviour" and F.classes.get(hkassets.mono_script_ref(o)[1]) == "BossSceneController":
            t = rd(lv, o.path_id)
            return {"bosses": [f"{lv}:{go_of(lv, b['m_PathID'])}" for b in t["bosses"] if b["m_PathID"]], "wait": r5(t["bossesDeadWaitTime"])}
    return None


KNIGHT = ("resources.assets", 3916)
SWIMMING = ("RC 1", "RC 2", "Swim", "Acid Armour")


def transform_of(f, gid):
    return next(c["component"]["m_PathID"] for c in rd(f, gid)["m_Component"]
                if F.objs(f)[c["component"]["m_PathID"]].type.name in ("Transform", "RectTransform"))


def swimmer(refs):
    """what the Knight needs to swim: his "Surface Water" FSM and the objects it uses, under the parents they have on him"""
    f, kid = KNIGHT

    def pick(gid):
        if rd(f, gid)["m_Name"] in SWIMMING:
            return node(f, gid, refs)
        t = rd(f, transform_of(f, gid))
        kids = [k for k in (pick(rd(f, c["m_PathID"])["m_GameObject"]["m_PathID"]) for c in t["m_Children"]) if k]
        return {"n": rd(f, gid)["m_Name"], "id": f"{f}:{gid}", "layer": rd(f, gid)["m_Layer"], "p": [r5(t["m_LocalPosition"][x]) for x in "xyz"],
                "s": [r5(t["m_LocalScale"][x]) for x in "xyz"], "c": kids} if kids else None
    n = pick(kid)
    dump_one(f, kid)
    n["fsm"] = [f"{f}:{pid}" for pid, d in DUMPS[(f, kid)].items() if d["name"] == "Surface Water"]
    return n


def main():
    if "--list" in sys.argv or len(sys.argv) < 2:
        print("\n".join(BOSSES))
        return
    bid = sys.argv[1]
    cfg = BOSSES[bid]
    roots, prefabs, queue, seen, gos = [], {}, [], set(), set()
    for f, names in cfg["roots"]:
        picks = fight_roots(f) if names is None else None
        for o in list(F.objs(f).values()):
            if o.type.name != "Transform":
                continue
            gid = rd(f, o.path_id)["m_GameObject"]["m_PathID"]
            if gid in picks if picks is not None else rd(f, gid)["m_Name"] in names:
                up, nested = rd(f, o.path_id)["m_Father"]["m_PathID"], False
                while up and not nested and names:
                    nested = rd(f, rd(f, up)["m_GameObject"]["m_PathID"])["m_Name"] in names
                    up = rd(f, up)["m_Father"]["m_PathID"]
                if nested:
                    continue  # part of another root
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
    knight = None
    if any(d["name"] == "Surface Water Region" for d in FSMS.values()):
        refs = []
        knight = swimmer(refs)
        gos.add(f"{KNIGHT[0]}:{KNIGHT[1]}")
        queue += refs + add_fsms(knight)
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
        os.makedirs(ld, exist_ok=True)
        # bosses share libraries and are exported side by side: one process at a time per library
        with open(os.path.join(ld, ".lock"), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if "--force" in sys.argv or not all(os.path.exists(os.path.join(ld, n)) for n in ("anim.json", "colliders.json")):
                run("export_tk2d.py", f, pid, ld)
                run("export_tk2d_colliders.py", f, pid, os.path.join(ld, "colliders.json"))
    with open(os.path.join(d, "objects.json"), "w", encoding="utf-8") as fh:
        json.dump({"roots": roots, "prefabs": prefabs, "libs": {k: f"/extracted/bosses/libs/{k}" for k in LIBS}, "tables": TABLES, "room": room,
                   "sprites": sprites, "goRefs": sorted(gos), "knight": knight, "bossScene": boss_scene(cfg["room"])}, fh, separators=(",", ":"))
    with open(os.path.join(d, "fsm.json"), "w", encoding="utf-8") as fh:
        json.dump(FSMS, fh, separators=(",", ":"))
    clips = sorted(CLIPS | set(cfg.get("audio", [])))
    if clips:
        run("export_audio.py", "export", clips[0].split(":")[0], *clips, "--out", os.path.join(OUT, "audio", bid), "--manifest")
    print(f"{bid}: {len(roots)} roots {[r['n'] for r in roots]}, {len(prefabs)} prefabs {sorted(prefabs)}, {len(FSMS)} FSMs, {len(LIBS)} libraries, {len(clips)} clips")


if __name__ == "__main__":
    main()
