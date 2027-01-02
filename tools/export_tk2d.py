"""Export a tk2dSpriteAnimation library (all clips + every referenced sprite) to packed PNG sheets + JSON.

usage: python export_tk2d.py <assets file> <library pathID> <out dir> [--clips "Idle,Run,..."]

Output JSON (anim.json):
  { ppu, sheets: ["sheet0.png", ...],
    frames: [{s, x, y, w, h, ox, oy, b?}], # sheet index, pixel rect, local-space top-left (units), canvas blend
                                          # mode of the sprite's material (absent: normal alpha blending)
    clips: {name: {fps, loopStart, wrapMode, frames: [frameIdx...], events: {frameIdx: info}}} }
Frames are stored upright (tk2d "flipped" atlas rotation undone). Local space: +x right, +y up,
origin = GameObject pivot, unscaled (apply the transform / tk2dSprite scale at draw time).
"""
import json
import os
import sys

from PIL import Image

import hkassets

WRAP = ["Loop", "LoopSection", "Once", "PingPong", "RandomFrame", "RandomLoop", "Single"]
SHEET_W = 2048
PAD = 1


def affine_from(p, q):
    """Solve uv = A @ [x, y, 1] from three point pairs."""
    (x0, y0), (x1, y1), (x2, y2) = p
    det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    rows = []
    for k in range(2):
        u0, u1, u2 = q[0][k], q[1][k], q[2][k]
        a = ((u1 - u0) * (y2 - y0) - (u2 - u0) * (y1 - y0)) / det
        b = ((x1 - x0) * (u2 - u0) - (x2 - x0) * (u1 - u0)) / det
        c = u0 - a * x0 - b * y0
        rows.append((a, b, c))
    return rows


def blend_mode(asset_file, material_ref):
    """Canvas blend mode of a sprite definition's material (UI/BlendModes/Screen, …/LinearDodge, additive)."""
    def deref(af, ref):
        if ref["m_FileID"]:
            path = os.path.basename(af.externals[ref["m_FileID"] - 1].path)
            env = hkassets.load(path)
            af = next(f for f in env.files.values() if hasattr(f, "objects"))
        return af, af.objects[ref["m_PathID"]].read_typetree(check_read=False)

    if not material_ref["m_PathID"]:
        return None
    af, mat = deref(asset_file, material_ref)
    if not mat["m_Shader"]["m_PathID"]:
        return None
    try:
        shader = deref(af, mat["m_Shader"])[1]["m_ParsedForm"]["m_Name"]
    except (KeyError, FileNotFoundError):  # a built-in shader: alpha blended
        return None
    if "Screen" in shader:
        return "screen"
    return "lighter" if "LinearDodge" in shader or "Additive" in shader else None


def render_sprite(sdef, atlas):
    pos = [(v["x"], v["y"]) for v in sdef["positions"]]
    uvs = [(v["x"], v["y"]) for v in sdef["uvs"]]
    texel = sdef["texelSize"]["x"] or (1 / 64)
    xs = [p[0] for p in pos]
    ys = [p[1] for p in pos]
    min_x, max_y = min(xs), max(ys)
    w = max(1, round((max(xs) - min_x) / texel))
    h = max(1, round((max(ys) - min(ys)) / texel))
    W, H = atlas.size
    (ua, ub, uc), (va, vb, vc) = affine_from(pos[:3], uvs[:3])
    # output pixel (ox, oy) -> local x = min_x + ox*texel, y = max_y - oy*texel
    # atlas px = u*W, atlas py = (1 - v)*H   (PIL rows top-down)
    a = ua * texel * W
    b = -ub * texel * W
    c = (ua * min_x + ub * max_y + uc) * W
    d = -va * texel * H
    e = vb * texel * H
    f = (1 - (va * min_x + vb * max_y + vc)) * H
    img = atlas.transform((w, h), Image.AFFINE, (a, b, c, d, e, f), resample=Image.NEAREST)
    return img, min_x, max_y, texel


def main():
    fname, lib_id, out_dir = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    only = None
    if "--clips" in sys.argv:
        only = set(sys.argv[sys.argv.index("--clips") + 1].split(","))
    os.makedirs(out_dir, exist_ok=True)

    env = hkassets.load(fname)
    objs = {o.path_id: o for o in env.objects}
    lib = objs[lib_id].read_typetree(check_read=False)

    collections = {}
    atlases = {}
    blends = {}
    asset_file = objs[lib_id].assets_file

    def open_ref(af, ref):
        """The serialized file and object a PPtr of `af` points at (another file: the nibblers' sprites)."""
        if ref["m_FileID"]:
            ext = os.path.basename(af.externals[ref["m_FileID"] - 1].path)
            af = next(f for f in hkassets.load(ext).files.values() if hasattr(f, "objects"))
        return af, af.objects[ref["m_PathID"]]

    files = {}  # collection key -> its serialized file

    def collection(pid):
        if pid not in collections:
            af, obj = open_ref(asset_file, {"m_FileID": pid[0], "m_PathID": pid[1]})
            files[pid] = af
            col = obj.read_typetree(check_read=False)
            collections[pid] = col
            print(f"collection {col.get('spriteCollectionName')} #{pid[1]}: {len(col['spriteDefinitions'])} sprites, "
                  f"premultiplied={col.get('premultipliedAlpha')}")
        return collections[pid]

    def atlas(col_id, material_id):
        key = (col_id, material_id)
        if key not in atlases:
            col = collection(col_id)
            tex_ref = col["textures"][material_id]
            tex = open_ref(files[col_id], tex_ref)[1].read()
            img = tex.image.convert("RGBA")
            if collections[col_id].get("premultipliedAlpha"):
                px = img.load()
                for yy in range(img.height):
                    for xx in range(img.width):
                        r, g, b_, a_ = px[xx, yy]
                        if 0 < a_ < 255:
                            px[xx, yy] = (min(255, r * 255 // a_), min(255, g * 255 // a_), min(255, b_ * 255 // a_), a_)
            atlases[key] = img
            print(f"  atlas {tex.m_Name} {img.size}")
        return atlases[key]

    frame_index = {}
    rendered = []
    clips_out = {}
    for clip in lib["clips"]:
        name = clip["name"]
        if not name or (only and name not in only):
            continue
        idxs = []
        events = {}
        for i, fr in enumerate(clip["frames"]):
            sc = fr["spriteCollection"]
            cid = (sc["m_FileID"], sc["m_PathID"])
            key = (cid, fr["spriteId"])
            if key not in frame_index:
                col = collection(cid)
                sdef = col["spriteDefinitions"][fr["spriteId"]]
                img, ox, oy, texel = render_sprite(sdef, atlas(cid, sdef["materialId"]))
                mat = sdef["material"]
                mk = (cid[0], mat["m_FileID"], mat["m_PathID"])
                if mk not in blends:
                    blends[mk] = blend_mode(files[cid], mat)
                frame_index[key] = len(rendered)
                rendered.append({"img": img, "ox": ox, "oy": oy, "texel": texel, "name": sdef["name"], "blend": blends[mk]})
            idxs.append(frame_index[key])
            if fr["triggerEvent"]:
                events[i] = fr["eventInfo"]
        clips_out[name] = {"fps": clip["fps"], "loopStart": clip["loopStart"], "wrapMode": WRAP[clip["wrapMode"]],
                           "frames": idxs, **({"events": events} if events else {})}

    # shelf pack, tallest first
    order = sorted(range(len(rendered)), key=lambda i: -rendered[i]["img"].height)
    sheets, placements = [], {}
    x = y = shelf_h = 0
    sheet_idx = 0
    for i in order:
        img = rendered[i]["img"]
        if x + img.width + PAD > SHEET_W:
            x, y, shelf_h = 0, y + shelf_h + PAD, 0
        if y + img.height > SHEET_W:
            sheets.append(y + shelf_h)
            sheet_idx, x, y, shelf_h = sheet_idx + 1, 0, 0, 0
        placements[i] = (sheet_idx, x, y)
        x += img.width + PAD
        shelf_h = max(shelf_h, img.height)
    sheets.append(y + shelf_h)

    images = [Image.new("RGBA", (SHEET_W, max(1, hgt)), (0, 0, 0, 0)) for hgt in sheets]
    frames_out = []
    for i, r in enumerate(rendered):
        s, px, py = placements[i]
        images[s].paste(r["img"], (px, py))
        frames_out.append({"s": s, "x": px, "y": py, "w": r["img"].width, "h": r["img"].height,
                           "ox": round(r["ox"], 6), "oy": round(r["oy"], 6), "n": r["name"],
                           **({"b": r["blend"]} if r["blend"] else {})})
    sheet_names = []
    for s, im in enumerate(images):
        n = f"sheet{s}.png"
        im.save(os.path.join(out_dir, n), optimize=True)
        sheet_names.append(n)
    ppu = round(1 / rendered[0]["texel"]) if rendered else 64
    with open(os.path.join(out_dir, "anim.json"), "w") as f:
        json.dump({"ppu": ppu, "sheets": sheet_names, "frames": frames_out, "clips": clips_out}, f, separators=(",", ":"))
    print(f"{len(clips_out)} clips, {len(frames_out)} frames, {len(sheet_names)} sheets -> {out_dir}")


if __name__ == "__main__":
    main()
