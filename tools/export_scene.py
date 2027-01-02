"""Export a Hollow Knight scene (collision + static sprites with depth) for the browser renderer.

usage: python export_scene.py <levelN> --out <dir> [--ppu-preview 16] [--cam cx,cy] [--no-preview]

Writes <dir>/scene.json, <dir>/sheetN.png, <dir>/preview.png, <dir>/preview_camera.png.

Coordinates are Unity world units (+x right, +y up). Drawing a sprite (draw order: sortingLayer, order, z desc):
    frame f = frames[s.f]; image = sheets[f.s] cropped to (f.x, f.y, f.w, f.h)
    local rect: top-left = (f.ox, f.oy), size = (f.w / f.ppu, f.h / f.ppu), image rows go towards -y
    world = s.m applied to local:  wx = m[0]*lx + m[2]*ly + m[4];  wy = m[1]*lx + m[3]*ly + m[5]
    (s.m already includes flipX/flipY and tk2d _scale), depth = s.z, tint = s.color (multiply)
"""
import argparse
import json
import math
import os
import sys

import numpy as np
import UnityPy
from PIL import Image, ImageDraw, ImageFilter

import hkassets

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from export_tk2d import render_sprite as render_tk2d_def  # noqa: E402

D = hkassets.DATA_DIR
CAM_Z = -38.1
FOV_Y = 24.0
SHEET_MAX = 4096
PAD = 2


# ----------------------------------------------------------------------------------------------- loading
class Assets:
    def __init__(self, level):
        first = UnityPy.load(os.path.join(D, level))
        sf = list(first.files.values())[0]
        names = []
        for e in sf.externals:
            n = os.path.basename(e.path)
            p = os.path.join(D, n)
            if not os.path.exists(p):
                p = os.path.join(D, "Resources", n)
            if os.path.exists(p):
                names.append(p)
        self.env = UnityPy.load(os.path.join(D, level), *names)
        self.env.typetree_generator = hkassets.generator()
        self.files = {os.path.basename(k): v for k, v in self.env.files.items()}
        self.main = self.files[level]
        self._tt = {}
        self._loaded_extra = set()

    def file_of(self, sf, fid):
        if fid == 0:
            return sf
        n = os.path.basename(sf.externals[fid - 1].path)
        if n not in self.files and n not in self._loaded_extra:
            self._loaded_extra.add(n)
            for p in (os.path.join(D, n), os.path.join(D, "Resources", n)):
                if os.path.exists(p):
                    self.env.load_file(p)
                    self.files = {os.path.basename(k): v for k, v in self.env.files.items()}
                    break
        return self.files.get(n)

    def resolve(self, sf, pptr):
        if pptr is None:
            return None
        fid, pid = pptr["m_FileID"], pptr["m_PathID"]
        if pid == 0:
            return None
        tf = self.file_of(sf, fid)
        if tf is None:
            return None
        return tf.objects.get(pid)

    def tt(self, obj):
        key = (obj.assets_file.name, obj.path_id)
        if key not in self._tt:
            self._tt[key] = obj.read_typetree(check_read=False)
        return self._tt[key]


def load_global_settings():
    env = UnityPy.load(os.path.join(D, "globalgamemanagers"))
    env.typetree_generator = hkassets.generator()
    out = {"sortingLayers": [], "layers": [], "collisionMatrix": None, "scenes": []}
    for o in env.objects:
        t = o.type.name
        if t == "TagManager":
            d = o.read_typetree(check_read=False)
            out["sortingLayers"] = [{"name": s["name"], "id": s["uniqueID"] & 0xFFFFFFFF} for s in d["m_SortingLayers"]]
            out["layers"] = d["layers"]
        elif t == "Physics2DSettings":
            d = o.read_typetree(check_read=False)
            out["collisionMatrix"] = d["m_LayerCollisionMatrix"]
        elif t == "BuildSettings":
            d = o.read_typetree(check_read=False)
            out["scenes"] = d.get("scenes", [])
    return out


# ----------------------------------------------------------------------------------------------- math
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


def r6(v):
    return round(float(v), 5)


def aff2(m):
    """4x4 world matrix -> canvas-style [a, b, c, d, e, f]: x' = a x + c y + e ; y' = b x + d y + f."""
    return [r6(m[0, 0]), r6(m[1, 0]), r6(m[0, 1]), r6(m[1, 1]), r6(m[0, 3]), r6(m[1, 3])]


def apply2(m, x, y):
    return (m[0, 0] * x + m[0, 1] * y + m[0, 3], m[1, 0] * x + m[1, 1] * y + m[1, 3])


def decompose2(m):
    a, b, c, d = m[0, 0], m[1, 0], m[0, 1], m[1, 1]
    sx = math.hypot(a, b)
    rot = math.atan2(b, a)
    det = a * d - b * c
    sy = det / sx if sx else math.hypot(c, d)
    return rot, sx, sy


# ----------------------------------------------------------------------------------------------- scene graph
class SceneGraph:
    def __init__(self, A, classes):
        self.A = A
        self.classes = classes
        sf = A.main
        self.objs = sf.objects
        self.go = {}        # go pid -> dict(name, layer, active, comps:[(typeName, obj)], tr pid)
        self.tr = {}        # transform pid -> dict
        for o in sf.objects.values():
            t = o.type.name
            if t == "GameObject":
                self.go[o.path_id] = A.tt(o)
            elif t in ("Transform", "RectTransform"):
                self.tr[o.path_id] = A.tt(o)
        self.go_tr = {}
        for pid, t in self.tr.items():
            self.go_tr[t["m_GameObject"]["m_PathID"]] = pid
        self._world = {}
        self._path = {}
        self._active = {}
        self._comp_names = {}

    def comp_type(self, o):
        t = o.type.name
        if t == "MonoBehaviour":
            _, spid = hkassets.mono_script_ref(o)
            return self.classes.get(spid, "MonoBehaviour?")
        return t

    def components(self, go_pid):
        if go_pid not in self._comp_names:
            out = []
            for c in self.go[go_pid]["m_Component"]:
                o = self.objs.get(c["component"]["m_PathID"]) if c["component"]["m_FileID"] == 0 else None
                if o is None:
                    continue
                out.append((self.comp_type(o), o))
            self._comp_names[go_pid] = out
        return self._comp_names[go_pid]

    def comp_names(self, go_pid):
        return [n for n, o in self.components(go_pid) if n not in ("Transform", "RectTransform")]

    def parent_tr(self, tr_pid):
        return self.tr[tr_pid]["m_Father"]["m_PathID"] or None

    def world(self, tr_pid):
        if tr_pid not in self._world:
            t = self.tr[tr_pid]
            local = trs(t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"])
            p = self.parent_tr(tr_pid)
            self._world[tr_pid] = (self.world(p) @ local) if p else local
        return self._world[tr_pid]

    def world_go(self, go_pid):
        return self.world(self.go_tr[go_pid])

    def path(self, go_pid):
        if go_pid not in self._path:
            name = self.go[go_pid]["m_Name"]
            p = self.parent_tr(self.go_tr[go_pid])
            if p:
                self._path[go_pid] = self.path(self.tr[p]["m_GameObject"]["m_PathID"]) + "/" + name
            else:
                self._path[go_pid] = name
        return self._path[go_pid]

    def active(self, go_pid):
        if go_pid not in self._active:
            a = bool(self.go[go_pid]["m_IsActive"])
            p = self.parent_tr(self.go_tr[go_pid])
            if a and p:
                a = self.active(self.tr[p]["m_GameObject"]["m_PathID"])
            self._active[go_pid] = a
        return self._active[go_pid]

    def find(self, name):
        return [g for g, d in self.go.items() if d["m_Name"] == name]

    def under(self, go_pid, root_pid):
        t = self.go_tr[go_pid]
        root_t = self.go_tr[root_pid]
        while t:
            if t == root_t:
                return True
            t = self.parent_tr(t)
        return False


# ----------------------------------------------------------------------------------------------- sprite pixels
class FrameStore:
    def __init__(self, A):
        self.A = A
        self.frames = []        # dict(img, ox, oy, ppu, name)
        self.index = {}
        self.tex_cache = {}

    def texture_image(self, tex_obj):
        key = (tex_obj.assets_file.name, tex_obj.path_id)
        if key not in self.tex_cache:
            self.tex_cache[key] = tex_obj.read().image.convert("RGBA")
        return self.tex_cache[key]

    def add(self, key, img, ox, oy, ppu, name):
        if key in self.index:
            return self.index[key]
        self.index[key] = len(self.frames)
        self.frames.append({"img": img, "ox": ox, "oy": oy, "ppu": ppu, "name": name})
        return self.index[key]

    # ---- Unity Sprite
    def unity_sprite(self, sobj):
        key = ("sprite", sobj.assets_file.name, sobj.path_id)
        if key in self.index:
            return self.index[key]
        from UnityPy.helpers.MeshHelper import MeshHandler
        sp = sobj.read()
        rd = sp.m_RD
        ad = rd
        if sp.m_SpriteAtlas and sp.m_SpriteAtlas.path_id:
            atlas = sp.m_SpriteAtlas.deref_parse_as_object()
            ad = next(v for k, v in atlas.m_RenderDataMap if k == sp.m_RenderDataKey)
        tex = ad.texture.deref()
        img = self.texture_image(tex)
        W, H = img.size
        uvt = ad.uvTransform
        if uvt and uvt.x:
            ppu, cx, cy = uvt.x, uvt.y, uvt.w
        else:
            ppu = sp.m_PixelsToUnits
            cx = ad.textureRect.x - ad.textureRectOffset.x + sp.m_Pivot.x * sp.m_Rect.width
            cy = ad.textureRect.y - ad.textureRectOffset.y + sp.m_Pivot.y * sp.m_Rect.height
        st = ad.settingsRaw
        packed = st & 1
        tight = ((st >> 1) & 1) == 0
        rot = (st >> 2) & 0xF if packed else 0
        # local px (X, Y) -> atlas px (unity, y-up):  (A @ [X, Y]) + (cx, cy)
        Rm = {0: (1, 0, 0, 1), 1: (-1, 0, 0, 1), 2: (1, 0, 0, -1), 3: (-1, 0, 0, -1), 4: (0, 1, -1, 0)}.get(rot, (1, 0, 0, 1))
        mh = MeshHandler(rd, sobj.version)
        mh.process()
        verts = [(v[0] * ppu, v[1] * ppu) for v in mh.m_Vertices]
        tris = [t for sub in mh.get_triangles() for t in sub]
        xs = [v[0] for v in verts]
        ys = [v[1] for v in verts]
        a, b, c, d = Rm
        # ax = a*X + b*Y + cx ; ay = c*X + d*Y + cy  -> choose X/Y grid so atlas coords are integral
        if a:
            gx, gy = (-a * cx) % 1.0, (-d * cy) % 1.0
        else:
            gx, gy = (-c * cy) % 1.0, (-b * cx) % 1.0
        X0 = gx + math.floor(min(xs) - gx + 1e-3)
        X1 = gx + math.ceil(max(xs) - gx - 1e-3)
        Y0 = gy + math.floor(min(ys) - gy + 1e-3)
        Y1 = gy + math.ceil(max(ys) - gy - 1e-3)
        w, h = max(1, int(round(X1 - X0))), max(1, int(round(Y1 - Y0)))
        # output px (u, v) -> local (X0 + u, Y1 - v) -> atlas (ax, ay) -> PIL (ax, H - ay)
        out = img.transform((w, h), Image.AFFINE, (a, -b, a * X0 + b * Y1 + cx, -c, d, H - c * X0 - d * Y1 - cy),
                            resample=Image.NEAREST)
        if tight and tris and len(verts) > 4:
            mask = Image.new("L", (w, h), 0)
            dr = ImageDraw.Draw(mask)
            for t in tris:
                dr.polygon([(verts[k][0] - X0, Y1 - verts[k][1]) for k in t], fill=255)
            mask = mask.filter(ImageFilter.MaxFilter(3))
            arr = np.array(out)
            arr[..., 3] = (arr[..., 3].astype(np.uint16) * np.array(mask) // 255).astype(np.uint8)
            out = Image.fromarray(arr, "RGBA")
        return self.add(key, out, X0 / ppu, Y1 / ppu, ppu, sp.m_Name)

    # ---- tk2d sprite definition
    def tk2d(self, col_obj, sprite_id):
        key = ("tk2d", col_obj.assets_file.name, col_obj.path_id, sprite_id)
        if key in self.index:
            return self.index[key]
        col = self.A.tt(col_obj)
        sdef = col["spriteDefinitions"][sprite_id]
        tex_ref = col["textures"][sdef["materialId"]] if sdef["materialId"] < len(col["textures"]) else col["textures"][0]
        tex = self.A.resolve(col_obj.assets_file, tex_ref)
        img = self.texture_image(tex)
        if col.get("premultipliedAlpha"):
            ck = ("unpremul", tex.assets_file.name, tex.path_id)
            if ck not in self.tex_cache:
                arr = np.array(img).astype(np.float32)
                al = arr[..., 3:4]
                arr[..., :3] = np.where(al > 0, np.clip(arr[..., :3] * 255.0 / np.maximum(al, 1), 0, 255), 0)
                self.tex_cache[ck] = Image.fromarray(arr.astype(np.uint8), "RGBA")
            img = self.tex_cache[ck]
        out, ox, oy, texel = render_tk2d_def(sdef, img)
        return self.add(key, out, ox, oy, 1.0 / texel, sdef["name"])

    def pack(self, out_dir):
        order = sorted(range(len(self.frames)), key=lambda i: -self.frames[i]["img"].height)
        sheets, place = [], {}
        x = y = shelf = 0
        si = 0
        for i in order:
            im = self.frames[i]["img"]
            if x + im.width > SHEET_MAX:
                x, y, shelf = 0, y + shelf + PAD, 0
            if y + im.height > SHEET_MAX:
                sheets.append(y - PAD if x == 0 else y + shelf)
                si, x, y, shelf = si + 1, 0, 0, 0
            place[i] = (si, x, y)
            x += im.width + PAD
            shelf = max(shelf, im.height)
        sheets.append(y + shelf)
        imgs = [Image.new("RGBA", (SHEET_MAX, max(1, hh)), (0, 0, 0, 0)) for hh in sheets]
        out = []
        for i, f in enumerate(self.frames):
            s, px, py = place[i]
            imgs[s].paste(f["img"], (px, py))
            out.append({"s": s, "x": px, "y": py, "w": f["img"].width, "h": f["img"].height,
                        "ox": r6(f["ox"]), "oy": r6(f["oy"]), "ppu": r6(f["ppu"]), "n": f["name"]})
        names = []
        for s, im in enumerate(imgs):
            # trim unused width
            bb = im.getbbox()
            if bb:
                im = im.crop((0, 0, bb[2], im.height))
            n = f"sheet{s}.png"
            im.save(os.path.join(out_dir, n), optimize=True)
            names.append(n)
        return names, out


# ----------------------------------------------------------------------------------------------- export
SHADER_HINTS = ("Additive", "Add", "Blur", "Lit", "Diffuse", "Screen", "Dodge", "Multiply", "Default", "Cutout")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("level")
    ap.add_argument("--out", required=True)
    ap.add_argument("--preview-ppu", type=float, default=16)
    ap.add_argument("--cam", default=None, help="cx,cy for preview_camera (default: Giant Fly area)")
    ap.add_argument("--no-preview", action="store_true")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    print("loading...")
    gs = load_global_settings()
    A = Assets(args.level)
    classes = hkassets.script_classes()
    G = SceneGraph(A, classes)
    sl_by_id = {s["id"]: (i, s["name"]) for i, s in enumerate(gs["sortingLayers"])}
    layer_names = gs["layers"]
    hero_mask = gs["collisionMatrix"][9] if gs["collisionMatrix"] else (1 << 8)
    level_idx = int(args.level.replace("level", ""))
    scene_name = None
    if gs["scenes"] and level_idx < len(gs["scenes"]):
        scene_name = os.path.splitext(os.path.basename(gs["scenes"][level_idx]))[0]
    print("scene", scene_name)

    # ---- materials / shaders
    mat_index, materials = {}, []
    shader_names = {}

    def shader_name(sobj):
        if sobj is None:
            return None
        key = (sobj.assets_file.name, sobj.path_id)
        if key not in shader_names:
            n = None
            try:
                d = sobj.read_typetree(check_read=False)
                n = d.get("m_ParsedForm", {}).get("m_Name") or d.get("m_Name")
            except Exception as e:  # noqa: BLE001
                n = f"?{e.__class__.__name__}"
            shader_names[key] = n
        return shader_names[key]

    def material(sf, pptr):
        mo = A.resolve(sf, pptr)
        if mo is None:
            return None
        key = (mo.assets_file.name, mo.path_id)
        if key not in mat_index:
            md = A.tt(mo)
            sh = shader_name(A.resolve(mo.assets_file, md.get("m_Shader")))
            props = md.get("m_SavedProperties", {})
            colors = {k: [r6(v["r"]), r6(v["g"]), r6(v["b"]), r6(v["a"])] for k, v in props.get("m_Colors", [])}
            floats = {k: r6(v) for k, v in props.get("m_Floats", [])}
            texs = []
            for k, v in props.get("m_TexEnvs", []):
                to = A.resolve(mo.assets_file, v["m_Texture"])
                if to is not None:
                    try:
                        texs.append(k + "=" + (to.peek_name() or "?"))
                    except Exception:  # noqa: BLE001
                        texs.append(k)
            mat_index[key] = len(materials)
            materials.append({"name": md["m_Name"], "shader": sh, "colors": colors, "floats": floats,
                              "textures": texs, "renderQueue": md.get("m_CustomRenderQueue", -1),
                              "keywords": md.get("m_ValidKeywords", md.get("m_ShaderKeywords", ""))})
        return mat_index[key]

    # ---- colliders
    def collider_friction(co, d):
        """PhysicsMaterial2D friction: the collider's material, else Physics2DSettings' default (FrictionlessSurface, 0)."""
        mo = A.resolve(co.assets_file, d.get("m_Material")) if d.get("m_Material", {}).get("m_PathID") else None
        if mo is None:
            return 0.0
        try:
            return r6(A.tt(mo).get("friction", 0.0))
        except Exception:  # noqa: BLE001
            return 0.0

    colliders, triggers = [], []
    ctypes = ("BoxCollider2D", "PolygonCollider2D", "EdgeCollider2D", "CircleCollider2D")
    for go_pid, god in G.go.items():
        comps = G.components(go_pid)
        cnames = [n for n, _ in comps if n not in ("Transform",)]
        for cn, co in comps:
            if cn not in ctypes:
                continue
            d = A.tt(co)
            layer = god["m_Layer"]
            active = G.active(go_pid)
            enabled = bool(d["m_Enabled"])
            if not active or not enabled:
                continue
            M = G.world_go(go_pid)
            off = d["m_Offset"]
            ent = {"type": cn, "name": god["m_Name"], "path": G.path(go_pid), "layer": layer,
                   "layerName": layer_names[layer] if layer < len(layer_names) else str(layer),
                   "components": [n for n in cnames if n not in ctypes]}
            ent["friction"] = collider_friction(co, d)
            hurts = next((A.tt(o) for n, o in comps if n == "DamageHero"), None)
            if hurts and hurts["m_Enabled"]:
                ent["damage"] = {"amount": hurts["damageDealt"], "hazardType": hurts["hazardType"], "shadowDashHazard": bool(hurts["shadowDashHazard"])}
            if cn == "BoxCollider2D":
                sx, sy = d["m_Size"]["x"] / 2, d["m_Size"]["y"] / 2
                pts = [apply2(M, off["x"] + px, off["y"] + py) for px, py in ((-sx, -sy), (sx, -sy), (sx, sy), (-sx, sy))]
                ent["points"] = [[r6(x), r6(y)] for x, y in pts]
                aabb = bool(abs(M[1, 0]) < 1e-6 and abs(M[0, 1]) < 1e-6)
                ent["aabb"] = aabb
                if aabb:
                    xs = [p[0] for p in pts]
                    ys = [p[1] for p in pts]
                    ent["rect"] = [r6(min(xs)), r6(min(ys)), r6(max(xs) - min(xs)), r6(max(ys) - min(ys))]
                if d.get("m_EdgeRadius"):
                    ent["edgeRadius"] = r6(d["m_EdgeRadius"])
            elif cn == "PolygonCollider2D":
                ent["paths"] = [[[r6(c) for c in apply2(M, off["x"] + p["x"], off["y"] + p["y"])] for p in path]
                                for path in d["m_Points"]["m_Paths"]]
            elif cn == "EdgeCollider2D":
                ent["points"] = [[r6(c) for c in apply2(M, off["x"] + p["x"], off["y"] + p["y"])] for p in d["m_Points"]]
                if d.get("m_EdgeRadius"):
                    ent["edgeRadius"] = r6(d["m_EdgeRadius"])
            elif cn == "CircleCollider2D":
                cxw, cyw = apply2(M, off["x"], off["y"])
                _, ssx, ssy = decompose2(M)
                ent["center"] = [r6(cxw), r6(cyw)]
                ent["radius"] = r6(d["m_Radius"] * max(abs(ssx), abs(ssy)))
            if d["m_IsTrigger"]:
                triggers.append(ent)
            else:
                ent["heroCollides"] = bool(hero_mask >> layer & 1)
                if god["m_Name"].startswith("Battle Gate"):
                    ent["battleGate"] = True  # closed-state collider; FSM toggles it during the fight
                if ent["heroCollides"]:
                    colliders.append(ent)
                else:
                    ent["trigger"] = False
                    triggers.append(ent)  # solid but on a layer the hero ignores (enemies, debris...)
    print(f"colliders: {len(colliders)} solid, {len(triggers)} other")

    # ---- interesting objects
    def mb_data(go_pid, cls):
        for n, o in G.components(go_pid):
            if n == cls:
                return A.tt(o)
        return None

    def go_info(go_pid):
        M = G.world_go(go_pid)
        rot, sx, sy = decompose2(M)
        return {"name": G.go[go_pid]["m_Name"], "path": G.path(go_pid), "active": G.active(go_pid),
                "activeSelf": bool(G.go[go_pid]["m_IsActive"]), "layer": G.go[go_pid]["m_Layer"],
                "pos": [r6(M[0, 3]), r6(M[1, 3]), r6(M[2, 3])], "rot": r6(rot), "scale": [r6(sx), r6(sy)],
                "components": G.comp_names(go_pid)}

    def box_of(go_pid):
        for n, o in G.components(go_pid):
            if n == "BoxCollider2D":
                d = A.tt(o)
                M = G.world_go(go_pid)
                sx, sy = d["m_Size"]["x"] / 2, d["m_Size"]["y"] / 2
                off = d["m_Offset"]
                pts = [apply2(M, off["x"] + px, off["y"] + py) for px, py in ((-sx, -sy), (sx, sy))]
                return {"rect": [r6(min(p[0] for p in pts)), r6(min(p[1] for p in pts)),
                                 r6(abs(pts[1][0] - pts[0][0])), r6(abs(pts[1][1] - pts[0][1]))],
                        "enabled": bool(d["m_Enabled"]), "trigger": bool(d["m_IsTrigger"])}
        return None

    def clean(d):
        return {k: v for k, v in d.items() if not k.startswith("m_")}

    markers = {"cameraLocks": [], "transitions": [], "spawnCandidates": [], "battleScene": None,
               "battleGates": [], "boss": None, "blurPlanes": [], "hazardRespawns": [], "other": []}
    gruz_root = None
    for go_pid, god in G.go.items():
        cn = G.comp_names(go_pid)
        name = god["m_Name"]
        if "CameraLockArea" in cn:
            e = go_info(go_pid)
            e["box"] = box_of(go_pid)
            e["params"] = clean(mb_data(go_pid, "CameraLockArea"))
            markers["cameraLocks"].append(e)
        if "HazardRespawnTrigger" in cn and G.active(go_pid):
            t = mb_data(go_pid, "HazardRespawnTrigger")
            mo = A.resolve(A.main, t["respawnMarker"]) if t["respawnMarker"]["m_PathID"] else None
            if mo is not None:
                mk = A.tt(mo)
                M = G.world_go(mk["m_GameObject"]["m_PathID"])
                markers["hazardRespawns"].append({"name": name, "path": G.path(go_pid), "box": box_of(go_pid), "once": bool(t["fireOnce"]),
                                                  "at": [r6(M[0, 3]), r6(M[1, 3])], "faceRight": bool(mk["respawnFacingRight"])})
        if "TransitionPoint" in cn:
            e = go_info(go_pid)
            e["box"] = box_of(go_pid)
            tp = clean(mb_data(go_pid, "TransitionPoint"))
            rm = tp.pop("respawnMarker", None)
            for k in ("atmosSnapshot", "enviroSnapshot", "actorSnapshot", "musicSnapshot", "customFadeFSM"):
                tp.pop(k, None)
            e["params"] = tp
            if rm and rm["m_PathID"]:
                ro = A.resolve(A.main, rm)
                if ro is not None:
                    rgo = A.tt(ro)["m_GameObject"]["m_PathID"]
                    e["respawnMarker"] = go_info(rgo)
            markers["transitions"].append(e)
        if name.startswith("Hollow_Shade Marker") or any("RespawnMarker" in c or "HazardRespawn" in c for c in cn):
            e = go_info(go_pid)
            e["kind"] = "shadeMarker" if name.startswith("Hollow_Shade") else "respawn"
            if "HazardRespawnTrigger" in cn:
                e["box"] = box_of(go_pid)
            markers["spawnCandidates"].append(e)
        if name == "Battle Scene":
            markers["battleScene"] = go_info(go_pid)
        if name.startswith("Battle Gate"):
            e = go_info(go_pid)
            e["box"] = box_of(go_pid)
            ts = mb_data(go_pid, "tk2dSprite")
            an = mb_data(go_pid, "tk2dSpriteAnimator")
            if ts:
                co = A.resolve(A.main, ts["collection"])
                e["tk2d"] = {"collection": A.tt(co).get("spriteCollectionName") if co else None,
                             "spriteId": ts["_spriteId"],
                             "spriteName": A.tt(co)["spriteDefinitions"][ts["_spriteId"]]["name"] if co else None}
            if an:
                lo = A.resolve(A.main, an["library"])
                if lo is not None:
                    lib = A.tt(lo)
                    e["animator"] = {"library": lib.get("m_Name"), "libraryFile": os.path.basename(lo.assets_file.name),
                                     "libraryPathID": lo.path_id, "defaultClipId": an["defaultClipId"],
                                     "clips": [c["name"] for c in lib["clips"]],
                                     "playAutomatically": an["playAutomatically"]}
            markers["battleGates"].append(e)
        if name in ("Giant Fly", "Giant Buzzer", "Big Fly", "False Knight New"):
            e = go_info(go_pid)
            e["box"] = box_of(go_pid)
            ts = mb_data(go_pid, "tk2dSprite")
            if ts:
                e["tk2dScale"] = [r6(ts["_scale"]["x"]), r6(ts["_scale"]["y"])]
            hm = mb_data(go_pid, "HealthManager")
            if hm:
                e["hp"] = hm.get("hp")
            markers["boss"] = e
            gruz_root = gruz_root or go_pid
        if "BlurPlane" in cn:
            markers["blurPlanes"].append(go_info(go_pid))
        if name in ("Dream Gate Set Lock", "Terrain Saver", "Area Title Controller", "Roof Collider") or "Hazard" in name:
            markers["other"].append(go_info(go_pid))

    # tilemap
    tilemap = None
    for go_pid in G.go:
        tm = mb_data(go_pid, "tk2dTileMap")
        if tm:
            tdo = A.resolve(A.main, tm["data"])
            td = A.tt(tdo) if tdo else {}
            W, H = tm["width"], tm["height"]
            psx, psy = tm["partitionSizeX"], tm["partitionSizeY"]
            ncx = (W + psx - 1) // psx
            grid_layers = []
            for li, layer in enumerate(tm["layers"]):
                grid = [["." for _ in range(W)] for _ in range(H)]
                chunks = layer["spriteChannel"]["chunks"]
                for ci, ch in enumerate(chunks):
                    ids = ch["spriteIds"]
                    if not ids:
                        continue
                    cxi, cyi = ci % ncx, ci // ncx
                    for k, sid in enumerate(ids):
                        lx, ly = k % psx, k // psx
                        X, Y = cxi * psx + lx, cyi * psy + ly
                        if X < W and Y < H and sid >= 0:
                            grid[Y][X] = "#"
                grid_layers.append(["".join(r) for r in reversed(grid)])  # top row first
            M = G.world_go(go_pid)
            tilemap = {"path": G.path(go_pid), "width": W, "height": H, "partitionSize": [psx, psy],
                       "origin": [r6(M[0, 3]), r6(M[1, 3])],
                       "tileSize": [r6(td["tileSize"]["x"]), r6(td["tileSize"]["y"])] if td.get("tileSize") else None,
                       "tileOrigin": [r6(td["tileOrigin"]["x"]), r6(td["tileOrigin"]["y"])] if td.get("tileOrigin") else None,
                       "layersRowsTopFirst": grid_layers}
            tile_src = {"tm": tm, "go": go_pid}
            break

    smd = None
    for go_pid in G.go:
        smd = mb_data(go_pid, "SceneManager")
        if smd:
            break
    scene_settings = None
    if smd:
        def curve(c):
            return [[r6(k["time"]), r6(k["value"]), r6(k["inSlope"]), r6(k["outSlope"])] for k in c["m_Curve"]]
        col = lambda c: [r6(c["r"]), r6(c["g"]), r6(c["b"]), r6(c["a"])]  # noqa: E731
        scene_settings = {"saturation": r6(smd["saturation"]), "redChannel": curve(smd["redChannel"]),
                          "greenChannel": curve(smd["greenChannel"]), "blueChannel": curve(smd["blueChannel"]),
                          "defaultColor": col(smd["defaultColor"]), "defaultIntensity": r6(smd["defaultIntensity"]),
                          "heroLightColor": col(smd["heroLightColor"]), "darknessLevel": smd["darknessLevel"],
                          "mapZone": smd["mapZone"], "environmentType": smd["environmentType"]}

    # ---- renderers
    FS = FrameStore(A)
    sprites, skipped, meshes = [], {"inactive": 0, "disabled": 0, "noSprite": 0, "particles": 0, "error": 0}, []
    for go_pid, god in G.go.items():
        comps = G.components(go_pid)
        cn = [n for n, _ in comps]
        for rn, ro in comps:
            if rn not in ("SpriteRenderer", "MeshRenderer", "ParticleSystemRenderer"):
                continue
            if rn == "ParticleSystemRenderer":
                skipped["particles"] += 1
                continue
            if not G.active(go_pid):
                skipped["inactive"] += 1
                continue
            rd = A.tt(ro)
            if not rd["m_Enabled"]:
                skipped["disabled"] += 1
                continue
            M = G.world_go(go_pid).copy()
            mats = [material(A.main, m) for m in rd["m_Materials"]]
            slid = rd["m_SortingLayerID"] & 0xFFFFFFFF
            sl_idx, sl_name = sl_by_id.get(slid, (0, "?%d" % slid))
            ent = {"name": god["m_Name"], "path": G.path(go_pid), "layer": god["m_Layer"], "renderer": rn,
                   "sortingLayer": sl_idx, "sortingLayerName": sl_name, "sortingLayerId": slid,
                   "order": rd["m_SortingOrder"], "material": mats[0] if mats else None}
            try:
                if rn == "SpriteRenderer":
                    so = A.resolve(A.main, rd["m_Sprite"])
                    if so is None:
                        skipped["noSprite"] += 1
                        continue
                    fi = FS.unity_sprite(so)
                    color = rd["m_Color"]
                    flip = (rd["m_FlipX"], rd["m_FlipY"])
                    tint = [r6(color["r"]), r6(color["g"]), r6(color["b"]), r6(color["a"])]
                    if rd.get("m_DrawMode"):
                        ent["drawMode"] = rd["m_DrawMode"]
                        ent["size"] = [r6(rd["m_Size"]["x"]), r6(rd["m_Size"]["y"])]
                else:
                    ts = mb_data(go_pid, "tk2dSprite")
                    if ts is None:
                        mi = go_info(go_pid)
                        mi["materials"] = mats
                        meshes.append(mi)
                        continue
                    co = A.resolve(A.main, ts["collection"])
                    if co is None:
                        skipped["noSprite"] += 1
                        continue
                    fi = FS.tk2d(co, ts["_spriteId"])
                    color = ts["_color"]
                    tint = [r6(color["r"]), r6(color["g"]), r6(color["b"]), r6(color["a"])]
                    M = M @ np.diag([ts["_scale"]["x"], ts["_scale"]["y"], ts["_scale"]["z"], 1.0])
                    flip = (False, False)
                    ent["tk2dScale"] = [r6(ts["_scale"]["x"]), r6(ts["_scale"]["y"])]
            except Exception as e:  # noqa: BLE001
                print("  !", G.path(go_pid), rn, repr(e))
                skipped["error"] += 1
                continue
            rot, sx, sy = decompose2(M)
            Mf = M @ np.diag([-1.0 if flip[0] else 1.0, -1.0 if flip[1] else 1.0, 1.0, 1.0])
            animated = [n for n in cn if n in ("tk2dSpriteAnimator", "Animator", "Animation")]
            ent.update({"f": fi, "x": r6(M[0, 3]), "y": r6(M[1, 3]), "z": r6(M[2, 3]), "rot": r6(rot),
                        "sx": r6(sx), "sy": r6(sy), "flipX": bool(flip[0]), "flipY": bool(flip[1]),
                        "m": aff2(Mf), "color": tint})
            if animated:
                ent["animated"] = animated
            if gruz_root and G.under(go_pid, gruz_root):
                ent["boss"] = True
            others = [n for n in cn if n not in ("Transform", "SpriteRenderer", "MeshRenderer", "MeshFilter", "tk2dSprite")]
            if others:
                ent["components"] = others
            sprites.append(ent)
    # tk2dTileMap chunk meshes: every solid tile is a quad textured with the collection's tile sprite (in HK a
    # plain black tile). Bake each tile layer into one sprite frame (TILE_PPU px per tile) so it draws like a sprite.
    if tilemap:
        tm = tile_src["tm"]
        rdo = A.resolve(A.main, tm["renderData"])
        chunk_rd, rz = None, 0.0
        if rdo is not None:
            rgo = A.tt(rdo)["m_GameObject"]["m_PathID"] if rdo.type.name in ("Transform",) else rdo.path_id
            rz = float(G.world_go(rgo)[2, 3])
            for g2 in G.go:
                if G.go[g2]["m_Name"].startswith("Chunk") and G.under(g2, rgo):
                    for n2, o2 in G.components(g2):
                        if n2 == "MeshRenderer":
                            chunk_rd = A.tt(o2)
                            rz = float(G.world_go(g2)[2, 3])
                    if chunk_rd:
                        break
        tcol = [0.0, 0.0, 0.0, 1.0]
        co = A.resolve(A.main, tm["spriteCollection"])
        if co is not None:
            ti = FS.frames[FS.tk2d(co, 0)]["img"]
            arr = np.asarray(ti.convert("RGBA"), np.float32) / 255.0
            al = arr[..., 3].mean()
            rgb = (arr[..., :3] * arr[..., 3:4]).sum((0, 1)) / max(1e-6, arr[..., 3].sum())
            tcol = [r6(rgb[0]), r6(rgb[1]), r6(rgb[2]), r6(al)]
            FS.frames.pop()
            FS.index = {k: v for k, v in FS.index.items() if v < len(FS.frames)}
        TILE_PPU = 8
        for li, rows in enumerate(tilemap["layersRowsTopFirst"]):
            Wt, Ht = tilemap["width"], tilemap["height"]
            mask = np.zeros((Ht * TILE_PPU, Wt * TILE_PPU, 4), np.uint8)
            for y, row in enumerate(rows):
                for x, ch in enumerate(row):
                    if ch == "#":
                        mask[y * TILE_PPU:(y + 1) * TILE_PPU, x * TILE_PPU:(x + 1) * TILE_PPU] = 255
            img = Image.fromarray(mask, "RGBA")
            fi = FS.add(("tiles", li), img, 0.0, float(Ht), TILE_PPU, f"tilemap layer {li}")
            slid = (chunk_rd or {}).get("m_SortingLayerID", 0) & 0xFFFFFFFF
            sl_idx, sl_name = sl_by_id.get(slid, (0, "Default"))
            ox_, oy_ = tilemap["origin"]
            sprites.append({"name": f"TileMap layer {li}", "path": tilemap["path"], "layer": 8, "renderer": "tk2dTileMap",
                            "sortingLayer": sl_idx, "sortingLayerName": sl_name, "sortingLayerId": slid,
                            "order": (chunk_rd or {}).get("m_SortingOrder", 0),
                            "material": material(A.main, chunk_rd["m_Materials"][0]) if chunk_rd and chunk_rd["m_Materials"] else None,
                            "f": fi, "x": ox_, "y": oy_, "z": r6(rz), "rot": 0.0, "sx": 1.0, "sy": 1.0,
                            "flipX": False, "flipY": False, "m": [1.0, 0.0, 0.0, 1.0, ox_, oy_], "color": tcol,
                            "tiles": True})
        tilemap["tileColor"] = tcol
    print(f"sprites: {len(sprites)}, frames: {len(FS.frames)}, skipped {skipped}, meshes {len(meshes)}")

    # draw order: sorting layer, order, then far-to-near (z desc)
    for i, s in enumerate(sprites):
        s["id"] = i
    sheet_names, frames = FS.pack(args.out)

    # bounds
    if tilemap:
        bounds = {"x": tilemap["origin"][0], "y": tilemap["origin"][1], "w": tilemap["width"], "h": tilemap["height"]}
    else:
        bounds = None

    sl_used = {}
    for s in sprites:
        sl_used.setdefault(s["sortingLayerName"], 0)
        sl_used[s["sortingLayerName"]] += 1
    shader_counts = {}
    for s in sprites:
        sh = materials[s["material"]]["shader"] if s["material"] is not None else None
        shader_counts[str(sh)] = shader_counts.get(str(sh), 0) + 1

    out = {
        "scene": scene_name, "level": args.level,
        "units": "Unity world units, +y up. Camera: perspective FOV 24 deg vertical, z = -38.1; gameplay plane z = 0.",
        "bounds": bounds,
        "camera": {"z": CAM_Z, "fovY": FOV_Y},
        "sceneSettings": scene_settings,
        "sortingLayers": [{"index": i, **s} for i, s in enumerate(gs["sortingLayers"])],
        "layerNames": layer_names,
        "heroCollisionLayers": [i for i in range(32) if hero_mask >> i & 1],
        "tilemap": tilemap,
        "colliders": colliders,
        "triggers": triggers,
        "markers": markers,
        "materials": materials,
        "sheets": sheet_names,
        "frames": frames,
        "sprites": sprites,
        "meshRenderers": meshes,
        "stats": {"skippedRenderers": skipped, "sortingLayersUsed": sl_used, "shaders": shader_counts},
    }
    with open(os.path.join(args.out, "scene.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", os.path.join(args.out, "scene.json"))
    print("sorting layers used", sl_used)
    print("shaders", shader_counts)

    if not args.no_preview:
        import scene_preview
        scene_preview.render_all(args.out, out, FS, args.preview_ppu, args.cam)


if __name__ == "__main__":
    main()
