"""Export the game's Area Title card (boss / area titles) for the web recreation.

usage: python export_area_title.py [--out ../public/extracted/ui/title]

Source: resources.assets "_GameCameras/HudCamera/Area Title Holder/Area Title" (AreaTitle component, FSM
"Area Title Control"). Writes to OUT:
  title.json                       layout (TextMeshPro objects of Title Small / Title Large: RectTransform
                                   anchored positions, scales, TMP font size / character spacing / alignment),
                                   FadeGroup timings, Area Title Control constants, the TMP font asset
                                   (trajan_bold_tmpro: fontInfo, glyphs, kerning) and its SDF material
  trajan_bold_tmpro_sdf.png        the font asset's Alpha8 SDF atlas (alpha stored as grey, top row first)
  Area Title__Area Title Control.json   the decoded FSM (dump_fsm.py)
Coordinates are HUD-camera units (orthographic size 8.7107, origin = screen centre, +y up); the Area Title
Holder sits at the HudCamera origin.
"""
import argparse
import json
import os

import hkassets
import dump_fsm

RES = "resources.assets"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="../public/extracted/ui/title")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    env = hkassets.load(RES)
    objs = {o.path_id: o for o in env.objects}
    classes = hkassets.script_classes()
    cache = {}

    def rd(pid):
        if pid not in cache:
            cache[pid] = objs[pid].read_typetree(check_read=False)
        return cache[pid]

    def comps(go_pid):
        out = {}
        for c in rd(go_pid)["m_Component"]:
            pid = c["component"]["m_PathID"]
            o = objs.get(pid)
            if not o:
                continue
            if o.type.name == "MonoBehaviour":
                out[classes.get(hkassets.mono_script_ref(o)[1], "?")] = pid
            else:
                out[o.type.name] = pid
        return out

    def transform(go_pid):
        c = comps(go_pid)
        return c.get("RectTransform") or c.get("Transform")

    def children(go_pid):
        t = rd(transform(go_pid))
        return [rd(ch["m_PathID"])["m_GameObject"]["m_PathID"] for ch in t["m_Children"]]

    def name(go_pid):
        return rd(go_pid)["m_Name"]

    # the Area Title root: GameObject "Area Title" with an AreaTitle component under "Area Title Holder"
    root = None
    for o in env.objects:
        if o.type.name == "GameObject" and rd(o.path_id)["m_Name"] == "Area Title" and "AreaTitle" in comps(o.path_id):
            root = o.path_id
            break
    assert root, "Area Title not found"

    def xform(go_pid):
        t = rd(transform(go_pid))
        p, s = t["m_LocalPosition"], t["m_LocalScale"]
        d = {"pos": [p["x"], p["y"]], "scale": [s["x"], s["y"]]}
        if "m_AnchoredPosition" in t:
            # parent is a plain Transform: the RectTransform's position is its anchored position
            ap_ = t["m_AnchoredPosition"]
            d["pos"] = [ap_["x"], ap_["y"]]
            d["sizeDelta"] = [t["m_SizeDelta"]["x"], t["m_SizeDelta"]["y"]]
            d["pivot"] = [t["m_Pivot"]["x"], t["m_Pivot"]["y"]]
        return d

    def tmp_info(go_pid):
        c = comps(go_pid)
        tm = rd(c["TextMeshPro"])
        tc = rd(c["TextContainer"]) if "TextContainer" in c else None
        return {
            **xform(go_pid),
            "fontSize": tm["m_fontSize"], "characterSpacing": tm["m_characterSpacing"],
            "alignment": tm["m_textAlignment"], "fontStyle": tm["m_fontStyle"],
            "enableKerning": bool(tm["m_enableKerning"]), "isOrthographic": bool(tm["m_isOrthographic"]),
            "wordWrapping": bool(tm["m_enableWordWrapping"]), "overflowMode": tm["m_overflowMode"],
            "color": [tm["m_fontColor"][k] for k in "rgba"],
            "margin": [tm["m_margin"][k] for k in "xyzw"],
            "container": tc and {"width": tc["m_rect"]["width"], "height": tc["m_rect"]["height"],
                                 "pivot": [tc["m_pivot"]["x"], tc["m_pivot"]["y"]], "anchor": tc["m_anchorPosition"]},
            "font": tm["m_fontAsset"]["m_PathID"], "material": tm["m_sharedMaterial"]["m_PathID"],
        }

    def fade_group(go_pid):
        f = rd(comps(go_pid)["FadeGroup"])
        return {k: f[k] for k in ("fadeInTime", "fadeOutTime", "fadeOutTimeFast", "isRealtime", "fullAlpha", "downAlpha")}

    layout = {"areaTitle": xform(root), "groups": {}}
    font_pid = mat_pid = None
    for ch in children(root):
        n = name(ch)
        if n.startswith("Title "):
            g = {**xform(ch), "fadeGroup": fade_group(ch), "texts": {}}
            for t in children(ch):
                info = tmp_info(t)
                font_pid, mat_pid = info.pop("font"), info.pop("material")
                g["texts"][name(t).split()[-1].lower()] = info  # main / sub / super
            layout["groups"][n] = g
        else:
            layout.setdefault("fleurs", {})[n] = xform(ch)

    # TMP font asset + material
    fa = rd(font_pid)
    font = {
        "name": fa["m_Name"], "fontInfo": fa["m_fontInfo"],
        "normalStyle": fa["normalStyle"], "normalSpacingOffset": fa["normalSpacingOffset"],
        "boldStyle": fa["boldStyle"], "boldSpacing": fa["boldSpacing"],
        "glyphs": {str(g["id"]): [g["x"], g["y"], g["width"], g["height"], g["xOffset"], g["yOffset"], g["xAdvance"], g["scale"]]
                   for g in fa["m_glyphInfoList"]},
        "glyphFields": ["x", "y", "width", "height", "xOffset", "yOffset", "xAdvance", "scale"],
        "kerning": [[k["AscII_Left"], k["AscII_Right"], k["XadvanceOffset"]] for k in fa["m_kerningInfo"]["kerningPairs"]],
    }
    m = rd(mat_pid)
    sp = m["m_SavedProperties"]
    shader = objs[mat_pid].read().m_Shader.read()
    material = {
        "name": m["m_Name"], "shader": shader.m_ParsedForm.m_Name if getattr(shader, "m_ParsedForm", None) else shader.m_Name,
        "keywords": m.get("m_ValidKeywords") or m.get("m_ShaderKeywords"),
        "floats": {k: v for k, v in sp["m_Floats"]},
        "colors": {k: [v[c] for c in "rgba"] for k, v in sp["m_Colors"]},
    }
    atlas = objs[fa["atlas"]["m_PathID"]].read()
    img = atlas.image  # PIL, top row first
    img.split()[-1].save(os.path.join(args.out, "trajan_bold_tmpro_sdf.png"))

    # Area Title Control FSM (decoded) + the constants the small (boss / visited) title uses
    dump_fsm.dump(RES, root, out=args.out, fsm="Area Title Control", verbose=False)
    with open(os.path.join(args.out, "Area Title__Area Title Control.json"), encoding="utf8") as fh:
        fsm = json.load(fh)
    states = {s["name"]: s for s in fsm["states"]}

    def acts(state, typ):
        return [a["params"] for a in states[state]["actions"] if a["enabled"] and a["type"].endswith(typ)]

    def fval(p):
        return p["value"]

    init = acts("Init", "SetFloatValue")
    pos_small = acts("Set Text Small", "SetPosition")[0]
    control = {
        "smallTitleXPos": next(fval(p["floatValue"]) for p in init if p["floatVariable"]["name"] == "Small Title X Pos"),
        "smallTitleXPosR": next(fval(p["floatValue"]) for p in init if p["floatVariable"]["name"] == "Small Title X Pos R"),
        "smallTitlePos": [fval(pos_small["x"]), fval(pos_small["y"])],
        "smallTitleYNoSub": fval(acts("Super only 2", "SetPosition")[0]["y"]),
        "visitedAppearWait": fval(acts("Visited Appear", "Wait")[0]["time"]),
        "visitedDisappearWait": fval(acts("Visited Disappear", "Wait")[0]["time"]),
        "boundsWidthMax": fval(acts("Bounds Main", "GetMeshRendererBounds")[0]["widthMax"]),
        "_doc": "Visited (boss) path: Pause (next frame) -> Init/Other/Check Sub/Check Super/Visited Check -> "
                "Set Text Small -> Pause Frame (next frame) -> Bounds -> Set Margin [-> Set Margin R] -> "
                "Sub or Super Active? 2 [-> Super only 2] -> Visited Appear (FadeGroupUp, Wait) -> "
                "Visited Disappear (FadeGroupDown, Wait) -> Done (deactivate). All waits/fades on scaled time.",
    }

    out = {
        "_doc": __doc__.strip().splitlines()[0] + " Coordinates: HUD-camera units, origin = screen centre, +y up.",
        "layout": layout, "control": control, "font": font, "material": material,
        "atlas": {"file": "trajan_bold_tmpro_sdf.png", "width": atlas.m_Width, "height": atlas.m_Height},
    }
    with open(os.path.join(args.out, "title.json"), "w", encoding="utf8") as fh:
        json.dump(out, fh, indent=1)
    print("wrote", os.path.join(args.out, "title.json"))


if __name__ == "__main__":
    main()
