"""Preview renders for export_scene.py output (flat z=0 view and perspective camera view)."""
import math
import os

import numpy as np
from PIL import Image, ImageDraw

CAM_Z = -38.1
HALF_FOV = math.radians(12.0)


def blend_mode(shader):
    s = (shader or "").lower()
    if "additive" in s or "add" in s.split("/")[-1] or "dodge" in s:
        return "add"
    if "screen" in s:
        return "screen"
    return "normal"


def sprite_affine(s, fr, to_screen):
    """frame px -> screen px as 2x3 (a b c / d e f), given to_screen(wx, wy) affine (sx, sy, tx, ty)."""
    ppu = fr["ppu"]
    m = s["m"]
    # local = (ox + u/ppu, oy - v/ppu)
    la, lb, lc = 1 / ppu, 0.0, fr["ox"]
    ld, le, lf = 0.0, -1 / ppu, fr["oy"]
    # world = m * local
    wa = m[0] * la + m[2] * ld
    wb = m[0] * lb + m[2] * le
    wc = m[0] * lc + m[2] * lf + m[4]
    wd = m[1] * la + m[3] * ld
    we = m[1] * lb + m[3] * le
    wf = m[1] * lc + m[3] * lf + m[5]
    kx, ky, tx, ty = to_screen
    return (kx * wa, kx * wb, kx * wc + tx, ky * wd, ky * we, ky * wf + ty)


def draw_sprites(canvas, sprites, data, imgs, screen_fn):
    H, W, _ = canvas.shape
    mats = data["materials"]
    for s in sprites:
        fr = data["frames"][s["f"]]
        to_screen = screen_fn(s)
        if to_screen is None:
            continue
        a, b, c, d, e, f = sprite_affine(s, fr, to_screen)
        w, h = fr["w"], fr["h"]
        corners = [(a * u + b * v + c, d * u + e * v + f) for u, v in ((0, 0), (w, 0), (0, h), (w, h))]
        x0 = max(0, int(math.floor(min(p[0] for p in corners))))
        x1 = min(W, int(math.ceil(max(p[0] for p in corners))))
        y0 = max(0, int(math.floor(min(p[1] for p in corners))))
        y1 = min(H, int(math.ceil(max(p[1] for p in corners))))
        if x1 <= x0 or y1 <= y0:
            continue
        det = a * e - b * d
        if abs(det) < 1e-12:
            continue
        # inverse: screen -> frame px
        ia, ib = e / det, -b / det
        id_, ie = -d / det, a / det
        ic = -(ia * c + ib * f)
        if_ = -(id_ * c + ie * f)
        # offset the region origin
        cc = ia * x0 + ib * y0 + ic
        ff = id_ * x0 + ie * y0 + if_
        img = imgs[s["f"]]
        patch = img.transform((x1 - x0, y1 - y0), Image.AFFINE, (ia, ib, cc, id_, ie, ff), resample=Image.BILINEAR)
        arr = np.asarray(patch, dtype=np.float32) / 255.0
        col = s["color"]
        mat = mats[s["material"]] if s.get("material") is not None else None
        mcol = (mat or {}).get("colors", {}).get("_Color") or [1, 1, 1, 1]
        rgb = arr[..., :3] * np.array(col[:3], np.float32) * np.array(mcol[:3], np.float32)
        al = arr[..., 3:4] * col[3] * mcol[3]
        region = canvas[y0:y1, x0:x1]
        mode = blend_mode((mat or {}).get("shader"))
        if mode == "add":
            region += rgb * al
            np.clip(region, 0, 1, out=region)
        elif mode == "screen":
            region[:] = 1 - (1 - region) * (1 - rgb * al)
        else:
            region[:] = region * (1 - al) + rgb * al


def sort_key(s):
    return (s["sortingLayer"], s["order"], -s["z"])


def render_all(out_dir, data, FS, ppu, cam):
    imgs = [f["img"].convert("RGBA") for f in FS.frames]
    sprites = sorted(data["sprites"], key=sort_key)

    # ---------------- flat preview
    b = data["bounds"] or {"x": 0, "y": 0, "w": 100, "h": 40}
    margin = 4
    X0, Y0 = b["x"] - margin, b["y"] - margin
    X1, Y1 = b["x"] + b["w"] + margin, b["y"] + b["h"] + margin
    W, H = int((X1 - X0) * ppu), int((Y1 - Y0) * ppu)
    canvas = np.zeros((H, W, 3), np.float32)
    canvas[:] = (0.05, 0.05, 0.07)
    draw_sprites(canvas, sprites, data, imgs, lambda s: (ppu, -ppu, -X0 * ppu, Y1 * ppu))
    im = Image.fromarray((canvas * 255).clip(0, 255).astype(np.uint8), "RGB")
    dr = ImageDraw.Draw(im)

    def P(x, y):
        return ((x - X0) * ppu, (Y1 - y) * ppu)

    def outline(ent, color, width=2):
        if "points" in ent:
            pts = [P(*p) for p in ent["points"]]
            if ent["type"] == "BoxCollider2D":
                pts.append(pts[0])
            dr.line(pts, fill=color, width=width)
        for path in ent.get("paths", []):
            pts = [P(*p) for p in path] + [P(*path[0])]
            dr.line(pts, fill=color, width=width)
        if "center" in ent:
            cx, cy = P(*ent["center"])
            r = ent["radius"] * ppu
            dr.ellipse((cx - r, cy - r, cx + r, cy + r), outline=color, width=width)

    for c in data["triggers"]:
        if "CameraLockArea" in c["components"]:
            outline(c, (60, 120, 255), 1)
        elif "TransitionPoint" in c["components"]:
            outline(c, (255, 200, 0), 1)
    for c in data["colliders"]:
        outline(c, (0, 255, 0), 2)
    for g in data["markers"]["battleGates"]:
        if g.get("box"):
            x, y, w, h = g["box"]["rect"]
            dr.rectangle([P(x, y + h), P(x + w, y)], outline=(255, 40, 40), width=2)
    bm = data["markers"].get("boss")
    if bm:
        x, y = P(bm["pos"][0], bm["pos"][1])
        dr.ellipse((x - 6, y - 6, x + 6, y + 6), outline=(255, 0, 255), width=3)
    for sc in data["markers"]["spawnCandidates"]:
        x, y = P(sc["pos"][0], sc["pos"][1])
        dr.rectangle((x - 4, y - 4, x + 4, y + 4), outline=(0, 255, 255), width=2)
    # unit grid every 10 units
    for gx in range(int(math.ceil(X0 / 10) * 10), int(X1), 10):
        dr.line([P(gx, Y1), P(gx, Y1 - 0.5)], fill=(255, 255, 255), width=1)
        dr.text(P(gx + 0.1, Y1 - 0.2), str(gx), fill=(255, 255, 255))
    for gy in range(int(math.ceil(Y0 / 5) * 5), int(Y1), 5):
        dr.line([P(X0, gy), P(X0 + 0.5, gy)], fill=(255, 255, 255), width=1)
        dr.text(P(X0 + 0.6, gy + 0.3), str(gy), fill=(255, 255, 255))
    im.save(os.path.join(out_dir, "preview.png"))
    print("wrote preview.png", im.size)

    # ---------------- perspective camera previews
    if cam:
        cx, cy = map(float, cam.split(","))
    else:
        cx, cy = (94.5, 18.0) if data["markers"].get("boss") else (b["x"] + b["w"] / 2, b["y"] + b["h"] / 2)
    render_camera(out_dir, data, sprites, imgs, cx, cy, "preview_camera")
    # also at the fixed camera position of a CameraLockArea that pins the camera (boss arenas)
    for cl in data["markers"]["cameraLocks"]:
        p = cl["params"]
        if p["cameraXMin"] == p["cameraXMax"] and p["cameraYMin"] == p["cameraYMax"] and p["cameraXMin"] > 0:
            render_camera(out_dir, data, sprites, imgs, p["cameraXMin"], p["cameraYMin"], "preview_camera_lock")
            break


def render_camera(out_dir, data, sprites, imgs, cx, cy, name):
    CW, CH = 1600, 900
    fpx = (CH / 2) / math.tan(HALF_FOV)
    canvas = np.zeros((CH, CW, 3), np.float32)

    def cam_fn(s):
        dz = s["z"] - CAM_Z
        if dz < 0.3:
            return None
        k = fpx / dz
        return (k, -k, CW / 2 - cx * k, CH / 2 + cy * k)

    draw_sprites(canvas, sprites, data, imgs, cam_fn)
    im = Image.fromarray((canvas * 255).clip(0, 255).astype(np.uint8), "RGB")
    im.save(os.path.join(out_dir, name + ".png"))
    dr = ImageDraw.Draw(im)
    k0 = fpx / (0 - CAM_Z)

    def Pc(x, y):
        return (CW / 2 + (x - cx) * k0, CH / 2 - (y - cy) * k0)

    for c in data["colliders"]:
        col = (255, 60, 60) if c.get("battleGate") else (0, 255, 0)
        if "points" in c:
            pts = [Pc(*p) for p in c["points"]]
            if c["type"] == "BoxCollider2D":
                pts.append(pts[0])
            dr.line(pts, fill=col, width=2)
        for path in c.get("paths", []):
            dr.line([Pc(*p) for p in path] + [Pc(*path[0])], fill=col, width=2)
    im.save(os.path.join(out_dir, name + "_colliders.png"))
    print("wrote", name, (CW, CH), "center", (cx, cy))
