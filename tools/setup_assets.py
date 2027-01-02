"""Extract everything the simulator needs from the local Hollow Knight install, in one go.

usage: .venv/bin/python tools/setup_assets.py [--only STEP[,STEP...]] [--jobs N] [--list]

Writes public/extracted/ (git-ignored). Needs reference/decompiled/ (see tools/setup.sh, which prepares the whole
toolchain and then runs this). Each step is one invocation of an exporter in this folder; steps of a stage run in
parallel, stages run in order (particles and audio read the FSM dumps, the icon map reads the UI export).
"""
import argparse
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import hkassets
from export_boss import GODHOME

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join("..", "public", "extracted")
FSM = os.path.join(OUT, "fsm")

# (name, assets file, tk2d library pathID, output folder, extra args)
TK2D = [
    ("knight", "resources.assets", 20600, "knight", []),
    ("spells", "resources.assets", 23263, "spells", []),
    ("shade", "resources.assets", 22801, "knight_shade", []),
    ("hit_fx", "resources.assets", 21298, "effects/hit", []),
    ("giant_fly", "sharedassets32.assets", 765, "enemies/giant_fly", []),
    ("fly", "sharedassets40.assets", 208, "enemies/fly", []),
    ("gates", "sharedassets9.assets", 197, "props/gates", []),
    ("false_knight", "sharedassets47.assets", 9, "enemies/false_knight", []),
    ("shockwave", "sharedassets32.assets", 745, "enemies/false_knight/shockwave", ["--clips", "Shockwave Spurt"]),
    ("zombie_barger", "sharedassets40.assets", 198, "enemies/zombie_barger", []),
    ("zombie_hornhead", "sharedassets40.assets", 192, "enemies/zombie_hornhead", []),
    ("zombie_runner", "sharedassets37.assets", 149, "enemies/zombie_runner", []),
    # charm effects (src/hero/charms.ts) and the Dream Nail's hit
    ("charm_blocker", "resources.assets", 21758, "charms/blocker", []),
    ("charm_beam", "resources.assets", 23820, "charms/beam", []),
    ("charm_fluke", "resources.assets", 22563, "charms/fluke", []),
    ("charm_splat", "resources.assets", 20637, "charms/splat", []),
    ("charm_shield", "resources.assets", 25828, "charms/shield", []),
    ("charm_weaverling", "resources.assets", 25661, "charms/weaverling", []),
    ("charm_hatchling", "resources.assets", 21691, "charms/hatchling", []),
    ("charm_getter", "resources.assets", 22564, "charms/getter", []),  # Gathering Swarm's bug
    ("dream_impact", "resources.assets", 24071, "effects/dream_impact", []),
    # libraries used by the effect prefabs (export_fx.py)
    ("fireball", "resources.assets", 23262, "effects/fireball", []),
    ("dust", "resources.assets", 23373, "effects/dust", ["--clips", "Jump Puff,Dash Puff,Wall Puff"]),
    ("focus", "resources.assets", 23737, "effects/focus", ["--clips", "Focus Effect,Focus Effect End,Burst Effect"]),
    ("geo_get", "resources.assets", 23266, "effects/geo_get", ["--clips", "Get"]),
]
COLLIDERS = ("giant_fly", "false_knight", "zombie_barger", "zombie_hornhead", "zombie_runner")

SCENES = [("level40", "Crossroads_04"), ("level46", "Crossroads_10"), ("level48", "Crossroads_10_boss"),
          ("level132", "Fungus1_04"), ("level133", "Fungus1_04_boss"), ("level45", "Crossroads_09"),
          ("level179", "Fungus2_15"), ("level180", "Fungus2_15_boss"),
          ("level156", "Fungus1_29"), ("level101", "Ruins1_24"), ("level102", "Ruins1_24_boss"),
          ("level354", "Waterways_05"), ("level355", "Waterways_05_boss"),
          # src/bosses/roster.ts
          ("level148", "Fungus1_20_v02"), ("level109", "Ruins1_31b"), ("level260", "Mines_18"),
          ("level261", "Mines_18_boss"), ("level271", "Mines_32"), ("level343", "Abyss_19"),
          ("level397", "Dream_03_Infected_Knight"), ("level124", "Ruins2_11"), ("level126", "Ruins2_11_boss"),
          ("level113", "Ruins2_03"), ("level115", "Ruins2_03_boss"), ("level228", "Fungus3_archive_02"),
          ("level229", "Fungus3_archive_02_boss"), ("level290", "Deepnest_32"), ("level487", "GG_Nosk_Hornet"),
          ("level208", "Fungus3_23"), ("level209", "Fungus3_23_boss"), ("level324", "Deepnest_East_Hornet"),
          ("level325", "Deepnest_East_Hornet_boss"), ("level360", "Waterways_12"), ("level361", "Waterways_12_boss"),
          ("level441", "GG_God_Tamer"), ("level456", "GG_Oblobbles"), ("level389", "Hive_05"),
          ("level409", "Room_Final_Boss_Core"), ("level407", "Dream_Final_Boss"), ("level395", "Dream_01_False_Knight"),
          ("level396", "Dream_02_Mage_Lord"), ("level398", "Dream_04_White_Defender"), ("level399", "Dream_Mighty_Zote"),
          ("level391", "Grimm_Main_Tent"), ("level392", "Grimm_Main_Tent_boss"), ("level393", "Grimm_Nightmare"),
          ("level237", "RestingGrounds_02"), ("level238", "RestingGrounds_02_boss"), ("level231", "Cliffs_02"),
          ("level232", "Cliffs_02_boss"), ("level194", "Fungus2_32"), ("level220", "Fungus3_40"),
          ("level221", "Fungus3_40_boss"), ("level161", "Fungus1_35"), ("level314", "Deepnest_East_10"),
          ("level298", "Deepnest_40"), ("level457", "GG_Painter"), ("level454", "GG_Nailmasters"),
          ("level460", "GG_Sly"), ("level447", "GG_Hollow_Knight"), ("level459", "GG_Radiance"),
          ("level486", "GG_Mantis_Lords_V"),
          *((f"level{lv}", scene) for rooms in GODHOME.values() for lv, scene in rooms)]

# fights built from their scene objects (export_boss.py, src/bosses/kit.ts)
BOSSES = ("hornet", "mawlek", "mantis_lords", "moss_charger", "soul_master", "dung_defender",
          "vengefly_king", "soul_warrior", "crystal_guardian", "enraged_guardian", "broken_vessel", "lost_kin",
          "collector", "watcher_knights", "uumuu", "nosk", "winged_nosk", "traitor_lord", "hornet_sentinel",
          "flukemarm", "god_tamer", "oblobbles", "hive_knight", "hollow_knight", "radiance", "failed_champion",
          "soul_tyrant", "white_defender", "grey_prince", "grimm", "nightmare_king", "xero", "gorb", "elder_hu",
          "marmu", "no_eyes", "markoth", "galien", "sheo", "nailmasters", "sly", "pure_vessel", "absolute_radiance",
          "sisters",
          *(f"gg_{b}{v}" for b, rooms in GODHOME.items() for _, v in zip(rooms, ("", "_v"))))

# False Knight's props: Unity sprites of his room (sharedassets46), fight (sharedassets48) and the stun effect
FK_PROPS = (
    [f"sharedassets48.assets:{i}" for i in (46, 47, 48, 49, 50, 51, 52, 53, 55, 56, 57)]
    + [f"sharedassets46.assets:{i}" for i in (24, 28, 29, 30, 34, 35, 36)]
    + [f"resources.assets:{i}" for i in (2248, 1436, 2156, 1840, 2163, 3523, 3309)]
)

# FSM dumps per fight: (assets file, GameObject name or pathID, whole subtree?)
FSM_GROUPS = {
    "gruz": [
        ("level40", "Giant Fly", False), ("level40", "Snore", False), ("level40", "Battle Range", False),
        ("level40", "Battle Scene", False), ("level40", "Battle Gate", False), ("level40", "Battle Gate 1", False),
        ("level40", "Fly Spawn", True),
        ("sharedassets40.assets", 90, False), ("sharedassets40.assets", 74, False),
    ],
    "false_knight": [
        ("level48", "Battle Scene", True),
        ("level46", "FK Saver", True), ("level46", "Fk Break Wall", True),
        ("level46", "Battle Gate", False), ("level46", "Battle Gate 2", False), ("level46", "Battle Gate 2 (1)", False),
        ("level46", "Battle Gate 3", False),
        ("sharedassets48.assets", 59, False), ("sharedassets48.assets", 61, False), ("sharedassets48.assets", 63, False),
        ("sharedassets48.assets", 67, False), ("sharedassets48.assets", 68, False), ("resources.assets", 4091, False),
    ],
}

# Clips the TypeScript plays by name (components, not FSMs). The FSMs' own clips are read from their dumps.
# (1267 is the Hero Death FSM's hero_damage; another clip of that name belongs to the Hollow Shade)
KNIGHT_AUDIO = ("resources.assets", [
    "hero_shade_dash_1", "hero_shade_dash_2", "resources.assets:1266", "resources.assets:1158",  # shade dash charge pt 1, 2
    "resources.assets:1271",  # focus_ready
    "focus_health_charging", "focus_health_heal", "hero_quake_spell_prepare",
    "hero_quake_spell_dash", "hero_quake_spell_impact", "hero_void_quake_impact", "hero_scream_spell",
    "hero_void_scream_spell", "hero_dash", "sword_2", "sword_3", "sword_4", "sword_hit_reject",
    "hero_run_footsteps_stone", "hero_walk_footsteps_stone", "hero_fury_charm_loop", "hero_fury_charm_burst",
    "hero_mantis_claw", "hero_damage_less_harsh", "resources.assets:1267", "hero_death_extra_details", "hero_death_v2", "hero_wall_jump", "hero_wall_slide",
    "hero_land_soft", "hero_land_hard mono test", "hero_wings", "hero_jump", "hero_falling", "hero_fireball",
    "hero_nail_art_charge_initiate", "hero_nail_art_charge_loop", "hero_nail_art_charge_complete",
    "hero_nail_art_great_slash", "hero_nail_art_cyclone_slash_long",
    "hero_blocker_charm_block", "enemy_damage", "enemy_death_sword",
    # Crystal Heart, Dream Nail
    "hero_super_dash_ready", "hero_super_dash_burst", "hero_super_dash_air_brake", "hero_super_dash_impact_wall",
    "resources.assets:1151", "resources.assets:1345",  # AtmosCue "Cave": cave_wind_loop, cave_noises
    "crystal_break_1", "crystal_break_2", "resources.assets:1183", "resources.assets:1289",
    "hero_dream_nail_short_charge", "hero_dream_nail_slash_only",
    # charms
    "blocker_close", "blocker_open", "hero_thorn_counter", "hero_butterfly_blade", "hero_shroom_charm_poof",
    "hero_dung_emit_loop", "carefree_melody_metallic", "enemy_damage_over_time", "resources.assets:1157",
    "hatcher_give_birth", "dung_hatchling_emerge", "hatchling_fly_loop_1", "hatchling_fly_loop_2",
    "hatchling_fly_loop_3", "hatchling_fly_loop_4", "hatchling_charge", "hatchling_explode", "dung_hatchling_explode",
    "explosion_4_wet", "explosion_4_wet_original", "dung_hatchling_sleep_plop_1", "dung_hatchling_sleep_plop_2",
    "Flukeman_aggressive_loop", *[f"hero_fluke_bounce_{i}" for i in range(1, 13)], "hero_fluke_cast",
    *[f"spider_buddy_{k}" for k in ("sword_1", "sword_2", "sword_3", "sword_4", "jump_1", "jump_2", "jump_3",
                                    "loop_1", "loop_2", "loop_3")],
    "dreamshield_loop", "dreamshield_attack", "dream_damage", "soul_pickup_1", "bounce_shroom",
    "geo_small_collect_1", "geo_small_collect_2", "geo_hit_ground_1", "geo_hit_ground_2",
])
FIGHT_AUDIO = {
    "gruz": ("sharedassets40.assets", [
        "S18 Enemy Battle-02 LOOP", "Boss Defeat", "big_fly_snore_loop", "sharedassets19.assets:S19 Crossroads Main",
        "sharedassets33.assets:fly_flying", "resources.assets:enemy_damage", "resources.assets:enemy_death_sword",
        *[f"sharedassets6.assets:{n}" for n in (166, 152, 117)],  # splat_01, Splat_02, Splat_03 (a dead fly bursting)
    ]),
    "false_knight": ("sharedassets48.assets", [
        "Boss Battle 1", "sharedassets40.assets:Boss Defeat", "sharedassets19.assets:S19 Optional Drone",
        "sharedassets46.assets:false_knight_damage_armour", "sharedassets32.assets:zombie_five_footstep",
        "resources.assets:boss_stun", "resources.assets:sword_hit_reject", "resources.assets:enemy_damage",
        "resources.assets:enemy_death_sword",
    ]),
}


def run(name, *args):
    t = time.time()
    p = hkassets.run_exporter(args, HERE)
    # exporters report missing clips and the like as "! ..." lines without failing
    notes = [ln for ln in (p.stdout + p.stderr).splitlines() if ln.startswith(("!", "FAIL", "  !"))]
    ok = p.returncode == 0 and not notes
    print(f"{'ok  ' if ok else 'FAIL'} {name} ({time.time() - t:.1f}s)", flush=True)
    if not ok:
        print("     " + "\n     ".join(notes or (p.stdout + p.stderr).strip().splitlines()[-12:]), flush=True)
    return ok


def fsm_dump(group):
    import dump_fsm
    t = time.time()
    out = os.path.join(FSM, group)
    n = 0
    for f, target, subtree in FSM_GROUPS[group]:
        n += len(dump_fsm.dump(f, target, out=out, all_in_subtree=subtree, verbose=False))
    bad = dict(dump_fsm._ctx["decoder"].undecoded)
    print(f"{'FAIL' if bad else 'ok  '} fsm:{group} {n} FSMs ({time.time() - t:.1f}s) {bad or ''}", flush=True)
    return not bad


def fsm_clips(group):
    """Every AudioClip a fight's FSMs reference, as export_audio.py specs."""
    pat = re.compile(r'"file":\s*"([^"]+)",\s*"pathID":\s*(\d+),\s*"type":\s*"AudioClip"')
    out = set()
    d = os.path.join(HERE, FSM, group)
    for fn in os.listdir(d):
        with open(os.path.join(d, fn), encoding="utf-8") as f:
            out |= {f"{a}:{b}" for a, b in pat.findall(f.read())}
    return sorted(out)


def small_effects():
    """Hit Crack frames ("hit_crack_simple" clip), the Death Wave Infected sprite and the orange splat frames."""
    import export_sprites
    from PIL import Image
    crack = os.path.join(HERE, OUT, "effects", "hit_crack")
    os.makedirs(crack, exist_ok=True)
    frames = [export_sprites.unity_sprite("resources.assets", pid, f"f{i}", crack)[1] for i, pid in enumerate((3504, 2812, 3031))]
    with open(os.path.join(crack, "frames.json"), "w") as f:
        json.dump(frames, f, indent=1)
    # "splat_explode_orange" clip: 7 sprites, SpriteRenderer colour (1, 0.475862, 0) multiplied in
    splat = os.path.join(HERE, OUT, "effects", "splat")
    os.makedirs(splat, exist_ok=True)
    frames = []
    for i, pid in enumerate((2974, 1484, 3737, 2338, 3448, 3734, 2115)):
        frames.append(export_sprites.unity_sprite("resources.assets", pid, f"f{i}", splat)[1])
        path = os.path.join(splat, f"f{i}.png")
        r, g, b, al = Image.open(path).convert("RGBA").split()
        Image.merge("RGBA", (r, g.point(lambda v: round(v * 0.475862)), b.point(lambda v: 0), al)).save(path)
    with open(os.path.join(splat, "frames.json"), "w") as f:
        json.dump(frames, f, indent=1)
    fx = os.path.join(HERE, OUT, "effects")
    with open(os.path.join(fx, "death_wave.json"), "w") as f:
        json.dump(export_sprites.unity_sprite("resources.assets", 2860, "death_wave", fx)[1], f, indent=1)
    print("ok   small_effects", flush=True)
    return True


def stages():
    def out(*p):
        return os.path.join(OUT, *p)
    s1 = {f"tk2d:{n}": (lambda f=f, lib=lib, d=d, x=x, n=n: run(f"tk2d:{n}", "export_tk2d.py", f, lib, out(*d.split("/")), *x))
          for n, f, lib, d, x in TK2D}
    for n, f, lib, d, _ in TK2D:
        if n in COLLIDERS:
            s1[f"colliders:{n}"] = lambda f=f, lib=lib, d=d, n=n: (
                os.makedirs(os.path.join(HERE, out(*d.split("/"))), exist_ok=True)
                or run(f"colliders:{n}", "export_tk2d_colliders.py", f, lib, out(*d.split("/"), "colliders.json")))
    for lv, sc in SCENES:
        s1[f"scene:{sc}"] = lambda lv=lv, sc=sc: run(f"scene:{sc}", "export_scene.py", lv, "--out", out("scenes", sc), "--no-preview")
    s1["ui"] = lambda: run("ui", "export_ui.py")
    s1["title"] = lambda: run("title", "export_area_title.py")
    s1["hero_death"] = lambda: run("hero_death", "export_hero_death.py")
    s1["fk_props"] = lambda: run("fk_props", "export_sprites.py", "--out", out("enemies", "false_knight", "props"), *FK_PROPS)
    s1["charm_art"] = lambda: run("charm_art", "export_charms.py", out("charms"))
    s1["small_effects"] = lambda: run("small_effects", "setup_assets.py", "--internal", "small_effects")
    s1["fx"] = lambda: run("fx", "export_fx.py", out("effects", "fx"))
    s1["mixer"] = lambda: run("mixer", "export_mixer.py")
    for b in BOSSES:
        s1[f"boss:{b}"] = lambda b=b: run(f"boss:{b}", "export_boss.py", b)
    for g in FSM_GROUPS:
        s1[f"fsm:{g}"] = lambda g=g: run(f"fsm:{g}", "setup_assets.py", "--internal", f"fsm:{g}")

    s2 = {
        "icons": lambda: run("icons", "make_icon_map.py"),
        "particles": lambda: run("particles", "export_particles.py"),
        "audio:ui": lambda: run("audio:ui", "export_audio.py", "export", "sharedassets0.assets", "ui_button_confirm",
                                "ui_change_selection", "ui_option_click", "resources.assets:1182", "--out", out("audio", "ui"), "--manifest"),
        "audio:knight": lambda: run("audio:knight", "export_audio.py", "export", KNIGHT_AUDIO[0],
                                    *KNIGHT_AUDIO[1], "--out", out("audio", "knight"), "--manifest"),
    }
    for g, (f, names) in FIGHT_AUDIO.items():
        s2[f"audio:{g}"] = lambda g=g, f=f, names=names: run(f"audio:{g}", "export_audio.py", "export", f, *names, *fsm_clips(g),
                                                            "--out", out("audio", g), "--manifest")
    return [s1, s2]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="comma-separated step names (prefix match, e.g. audio,fsm:gruz)")
    ap.add_argument("--jobs", type=int, default=max(2, min(6, (os.cpu_count() or 4) // 2)))
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--internal", help=argparse.SUPPRESS)
    a = ap.parse_args()
    os.chdir(HERE)
    if a.internal:
        ok = small_effects() if a.internal == "small_effects" else fsm_dump(a.internal.split(":")[1])
        sys.exit(0 if ok else 1)
    only = a.only.split(",") if a.only else None
    bad = []
    for stage in stages():
        steps = {n: fn for n, fn in stage.items() if not only or any(n.startswith(o) for o in only)}
        if a.list:
            print("\n".join(steps))
            continue
        with ThreadPoolExecutor(a.jobs) as ex:
            bad += [n for n, ok in zip(steps, ex.map(lambda fn: fn(), steps.values())) if not ok]
        if bad:
            sys.exit(f"failed: {', '.join(bad)}")


if __name__ == "__main__":
    main()
