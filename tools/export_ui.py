"""Export Hollow Knight UI assets (fonts, HUD, menu ornaments, icons, item text) for the web recreation.

usage (run from tools/):
    python export_ui.py [--out ../public/extracted/ui] [--only fonts,hud,menu,icons,text] [--cjk]

Output layout (<out>/):
  fonts/          TTF/OTF data of every Unity Font asset (CJK fonts only with --cjk), fonts.json, fonts.css
  hud/            hud_anim/ (tk2d "HUD Anim" library: masks, soul orb frame, vessels, geo...: sheet*.png + anim.json)
                  soul_fill/ (tk2d "HUD_Soulorb_fills" liquid library), static PNGs of key frames,
                  hud.json (layout in HUD-camera space), hud_preview.png (layout rendered at 1920x1080)
  menu/           menu ornaments (fleurs, pointer, title logo, dividers, vignettes) as PNGs; frame sequences
                  in sub-folders; dialogue/ + area_title/ tk2d libraries; anims.json (Unity Animator clips)
  icons/          charms/ (charm_NN_name.png + variants), spells/, abilities/, nails/, arts/, misc/, journal/
  charms.json, spells.json, abilities.json, nails.json, arts.json   (English text from the encrypted
                  language sheets, notch costs from reference/decompiled/PlayerData.cs)

Language sheets (TextAsset "EN_UI", "EN_Journal" ...) are base64 of AES-256-ECB/PKCS7 ciphertext, key
"UKu52ePUBwetZ9wNX88o54dnfKRu0T1l" (TeamCherry.SharedUtils.Encryption). Decrypted they are XML
<entry name="KEY">text</entry>; text is XML-escaped twice (&lt;br&gt; = line break).

Coordinates in hud.json are HUD-camera units (orthographic size 8.7107, origin = screen centre, +y up);
pixels at 1080p = units * 1080 / (2 * 8.7107) = 62.0 px/unit.
"""
import base64
import html
import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET

from PIL import Image

import hkassets
import export_tk2d

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, ".."))
LANG_KEY = b"UKu52ePUBwetZ9wNX88o54dnfKRu0T1l"

RES = "resources.assets"
SA0 = "sharedassets0.assets"   # menu / font shared assets
SA1 = "sharedassets1.assets"   # title screen (level1)

# resources.assets pathIDs (Unity 6000.0.61f1 build). Looked up by name where possible; these are the
# tk2d libraries/collections and prefab roots found while exploring (see report / scene_tree.py).
HUD_CAMERA_GO = 4156
HUD_ANIM_LIB = 20665          # "HUD Anim"
HUD_COLLECTION = 21155        # "HUD Cln"
SOUL_FILL_LIB = 20843         # liquid (Fill / Idle / Shrink / Drain)
DIALOGUE_LIB = 20724          # DialogueManager: arrow, stop, pointer, fleur top/bottom
AREA_TITLE_LIB = 23444        # Area Title fleurs

# ----------------------------------------------------------------------------------------------
# helpers

_envs = {}


def env(fname):
    if fname not in _envs:
        e = hkassets.load(fname)
        # UnityPy may pull referenced files into the same Environment later; keep only this file's objects
        _envs[fname] = (e, {o.path_id: o for o in e.objects
                            if os.path.basename(o.assets_file.name) == fname})
    return _envs[fname]


def objs(fname):
    return env(fname)[1]


_tt = {}


def tt(fname, pid):
    key = (fname, pid)
    if key not in _tt:
        _tt[key] = objs(fname)[pid].read_typetree(check_read=False)
    return _tt[key]


_sprite_index = None


def sprite_index():
    """name -> [(file, pathID)] for Sprite objects in the UI-relevant files."""
    global _sprite_index
    if _sprite_index is None:
        _sprite_index = {}
        for f in (RES, SA0, SA1):
            for o in objs(f).values():
                if o.type.name == "Sprite":
                    _sprite_index.setdefault(o.peek_name(), []).append((f, o.path_id))
    return _sprite_index


def sprite_image(name, fname=None):
    cands = sprite_index().get(name)
    if not cands:
        raise KeyError(name)
    if fname:
        cands = [c for c in cands if c[0] == fname] or cands
    f, pid = cands[0]
    s = objs(f)[pid].read()
    return s.image.convert("RGBA"), s


def save_sprite(name, path, fname=None):
    img, s = sprite_image(name, fname)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, optimize=True)
    meta = {"file": os.path.basename(path), "w": img.width, "h": img.height,
            "ppu": s.m_PixelsToUnits, "pivot": [round(s.m_Pivot.x, 4), round(s.m_Pivot.y, 4)], "sprite": name}
    # tightly packed sprites: the PNG is only the texture rect; place it inside the full sprite rect
    # (pixels, +y up from the rect's bottom-left) so world size/offset stay exact
    rd = s.m_RD
    tw, th = rd.textureRect.width, rd.textureRect.height
    if abs(tw - s.m_Rect.width) > 0.01 or abs(th - s.m_Rect.height) > 0.01:
        meta["rect"] = [round(s.m_Rect.width, 4), round(s.m_Rect.height, 4)]
        meta["texRect"] = [round(rd.textureRectOffset.x, 4), round(rd.textureRectOffset.y, 4), round(tw, 4), round(th, 4)]
    return meta


def slug(s):
    s = s.replace("’", "").replace("'", "")
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_")


class Tk2d:
    """Renders single tk2d sprites (same maths as export_tk2d.py)."""

    def __init__(self, fname):
        self.fname = fname
        self.atlases = {}

    def collection(self, pid):
        return tt(self.fname, pid)

    def atlas(self, col_id, mat):
        key = (col_id, mat)
        if key not in self.atlases:
            col = self.collection(col_id)
            img = objs(self.fname)[col["textures"][mat]["m_PathID"]].read().image.convert("RGBA")
            if col.get("premultipliedAlpha"):
                px = img.load()
                for y in range(img.height):
                    for x in range(img.width):
                        r, g, b, a = px[x, y]
                        if 0 < a < 255:
                            px[x, y] = (min(255, r * 255 // a), min(255, g * 255 // a), min(255, b * 255 // a), a)
            self.atlases[key] = img
        return self.atlases[key]

    def render(self, col_id, sprite_id):
        sdef = self.collection(col_id)["spriteDefinitions"][sprite_id]
        img, ox, oy, texel = export_tk2d.render_sprite(sdef, self.atlas(col_id, sdef["materialId"]))
        return img, {"name": sdef["name"], "ox": round(ox, 5), "oy": round(oy, 5), "ppu": round(1 / texel),
                     "w": img.width, "h": img.height}


def run_tk2d_export(lib_id, out_dir):
    """Run export_tk2d.py's exporter in-process for one library."""
    argv = sys.argv
    sys.argv = ["export_tk2d.py", RES, str(lib_id), out_dir]
    try:
        export_tk2d.main()
    finally:
        sys.argv = argv


# ----------------------------------------------------------------------------------------------
# fonts

def export_fonts(out, cjk=False):
    from fontTools.ttLib import TTFont
    d = os.path.join(out, "fonts")
    os.makedirs(d, exist_ok=True)
    listing, css = [], []
    for f in (RES, SA0):
        for o in objs(f).values():
            if o.type.name != "Font":
                continue
            font = o.read()
            data = bytes(font.m_FontData or b"")
            entry = {"asset": font.m_Name, "assetsFile": f, "pathID": o.path_id, "bytes": len(data)}
            if not data:
                listing.append(entry)
                continue
            ext = ".otf" if data[:4] == b"OTTO" else ".ttf"
            try:
                tf = TTFont(__import__("io").BytesIO(data), lazy=True)
                nm = tf["name"]
                entry["family"] = nm.getDebugName(1)
                entry["subfamily"] = nm.getDebugName(2)
                entry["fullName"] = nm.getDebugName(4)
                entry["glyphs"] = tf["maxp"].numGlyphs
                entry["weight"] = tf["OS/2"].usWeightClass
            except Exception as e:  # noqa: BLE001
                entry["error"] = str(e)
            big = len(data) > 5_000_000
            if big and not cjk:
                entry["file"] = None
                entry["note"] = "CJK font skipped (use --cjk)"
            else:
                fn = font.m_Name + ext
                with open(os.path.join(d, fn), "wb") as fh:
                    fh.write(data)
                entry["file"] = "fonts/" + fn
                weight = 700 if "bold" in (entry.get("subfamily") or "").lower() or "Bold" in font.m_Name else 400
                fam = {"TrajanPro-Regular": "Trajan Pro", "TrajanPro-Bold": "Trajan Pro",
                       "Perpetua": "Perpetua"}.get(font.m_Name, entry.get("family") or font.m_Name)
                if "_ru" in font.m_Name:
                    fam = font.m_Name.replace("_", " ")
                entry["cssFamily"] = fam
                entry["cssWeight"] = weight
                fmt = "opentype" if ext == ".otf" else "truetype"
                css.append(f"@font-face {{\n  font-family: '{fam}';\n  src: url('./{fn}') format('{fmt}');\n"
                           f"  font-weight: {weight};\n  font-style: normal;\n  font-display: block;\n}}\n")
            listing.append(entry)
            print(f"font {font.m_Name}: {len(data)} bytes {entry.get('family')}/{entry.get('subfamily')} -> {entry.get('file')}")
    with open(os.path.join(d, "fonts.json"), "w") as fh:
        json.dump({"fonts": listing, "usage": {
            "titles/menus (TMP trajan_bold_tmpro, TrajanPro-Bold SDF)": "Trajan Pro 700",
            "body/descriptions/dialogue (TMP perpetua_tmpro, Perpetua-SDF)": "Perpetua 400"}}, fh, indent=1)
    with open(os.path.join(d, "fonts.css"), "w") as fh:
        fh.write("/* Generated by tools/export_ui.py from Hollow Knight Font assets (personal use). */\n")
        fh.write("".join(css))


# ----------------------------------------------------------------------------------------------
# HUD

def _transform_of(fname, go_id):
    go = tt(fname, go_id)
    for c in go["m_Component"]:
        o = objs(fname)[c["component"]["m_PathID"]]
        if o.type.name in ("Transform", "RectTransform"):
            return c["component"]["m_PathID"]
    return None


def _quat_z(q):
    return math.degrees(2 * math.atan2(q["z"], q["w"]))


def walk_world(fname, root_tid, fn, parent=None):
    """Depth-first walk computing 2D world transforms (pos, scale, rotZ) relative to the root's parent."""
    tr = tt(fname, root_tid)
    p, s, r = tr["m_LocalPosition"], tr["m_LocalScale"], tr["m_LocalRotation"]
    rot = _quat_z(r)
    if parent is None:
        wpos = (p["x"], p["y"], p["z"])
        wsc = (s["x"], s["y"])
        wrot = rot
    else:
        (px, py, pz), (psx, psy), prot = parent
        lx, ly = p["x"] * psx, p["y"] * psy
        c, sn = math.cos(math.radians(prot)), math.sin(math.radians(prot))
        wpos = (px + lx * c - ly * sn, py + lx * sn + ly * c, pz + p["z"])
        wsc = (psx * s["x"], psy * s["y"])
        wrot = prot + rot
    world = (wpos, wsc, wrot)
    fn(tr, world)
    for ch in tr["m_Children"]:
        walk_world(fname, ch["m_PathID"], fn, world)


def component_summary(fname, go):
    classes = script_classes()
    out = {}
    for c in go["m_Component"]:
        o = objs(fname)[c["component"]["m_PathID"]]
        t = o.type.name
        if t == "SpriteRenderer":
            d = tt(fname, o.path_id)
            ref = d["m_Sprite"]
            if ref["m_PathID"]:
                out["sprite"] = objs(fname)[ref["m_PathID"]].peek_name() if ref["m_FileID"] == 0 else None
            col = d["m_Color"]
            out["color"] = [round(col[k], 3) for k in "rgba"]
            out["rendererEnabled"] = bool(d["m_Enabled"])
        elif t == "MonoBehaviour":
            n = classes.get(hkassets.mono_script_ref(o)[1])
            if n in ("tk2dSprite", "tk2dSpriteAnimator"):
                d = tt(fname, o.path_id)
                if n == "tk2dSprite":
                    out["tk2d"] = {"collection": d["collection"]["m_PathID"], "spriteId": d["_spriteId"],
                                   "scale": [d["_scale"]["x"], d["_scale"]["y"]],
                                   "color": [round(d["_color"][k], 3) for k in "rgba"]}
                else:
                    out["animator"] = {"library": d["library"]["m_PathID"], "defaultClipId": d["defaultClipId"],
                                       "playAutomatically": bool(d["playAutomatically"])}
    return out


_classes = None


def script_classes():
    global _classes
    if _classes is None:
        _classes = hkassets.script_classes()
    return _classes


def export_hud(out):
    d = os.path.join(out, "hud")
    os.makedirs(d, exist_ok=True)
    run_tk2d_export(HUD_ANIM_LIB, os.path.join(d, "hud_anim"))
    run_tk2d_export(SOUL_FILL_LIB, os.path.join(d, "soul_fill"))
    with open(os.path.join(d, "hud_anim", "anim.json")) as fh:
        hud_anim = json.load(fh)
    with open(os.path.join(d, "soul_fill", "anim.json")) as fh:
        fill_anim = json.load(fh)

    # static key frames
    tk = Tk2d(RES)
    lib = tt(RES, HUD_ANIM_LIB)
    clip_by_name = {c["name"]: c for c in lib["clips"]}

    def clip_frame(clip, i=0, lib_=lib):
        fr = {c["name"]: c for c in lib_["clips"]}[clip]["frames"][i]
        return fr["spriteCollection"]["m_PathID"], fr["spriteId"]

    statics = {
        "health_full": clip_frame("Health Idle"),
        "health_empty": clip_frame("Health Empty"),
        "health_blue": clip_frame("Blue Idle"),
        "health_hive": clip_frame("Hive Health Idle"),
        "health_bound": clip_frame("Health Bound"),
        "hud_frame": clip_frame("HUD Frame Idle"),
        "hud_frame_steel_soul": clip_frame("HUD Frame Idle St"),
        "hud_frame_godhome": clip_frame("HUD Frame Idle GG"),
        "hud_frame_cracked": clip_frame("HUD Frame Cracked"),
        "geo_icon": clip_frame("Coin Idle"),
        "vessel_empty": clip_frame("V_Empty"),
        "vessel_full": clip_frame("V_Full", -1),
        "soul_limiter": clip_frame("Soul Limiter Idle"),
    }
    fill_lib = tt(RES, SOUL_FILL_LIB)
    statics["soul_liquid"] = clip_frame("Idle", 0, fill_lib)
    static_meta = {}
    for name, (col, sid) in statics.items():
        img, meta = tk.render(col, sid)
        img.save(os.path.join(d, name + ".png"), optimize=True)
        static_meta[name] = {"file": name + ".png", **meta}
    # Eyes overlay (tk2d id 152) and sprite-renderer pieces
    img, meta = tk.render(HUD_COLLECTION, 152)
    img.save(os.path.join(d, "soul_orb_eyes.png"), optimize=True)
    static_meta["soul_orb_eyes"] = {"file": "soul_orb_eyes.png", **meta}
    for sp in ("soul_orb_glow0000", "soul_orb_glow0015", "vignette_low_health", "light_effect_v02",
               "white_light", "overcharm_backboard", "Dream_Nail_Dialogue_Backboard", "pop_up_backboard"):
        static_meta[sp] = save_sprite(sp, os.path.join(d, sp + ".png"))
    # the liquid's material (AlphaMask shader) uses this texture's alpha, mapped onto the "mask" quad
    for o in objs(RES).values():
        if o.type.name == "Texture2D" and o.peek_name() == "soul_orb_full_v020000":
            o.read().image.convert("RGBA").save(os.path.join(d, "soul_orb_mask.png"), optimize=True)
            break

    # ---- layout: walk the HudCamera hierarchy
    cam_go = tt(RES, HUD_CAMERA_GO)
    cam = None
    for c in cam_go["m_Component"]:
        o = objs(RES)[c["component"]["m_PathID"]]
        if o.type.name == "Camera":
            cam = tt(RES, o.path_id)
    ortho = cam["orthographic size"]
    nodes = {}

    def visit(tr, world):
        go = tt(RES, tr["m_GameObject"]["m_PathID"])
        # path relative to HudCamera
        nodes[tr["m_GameObject"]["m_PathID"]] = (go, tr, world)

    walk_world(RES, _transform_of(RES, HUD_CAMERA_GO), visit)
    # camera-relative: subtract camera's own position (it is the walk root)
    cam_pos = nodes[HUD_CAMERA_GO][2][0]

    def path_of(gid):
        parts = []
        while True:
            go, tr, _ = nodes[gid]
            parts.append(go["m_Name"])
            f = tr["m_Father"]["m_PathID"]
            if gid == HUD_CAMERA_GO or not f:
                break
            gid = tt(RES, f)["m_GameObject"]["m_PathID"]
        return "/".join(reversed(parts))

    def entry(gid, extra=None):
        go, tr, (wpos, wsc, wrot) = nodes[gid]
        lp, ls = tr["m_LocalPosition"], tr["m_LocalScale"]
        e = {"path": path_of(gid), "active": bool(go["m_IsActive"]),
             "pos": [round(wpos[0] - cam_pos[0], 4), round(wpos[1] - cam_pos[1], 4)],
             "z": round(wpos[2] - cam_pos[2], 3),
             "scale": [round(wsc[0], 4), round(wsc[1], 4)],
             "local": {"pos": [round(lp["x"], 4), round(lp["y"], 4), round(lp["z"], 4)],
                       "scale": [round(ls["x"], 4), round(ls["y"], 4)]}}
        if abs(wrot) > 1e-3:
            e["rotZ"] = round(wrot, 3)
        e.update(component_summary(RES, go))
        if extra:
            e.update(extra)
        return e

    by_path = {}
    for gid in nodes:
        by_path.setdefault(path_of(gid), gid)

    def gid_of(suffix):
        for p, g in by_path.items():
            if p.endswith(suffix):
                return g
        raise KeyError(suffix)

    canvas = "HudCamera/Anchor TL/Hud Canvas Offset/Hud Canvas"
    masks = [entry(gid_of(f"{canvas}/Health/Health {i}")) for i in range(1, 12)]
    spacing = round(masks[1]["pos"][0] - masks[0]["pos"][0], 4)
    elements = {
        "hudCanvas": entry(gid_of(canvas)),
        "soulOrb": entry(gid_of(f"{canvas}/Soul Orb")),
        "hudFrame": entry(gid_of(f"{canvas}/Soul Orb/HUD_frame"), {"anim": "hud_anim", "clips": {
            "appear": "HUD Frame", "idle": "HUD Frame Idle", "steelSoul": "HUD Frame Idle St",
            "godhome": "HUD Frame Idle GG"}, "static": "hud_frame.png"}),
        "soulOrbEyes": entry(gid_of(f"{canvas}/Soul Orb/Eyes"), {"static": "soul_orb_eyes.png"}),
        "soulOrbFull": entry(gid_of(f"{canvas}/Soul Orb/Orb Full"), {"static": "soul_orb_glow0000.png"}),
        "soulBurst": entry(gid_of(f"{canvas}/Soul Orb/Burst Anim"), {"anim": "hud_anim", "clip": "Soul Burst"}),
        "soulFill": entry(gid_of(f"{canvas}/Soul Orb/SoulOrb_fill")),
        "soulLiquid": entry(gid_of(f"{canvas}/Soul Orb/SoulOrb_fill/Liquid"), {"anim": "soul_fill", "clips": {
            "idle": "Idle", "fill": "Fill", "shrink": "Shrink", "drain": "Drain"}, "static": "soul_liquid.png"}),
        "soulMask": entry(gid_of(f"{canvas}/Soul Orb/SoulOrb_fill/mask")),
        "vessels": [entry(gid_of(f"{canvas}/Soul Orb/Vessels/Vessel {i}")) for i in range(1, 5)],
        "health": entry(gid_of(f"{canvas}/Health")),
        "masks": masks,
        "geoCounter": entry(gid_of(f"{canvas}/Geo Counter")),
        "geoSprite": entry(gid_of(f"{canvas}/Geo Counter/Geo Sprite"), {"static": "geo_icon.png"}),
        "geoText": entry(gid_of(f"{canvas}/Geo Counter/Geo Text")),
        "lowHealthVignette": entry(gid_of(f"{canvas}/Health/Low Health Vignette"), {"static": "vignette_low_health.png"}),
    }
    # soul liquid y formula, mask clip rectangle (the mask is a 1x1 quad scaled by its transform)
    m = elements["soulMask"]
    fill = elements["soulFill"]
    liquid_bottom, per_mp = -0.59, 0.0171  # Soul Orb Control FSM vars "Liquid Bottom Y" / "Liquid Y Per MP"
    hud = {
        "_doc": __doc__.split("Coordinates in hud.json")[1].strip(),
        "camera": {"orthographicSize": round(ortho, 5), "referenceResolution": [1920, 1080],
                   "pxPerUnitAt1080p": round(1080 / (2 * ortho), 4), "origin": "screen centre, +y up",
                   "halfWidthUnits16x9": round(ortho * 16 / 9, 4)},
        "sprites": {"note": "tk2d frames: anim.json frames give local top-left (ox, oy) in units at ppu; draw at "
                            "element pos + (ox, oy) * scale. Static PNGs: same ox/oy in *_meta below.",
                    "hud_anim": "hud_anim/anim.json", "soul_fill": "soul_fill/anim.json", "statics": static_meta},
        "health": {
            "firstMask": masks[0]["pos"], "spacing": spacing, "maskScale": masks[0]["scale"],
            "count": len(masks), "positions": [mk["pos"] for mk in masks],
            "clips": {"full": "Health Idle", "empty": "Health Empty", "break": "Health Break",
                      "refill": "Health Refill", "appear": "Health Appear", "maxUp": "Health Max Up",
                      "lifeblood": "Blue Idle", "lifebloodBreak": "Blue Break", "hiveblood": "Hive Health Idle"},
            "note": "Each 'Health N' has an 'Idle' child playing 'Health Idle' (shine loop); the parent plays "
                    "Break/Refill/Empty. Health Idle is 45 frames @20fps: mostly frame 0 with a shine at the end."},
        "soul": {
            "liquidLocalY": f"{liquid_bottom} + MP * {per_mp} (MP 0..99; local to SoulOrb_fill; MP==0 -> hidden)",
            "liquidBottomY": liquid_bottom, "liquidYPerMP": per_mp, "maxMP": 99,
            "liquidWorldX": elements["soulLiquid"]["pos"][0],
            "liquidWorldYAt0": round(fill["pos"][1] + liquid_bottom * fill["scale"][1], 4),
            "liquidWorldYAt99": round(fill["pos"][1] + (liquid_bottom + 99 * per_mp) * fill["scale"][1], 4),
            "maskRect": {"cx": m["pos"][0], "cy": m["pos"][1], "w": m["scale"][0], "h": m["scale"][1],
                         "alphaTexture": "soul_orb_mask.png",
                         "note": "liquid alpha is multiplied by soul_orb_mask.png alpha stretched over this rect "
                                 "(tk2d AlphaMask shader, _Axis=2/XY); liquid draws in front of the frame's dark orb"},
            "canHealTint": [1, 1, 1, 1], "cantHealTint": [0.431, 0.431, 0.431, 1],
            "fullGlow": "soul_orb_glow0000 at soulOrbFull when MP >= maxMP"},
        "slideOut": {"note": "Hud Canvas 'Slide Out' FSM: OUT -> scale 0.75 over 0.15s (easeInSine) then move +50 y;"
                             " IN -> restore position, scale 1 over 0.15s (easeOutSine)"},
        "elements": elements,
    }
    with open(os.path.join(d, "hud.json"), "w") as fh:
        json.dump(hud, fh, indent=1)
    render_hud_preview(d, hud, hud_anim, fill_anim)
    print(f"hud: mask spacing {spacing}, first mask {masks[0]['pos']}")


def _frame_img(anim_dir, anim, idx, cache={}):
    fr = anim["frames"][idx]
    key = (anim_dir, fr["s"])
    if key not in cache:
        cache[key] = Image.open(os.path.join(anim_dir, anim["sheets"][fr["s"]])).convert("RGBA")
    return cache[key].crop((fr["x"], fr["y"], fr["x"] + fr["w"], fr["y"] + fr["h"])), fr


def render_hud_preview(d, hud, hud_anim, fill_anim, mp=66, hp=4):
    """Draw the HUD at 1920x1080 from hud.json alone (sanity check for the layout maths)."""
    W, H = 1920, 1080
    ppu_screen = hud["camera"]["pxPerUnitAt1080p"]
    canvas = Image.new("RGBA", (W, H), (40, 44, 60, 255))
    draws = []  # (z, img, x, y)

    def place(anim_dir, anim, frame_idx, pos, scale, z, clip=None):
        img, fr = _frame_img(anim_dir, anim, frame_idx)
        ppu = anim["ppu"]
        sx, sy = scale
        w = max(1, round(img.width / ppu * sx * ppu_screen))
        h = max(1, round(img.height / ppu * sy * ppu_screen))
        img = img.resize((w, h), Image.LANCZOS)
        x = W / 2 + (pos[0] + fr["ox"] * sx) * ppu_screen
        y = H / 2 - (pos[1] + fr["oy"] * sy) * ppu_screen
        draws.append((z, img, round(x), round(y), clip))

    hd, fd = os.path.join(d, "hud_anim"), os.path.join(d, "soul_fill")
    el = hud["elements"]
    clips = hud_anim["clips"]
    place(hd, hud_anim, clips["HUD Frame Idle"]["frames"][0], el["hudFrame"]["pos"], el["hudFrame"]["scale"], el["hudFrame"]["z"])
    liq = el["soulLiquid"]
    ly = hud["soul"]["liquidWorldYAt0"] + mp * hud["soul"]["liquidYPerMP"] * el["soulFill"]["scale"][1]
    mr = hud["soul"]["maskRect"]
    clip_rect = (round(W / 2 + (mr["cx"] - mr["w"] / 2) * ppu_screen), round(H / 2 - (mr["cy"] + mr["h"] / 2) * ppu_screen),
                 round(W / 2 + (mr["cx"] + mr["w"] / 2) * ppu_screen), round(H / 2 - (mr["cy"] - mr["h"] / 2) * ppu_screen))
    tk_scale = liq.get("tk2d", {}).get("scale", [1, 1])
    place(fd, fill_anim, fill_anim["clips"]["Idle"]["frames"][0], [liq["pos"][0], ly],
          [liq["scale"][0] * tk_scale[0], liq["scale"][1] * tk_scale[1]], liq["z"], clip_rect)
    for i, mk in enumerate(el["masks"][:5]):
        clip = "Health Idle" if i < hp else "Health Empty"
        place(hd, hud_anim, clips[clip]["frames"][0], mk["pos"], mk["scale"], mk["z"])
    g = el["geoSprite"]
    place(hd, hud_anim, clips["Coin Idle"]["frames"][0], g["pos"], g["scale"], g["z"])
    for z, img, x, y, clip in sorted(draws, key=lambda t: -t[0]):  # far (larger z) first
        if clip:
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            layer.alpha_composite(img, (max(0, x), max(0, y)))
            mask = Image.new("L", (W, H), 0)
            mtex = Image.open(os.path.join(d, hud["soul"]["maskRect"]["alphaTexture"])).convert("RGBA").split()[3]
            mask.paste(mtex.resize((clip[2] - clip[0], clip[3] - clip[1])), clip[:2])
            a = Image.composite(layer, Image.new("RGBA", (W, H)), mask).split()[3]
            canvas.paste(layer, (0, 0), Image.fromarray(__import__("numpy").minimum(
                __import__("numpy").array(a), __import__("numpy").array(mask))))
        else:
            canvas.alpha_composite(img, (max(0, x), max(0, y)))
    canvas.crop((0, 0, 960, 360)).save(os.path.join(d, "hud_preview.png"))


# ----------------------------------------------------------------------------------------------
# menu

MENU_SEQUENCES = {
    # folder: (sprite name prefix, count, file)
    "menu_top_fleur": ("Warning_Fleur", 9, RES),        # MenuScreen TopFleur ("Menu Item Reveal")
    "menu_bottom_fleur": ("bottom_fleur", 9, RES),      # MenuScreen BottomFleur ("Menu Bottom Fleur Reveal")
    "pause_top_fleur": ("pause_top_fleur", 9, RES),     # pause menu top
    "menu_pointer": ("main_menu_pointer_anim", 11, SA0),  # CursorLeft/CursorRight ("Menu Fleur Reveal")
    "profile_fleur": ("profile_fleur", 13, RES),        # save-slot fleur
    "yes_no_top_fleur": ("Yes_No_top_fleur", 8, SA0),
    "yes_no_bottom_fleur": ("Yes_No_bottom_fleur", 8, SA0),
    "button_flash": ("Button_flash", 12, SA0),
}
MENU_SINGLES = {
    "title_logo": ("title", SA1),                       # classic "HOLLOW KNIGHT" logo
    "title_logo_voidheart": ("vheart_title", SA1),
    "menu_top_fleur": ("Warning_Fleur0008", RES),
    "menu_bottom_fleur": ("bottom_fleur0008", RES),
    "pause_top_fleur": ("pause_top_fleur0008", RES),
    "menu_pointer": ("main_menu_pointer_anim0010", SA0),
    "menu_pointer_alt": ("main_menu_pointer", SA0),
    "profile_fleur": ("profile_fleur0012", RES),
    "scrollbar_fleur": ("scrollbar_fleur_new", RES),
    "inv_divider": ("Inv_0017_divider", RES),
    "inv_selection_cursor": ("Inv_0014_selection_cursor", RES),
    "list_selector": ("selector", RES),
    "menu_border_black": ("Menu_Border_Black", RES),
    "menu_backboard_edge": ("menu_backboard_edge", RES),
    "menu_backboard_middle": ("menu_backboard_middle", RES),
    "vignette_large": ("vignette_large_v01", RES),
    "controller_dialogue_vignette": ("controller_dialogue_vignette", SA0),
    "voidheart_menu_bg": ("Voidheart_menu_BG", SA1),
    "main_menu_beam": ("Main_Menu_Beam", SA1),
    "pop_up_backboard": ("pop_up_backboard", RES),
    "pop_up_backboard_circ": ("pop_up_backboard_circ", RES),
    "dialogue_backboard": ("backboard", RES),
    "black_fader": ("black_fader", RES),
    "team_cherry_logo": ("team_cherry_logo_main_menu", RES),
    "achievement_fleur": ("achievement_fleur0005", RES),
    "overscan_corner_fleur": ("overscan_corner_fleur009", RES),
    "slider_handle": ("MenuSliderHandle", SA0),
    "save_icon": ("save_icon", SA0),
    "hidden_dreams_logo": ("Hidden_Dreams_Logo", RES),
    "steel_soul_symbol": ("steel_symbol", SA1),
}


def animation_clips():
    """Unity Animator clips driving the menu ornaments: name -> {rate, duration, frames}."""
    out = {}
    for f in (RES, SA0):
        o_ = objs(f)
        for o in objs(f).values():
            if o.type.name != "AnimationClip":
                continue
            n = o.peek_name()
            if not any(k in n for k in ("Fleur", "Menu Item", "Pause Menu", "Save Slot", "Menu Play Flash")):
                continue
            dd = tt(f, o.path_id)
            if "m_ClipBindingConstant" not in dd:
                continue
            frames = []
            for p in dd["m_ClipBindingConstant"]["pptrCurveMapping"]:
                frames.append(o_[p["m_PathID"]].peek_name() if p["m_FileID"] == 0 and p["m_PathID"] in o_ else None)
            mc = dd["m_MuscleClip"]
            out[n] = {"assets": f, "sampleRate": dd["m_SampleRate"], "duration": round(mc["m_StopTime"], 4),
                      "loop": bool(mc.get("m_LoopTime")), "sprites": frames}
    return out


def export_menu(out):
    d = os.path.join(out, "menu")
    os.makedirs(d, exist_ok=True)
    meta = {"singles": {}, "sequences": {}}
    for key, (sp, f) in MENU_SINGLES.items():
        try:
            meta["singles"][key] = save_sprite(sp, os.path.join(d, key + ".png"), f)
        except KeyError:
            print("menu: missing sprite", sp)
    for folder, (prefix, n, f) in MENU_SEQUENCES.items():
        frames = []
        for i in range(n):
            sp = f"{prefix}{i:04d}"
            try:
                frames.append(save_sprite(sp, os.path.join(d, folder, f"{i:02d}.png"), f))
            except KeyError:
                print("menu: missing", sp)
        meta["sequences"][folder] = {"frames": [f"{folder}/{x['file']}" for x in frames], "spriteNames": [x["sprite"] for x in frames],
                                     "size": [frames[-1]["w"], frames[-1]["h"]] if frames else None}
    meta["animatorClips"] = animation_clips()
    meta["usage"] = {
        "menu screen title": "TopFleur = menu_top_fleur (Warning_Fleur reveal, 9 frames over 0.3s), "
                             "BottomFleur = menu_bottom_fleur (bottom_fleur reveal)",
        "menu cursor": "CursorLeft/CursorRight Images = menu_pointer (main_menu_pointer_anim0000..0010, 11 frames "
                       "over 0.092s on select; right cursor is the same sprite mirrored)",
        "pause menu": "pause_top_fleur + menu_bottom_fleur ('Pause Menu Reveal')",
    }
    # tk2d ornament libraries
    run_tk2d_export(DIALOGUE_LIB, os.path.join(d, "dialogue"))
    run_tk2d_export(AREA_TITLE_LIB, os.path.join(d, "area_title"))
    with open(os.path.join(d, "anims.json"), "w") as fh:
        json.dump(meta, fh, indent=1)


# ----------------------------------------------------------------------------------------------
# text (language sheets)

_sheets = {}


def lang_sheet(name="EN_UI"):
    if name not in _sheets:
        from Crypto.Cipher import AES
        for o in objs(RES).values():
            if o.type.name == "TextAsset" and o.peek_name() == name:
                raw = o.read().m_Script
                if isinstance(raw, str):
                    raw = raw.encode("utf-8", "surrogateescape")
                dec = AES.new(LANG_KEY, AES.MODE_ECB).decrypt(base64.b64decode(raw))
                dec = dec[:-dec[-1]].decode("utf-8")
                root = ET.fromstring(dec)
                entries = {}
                for e in root.iter("entry"):
                    s = (e.text or "").strip()
                    s = html.unescape(s)  # second unescape (Language.DoSwitch -> StringExtensions.UnescapeXml)
                    s = (s or "").replace("<br>", "\n").replace("<br/>", "\n")
                    entries[e.get("name")] = s
                _sheets[name] = entries
                break
    return _sheets[name]


def charm_costs():
    src = open(os.path.join(ROOT, "reference", "decompiled", "PlayerData.cs"), encoding="utf-8-sig").read()
    i = src.index("void SetupNewPlayerData")
    body = src[i:i + 60000]
    costs = {}
    for k, v in re.findall(r"charmCost_(\d+) = (\d+);", body):
        costs.setdefault(int(k), int(v))  # first assignment = new-game default (36 is later set to 0 for Void Heart)
    return costs


# ----------------------------------------------------------------------------------------------
# icons + item json

CHARM_EXTRAS = {
    # file suffix: (sprite, name key, desc key)
    "23_unbreakable_heart": ("_0002_charm_glass_heal_full", "CHARM_NAME_23_G", "CHARM_DESC_23_G"),
    "23_fragile_heart_broken": ("_0002_charm_glass_heal_broken", "CHARM_NAME_23_BRK", "CHARM_DESC_23_BROKEN"),
    "24_unbreakable_greed": ("_0003_charm_glass_geo_full", "CHARM_NAME_24_G", "CHARM_DESC_24_G"),
    "24_fragile_greed_broken": ("_0003_charm_glass_geo_broken", "CHARM_NAME_24_BRK", "CHARM_DESC_24_BROKEN"),
    "25_unbreakable_strength": ("_0002_charm_glass_attack_up_full", "CHARM_NAME_25_G", "CHARM_DESC_25_G"),
    "25_fragile_strength_broken": ("_0002_charm_glass_attack_up_broken", "CHARM_NAME_25_BRK", "CHARM_DESC_25_BROKEN"),
    "36_white_fragment_left": ("charm_white_left", "CHARM_NAME_36_A", "CHARM_DESC_36_A"),
    "36_white_fragment_right": ("charm_white_right", "CHARM_NAME_36_A", "CHARM_DESC_36_A"),
    "36_void_heart": ("charm_black", "CHARM_NAME_36_C", "CHARM_DESC_36_C"),
    "40_grimmchild_2": ("charm_grimmkin_02", "CHARM_NAME_40", "CHARM_DESC_40"),
    "40_grimmchild_3": ("charm_grimmkin_03", "CHARM_NAME_40", "CHARM_DESC_40"),
    "40_grimmchild_4": ("charm_grimmkin_04", "CHARM_NAME_40", "CHARM_DESC_40_F"),
    "40_carefree_melody": ("charm_grimmkin_05", "CHARM_NAME_40_N", "CHARM_DESC_40_N"),
}
SPELLS = [  # id, sprite, name key, desc key, input
    ("vengeful_spirit", "Inv_0025_spell_fireball_01", "SPELL_FIREBALL1"),
    ("shade_soul", "Inv_0025_spell_fireball_01_level2", "SPELL_FIREBALL2"),
    ("desolate_dive", "Inv_0026_spell_quake_01", "SPELL_QUAKE1"),
    ("descending_dark", "Inv_0026_spell_quake_01_level2", "SPELL_QUAKE2"),
    ("howling_wraiths", "Inv_0024_spell_scream_01", "SPELL_SCREAM1"),
    ("abyss_shriek", "Inv_0024_spell_scream_01_level2", "SPELL_SCREAM2"),
    ("focus", "Inv_0029_spell_core", "SPELL_FOCUS"),
]
SPELL_PARTS = {"spell_slot_backboard": "Inv_0027_spell_slot", "focus_ring": "Inv_0028_spell_ring"}
ABILITIES = [
    ("mothwing_cloak", "Inv_0015_dash-cloak", "DASH"),
    ("shade_cloak", "items__0004_shade_cloak", "SHADOWDASH"),
    ("mantis_claw", "items__0003_mantis-claw", "WALLJUMP"),
    ("monarch_wings", "items__0002_emperor-wings", "DOUBLEJUMP"),
    ("crystal_heart", "items__0000_crystal-heart", "SUPERDASH"),
    ("ismas_tear", "items__0001_acid-armour", "ACIDARMOUR"),
    ("dream_nail", "dream_nail_0003_1", "DREAMNAIL_A"),
    ("awoken_dream_nail", "dream_nail_0000_4", "DREAMNAIL_B"),
    ("dreamgate", "dream_gate_inv_icon", "DREAMGATE"),
    ("lumafly_lantern", "Lumafly_Lantern0000", "LANTERN"),
    ("kings_brand", "inv_white_brand", "KINGSBRAND"),
]
NAILS = [  # InvNailSprite level1..level5
    (1, "old_nail", "Inv_0033_inv_nail_01"),
    (2, "sharpened_nail", "nail_upgrade_0002_sharpened_nail"),
    (3, "channelled_nail", "nail_upgrade_0001_channel-nail"),
    (4, "coiled_nail", "nail_upgrade_03_coil_nail"),
    (5, "pure_nail", "nail_upgrade_0000_pure-nail"),
]
ARTS = [  # InvItemDisplay: hasDashSlash -> ART_DASH (Great Slash), hasUpwardSlash -> ART_UPPER (Dash Slash)
    ("cyclone_slash", "Inv_0023_inv_whirlwind_skill", "ART_CYCLONE"),
    ("great_slash", "Inv_0021_inv_dash_strike_skill", "ART_DASH"),
    ("dash_slash", "Inv_0022_inv_uppercut_skill", "ART_UPPER"),
]
MISC_ICONS = {
    "notch_filled": "charm_cost_full", "notch_empty": "charm_cost_empty", "notch_cost": "charm_cost",
    "notch_cost_lit": "charm_UI__0000_charm_cost_02_lit", "notch_cost_unlit": "charm_UI__0001_charm_cost_02_unlit",
    "charm_notch_item": "Charm_Notch", "charm_backboard": "charm_backboard", "overcharm_backboard": "overcharm_backboard",
    "charm_equipped_glow": "Inv_0035_inv_BG_glow", "inv_empty_slot": "Inv_Empty", "nail_arts_backboard": "Inv_charge_slashes_backboard",
    "geo_inventory": "InventoryCoin", "geo_hud_shop": "HUD_coin_shop", "mask_shard_backboard": "Inv_0030_inv_health_backboard",
    "mask_shards_1": "HP_UI_010007", "mask_shards_2": "HP_UI_020007", "mask_shards_3": "HP_UI_030007",
    "mask_shards_4": "HP_UI_040004", "vessel_fragment_backboard": "Inv_0032_inv_soul_backboard",
    "vessel_fragment_1": "Inventory_soul_vessel_level_01", "vessel_fragment_2": "Inventory_soul_vessel",
    "vessel_fragment_full": "Inventory_soul_vessel_full", "hunter_symbol": "hunter_symbol",
    "knight_icon": "knight_icon", "item_backboard": "Inv_0016_item_backboard",
}


def export_icons(out):
    ui = lang_sheet("EN_UI")
    journal = lang_sheet("EN_Journal")
    icons = os.path.join(out, "icons")
    costs = charm_costs()

    # charms: CharmIconList.spriteList[i] is charm i (index 0 is a placeholder)
    cil = None
    classes = script_classes()
    for o in objs(RES).values():
        if o.type.name == "MonoBehaviour" and classes.get(hkassets.mono_script_ref(o)[1]) == "CharmIconList":
            cil = tt(RES, o.path_id)
            break
    sprite_list = [objs(RES)[r["m_PathID"]].peek_name() for r in cil["spriteList"]]
    charms = []
    for i in range(1, 41):
        name = ui.get(f"CHARM_NAME_{i}") or ui.get(f"CHARM_NAME_{i}_B") or ui.get(f"CHARM_NAME_{i}_A") or f"charm {i}"
        if i == 36:
            name = ui.get("CHARM_NAME_36_B")
        desc = ui.get(f"CHARM_DESC_{i}") or ui.get(f"CHARM_DESC_{i}_B") or ""
        fn = f"charm_{i:02d}_{slug(name)}.png"
        if i == 36:  # spriteList[36] is a placeholder; the game picks by royalCharmState (3 = Kingsoul)
            sprite_list[36] = "charm_white_full"
        save_sprite(sprite_list[i], os.path.join(icons, "charms", fn))
        charms.append({"id": i, "name": name, "cost": costs.get(i), "description": desc,
                       "icon": f"icons/charms/{fn}", "sprite": sprite_list[i]})
    variants = []
    for suffix, (sp, nk, dk) in CHARM_EXTRAS.items():
        fn = f"charm_{suffix}.png"
        save_sprite(sp, os.path.join(icons, "charms", fn))
        cid = int(suffix.split("_")[0])
        variants.append({"id": cid, "variant": suffix.split("_", 1)[1], "name": ui.get(nk), "description": ui.get(dk, ""),
                         "cost": 0 if suffix == "36_void_heart" else (3 if suffix == "40_carefree_melody" else costs.get(cid)),
                         "icon": f"icons/charms/{fn}", "sprite": sp})
    with open(os.path.join(out, "charms.json"), "w", encoding="utf-8") as fh:
        json.dump({"source": "names/descriptions: EN_UI language sheet; costs: PlayerData.SetupNewPlayerData; "
                             "icons: CharmIconList.spriteList", "notchesStart": 3, "notchesMax": 11,
                   "charms": charms, "variants": variants}, fh, indent=1, ensure_ascii=False)

    def simple(group, rows, keyfmt=("INV_NAME_{}", "INV_DESC_{}")):
        out_rows = []
        for row in rows:
            ident, sp, key = row
            fn = f"{ident}.png" if isinstance(ident, str) else f"nail_{ident}.png"
            save_sprite(sp, os.path.join(icons, group, fn))
            out_rows.append({"id": ident, "name": ui.get(keyfmt[0].format(key)), "description": ui.get(keyfmt[1].format(key), ""),
                             "icon": f"icons/{group}/{fn}", "sprite": sp})
        return out_rows

    spells = simple("spells", SPELLS)
    for k, sp in SPELL_PARTS.items():
        save_sprite(sp, os.path.join(icons, "spells", k + ".png"))
    abilities = simple("abilities", ABILITIES)
    arts = simple("arts", ARTS)
    nails = []
    for lvl, ident, sp in NAILS:
        fn = f"nail_{lvl}_{ident}.png"
        save_sprite(sp, os.path.join(icons, "nails", fn))
        nails.append({"level": lvl, "id": ident, "name": ui.get(f"INV_NAME_NAIL{lvl}"),
                      "description": ui.get(f"INV_DESC_NAIL{lvl}", ""), "damage": [5, 9, 13, 17, 21][lvl - 1],
                      "icon": f"icons/nails/{fn}", "sprite": sp})
    for fname_, rows in (("spells.json", spells), ("abilities.json", abilities), ("arts.json", arts), ("nails.json", nails)):
        with open(os.path.join(out, fname_), "w", encoding="utf-8") as fh:
            json.dump(rows, fh, indent=1, ensure_ascii=False)
    for k, sp in MISC_ICONS.items():
        try:
            save_sprite(sp, os.path.join(icons, "misc", k + ".png"))
        except KeyError:
            print("icons: missing", sp)

    # Hunter's Journal: Gruz Mother (JournalEntryStats "Journal Big Fly" -> bestiary_big-bouncer_f)
    jd = os.path.join(icons, "journal")
    save_sprite("bestiary_big-bouncer_f", os.path.join(jd, "gruz_mother_portrait.png"))
    save_sprite("bestiary_big-bouncer_s", os.path.join(jd, "gruz_mother_list_icon.png"))
    save_sprite("bestiary_bouncer_f", os.path.join(jd, "gruzzer_portrait.png"))
    with open(os.path.join(jd, "gruz_mother.json"), "w", encoding="utf-8") as fh:
        json.dump({"name": journal.get("NAME_BIGFLY"), "description": journal.get("DESC_BIGFLY"),
                   "hunterNotes": journal.get("NOTE_BIGFLY"), "portrait": "icons/journal/gruz_mother_portrait.png",
                   "listIcon": "icons/journal/gruz_mother_list_icon.png"}, fh, indent=1, ensure_ascii=False)
    save_sprite("bestiary_false-knight_f", os.path.join(jd, "false_knight_portrait.png"))
    save_sprite("bestiary_false-knight_s", os.path.join(jd, "false_knight_list_icon.png"))
    with open(os.path.join(jd, "false_knight.json"), "w", encoding="utf-8") as fh:
        json.dump({"name": journal.get("NAME_FALSEKNIGHT"), "description": journal.get("DESC_FALSEKNIGHT"),
                   "hunterNotes": journal.get("NOTE_FALSEKNIGHT"), "portrait": "icons/journal/false_knight_portrait.png",
                   "listIcon": "icons/journal/false_knight_list_icon.png"}, fh, indent=1, ensure_ascii=False)
    for boss, sprite in (("hornet", "bestiary_hornet"), ("brooding_mawlek", "bestiary_mawlek_f"),
                         ("mantis_lords", "bestiary_mantis_lords_f"), ("moss_charger", "bestiary_mega_moss_charger_f"),
                         ("soul_master", "bestiary_mage_lord_f"), ("dung_defender", "bestiary__0005_dung-defender"),
                         ("vengefly_king", "bestiary_big-buzzer_f"), ("soul_warrior", "bestiary_mage_knight_f"),
                         ("crystal_guardian", "bestiary__0065_mega-beam-miner"), ("enraged_guardian", "bestiary__0065_mega-beam-miner"),
                         ("broken_vessel", "bestiary_infected_knight_f"), ("lost_kin", "bestiary_infected_knight_f"),
                         ("collector", "bestiary__0069_collector"), ("watcher_knights", "bestiary_black_knight_f"),
                         ("uumuu", "bestiary__0073_giant-jellyfish"), ("nosk", "bestiary__0059_mimic-spider"),
                         ("winged_nosk", "bestiary__0059_mimic-spider"), ("traitor_lord", "bestiary__0061_traitor-lord"),
                         ("hornet_sentinel", "bestiary_hornet"), ("flukemarm", "bestiary__0057_fluke-mother"),
                         ("god_tamer", "bestiary_lobster_lancer_f"), ("oblobbles", "bestiary__0063_giant-fat-bee"),
                         ("hive_knight", "bestiary_hive_knight_f"), ("hollow_knight", "bestiary__0003_hollow-knight"),
                         ("radiance", "bestiary__0001_radiant_moth"), ("failed_champion", "bestiary_false-knight_f"),
                         ("soul_tyrant", "bestiary_mage_lord_f"), ("white_defender", "bestiary_White_Defender_full"),
                         ("grey_prince", "bestiary_mighty_zote_full"), ("grimm", "Bestiary_Grimm_boss"),
                         ("nightmare_king", "Bestiary_Grimm_Nightmare_boss"), ("xero", "bestiary_ghosts__0001_xero"),
                         ("gorb", "bestiary_ghosts__0000_brain-slug"), ("elder_hu", "bestiary_ghosts__0002_elderhu"),
                         ("marmu", "bestiary_ghosts__0005_marmu"), ("no_eyes", "bestiary_ghosts__0006_no-eyes"),
                         ("markoth", "bestiary_ghosts__0004_markoth"), ("galien", "bestiary_ghosts__0003_galien"),
                         ("sheo", "bestiary_gg__0007_paintmaster"), ("nailmasters", "bestiary_gg__0006_nailmasters"),
                         ("sly", "bestiary_gg__0005_sage"), ("pure_vessel", "bestiary_gg__0008_HK_prime"),
                         ("absolute_radiance", "bestiary__0001_radiant_moth"), ("sisters", "bestiary_mantis_lords_f")):
        save_sprite(sprite, os.path.join(jd, boss + "_portrait.png"))


def export_text(out):
    """Full decrypted English sheets used by the UI, for reference (small)."""
    d = os.path.join(out, "text")
    os.makedirs(d, exist_ok=True)
    for sheet in ("EN_UI", "EN_Journal", "EN_MainMenu", "EN_Titles", "EN_Prompts", "EN_Enemy Dreams"):
        with open(os.path.join(d, sheet + ".json"), "w", encoding="utf-8") as fh:
            json.dump(lang_sheet(sheet), fh, indent=0, ensure_ascii=False, sort_keys=True)


# ----------------------------------------------------------------------------------------------

def main():
    args = sys.argv[1:]
    out = os.path.join(ROOT, "public", "extracted", "ui")
    if "--out" in args:
        out = args[args.index("--out") + 1]
    only = None
    if "--only" in args:
        only = set(args[args.index("--only") + 1].split(","))
    os.makedirs(out, exist_ok=True)
    steps = [("fonts", lambda: export_fonts(out, "--cjk" in args)), ("hud", lambda: export_hud(out)),
             ("menu", lambda: export_menu(out)), ("icons", lambda: export_icons(out)), ("text", lambda: export_text(out))]
    for name, fn in steps:
        if only is None or name in only:
            print(f"== {name}")
            fn()


if __name__ == "__main__":
    main()
