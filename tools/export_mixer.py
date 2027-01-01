"""Export the game's AudioMixers and the impulse response of its room reverb.

usage: python export_mixer.py [--out ../public/extracted/audio/mixer]

Output:
  mixer.json   {mixers: {name: {groups: {name: {parent, volume, pitch}}, out: [mixer, group] | null, unscaled,
               effects: [{type, group, params}], snapshots: {name: {values, curves}}, start}}}
               `volume`, `pitch` and `params` are indices into a snapshot's `values`; `curves` maps an index to its
               ParameterTransitionType (0 linear, 1 smoothstep, 2 squared, 3 square root, 4/5 brickwall).
  <snapshot>.wav   the wet impulse response of "EnviroEffects" under each snapshot in REVERBS (48 kHz stereo float).
               FMOD sums its input channels to mono, so one stereo response describes it completely. Rendered by FMOD
               itself (tools/fmod_reverb.c loads the installed game's Unity player); needs the macOS build of the game and
               a C compiler. Without them the trainer runs dry.
"""
import argparse
import json
import os
import struct
import subprocess
import sys

import numpy as np
import UnityPy

import hkassets

FILES = ("resources.assets", "sharedassets0.assets")
HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.join(HERE, "..", ".tools")
#: SceneManager.enviroSnapshot of Crossroads_04 and Crossroads_10
REVERBS = ["en Cave"]
RATE = 48000
TAIL_S = 6.0
NONE = 0xFFFFFFFF


def names(buf):
    b = buf.encode("latin1") if isinstance(buf, str) else bytes(ord(c) if isinstance(c, str) else c for c in buf)
    return [x.decode() for x in b.split(b"\0") if x]


def read_mixers():
    trees, groups, snaps = {}, {}, {}
    for f in FILES:
        for o in UnityPy.load(os.path.join(hkassets.DATA_DIR, f)).objects:
            n = o.type.name
            if n == "AudioMixerController":
                trees[(f, o.path_id)] = (o.assets_file, o.read_typetree())
            elif n == "AudioMixerGroupController":
                groups[(f, o.path_id)] = o.read_typetree()
            elif n == "AudioMixerSnapshotController":
                snaps[(f, o.path_id)] = o.read_typetree()["m_Name"]
    out = {}
    for (f, _), (af, t) in trees.items():
        c = t["m_MixerConstant"]
        gn, sn = names(c["groupNameBuffer"]), names(c["snapshotNameBuffer"])
        ref = t["m_OutputGroup"]
        target = None
        if ref["m_PathID"]:
            of = f if ref["m_FileID"] == 0 else os.path.basename(af.externals[ref["m_FileID"] - 1].path)
            g = groups[(of, ref["m_PathID"])]
            target = [trees[(of, g["m_AudioMixer"]["m_PathID"])][1]["m_Name"], g["m_Name"]]
        out[t["m_Name"]] = {
            "out": target,
            "unscaled": t["m_UpdateMode"] == 1,
            "start": snaps[(f, t["m_StartSnapshot"]["m_PathID"])],
            "groups": {gn[i]: {"parent": gn[g["parentConstantIndex"]] if g["parentConstantIndex"] >= 0 else None,
                               "volume": g["volumeIndex"], "pitch": g["pitchIndex"]} for i, g in enumerate(c["groups"])},
            "effects": [{"type": e["type"], "group": gn[e["groupConstantIndex"]], "params": e["parameterIndices"]} for e in c["effects"]],
            "snapshots": {sn[i]: {"values": s["values"], "curves": {str(k): v for k, v in zip(s["transitionIndices"], s["transitionTypes"])}}
                          for i, s in enumerate(c["snapshots"])},
        }
    return out


def unity_player():
    p = os.path.join(hkassets.HK_DIR, "hollow_knight.app", "Contents", "Frameworks", "UnityPlayer.dylib")
    return p if os.path.exists(p) else None


def write_wav(path, data):
    """float32 stereo"""
    b = data.astype("<f4").tobytes()
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 36 + len(b)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 3, 2, RATE, RATE * 8, 8, 32))
        f.write(b"data" + struct.pack("<I", len(b)) + b)


def reverb(exe, player, params, tmp):
    src, dst = os.path.join(tmp, "impulse.wav"), os.path.join(tmp, "reverb.wav")
    # a mono half-scale impulse: FMOD plays a mono clip at 0.7071 in each channel. Not at the very start, where FMOD
    # ramps a new sound up over its first 64 samples
    pcm = np.zeros(4800, "<i2")
    pcm[1000] = 16384
    with open(src, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 36 + pcm.nbytes) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, RATE, RATE * 2, 2, 16))
        f.write(b"data" + struct.pack("<I", pcm.nbytes) + pcm.tobytes())
    blocks = int(TAIL_S * RATE / 1024)
    subprocess.run([exe, player, src, dst, str(blocks), *map(repr, params)], check=True, timeout=60)
    raw = open(dst, "rb").read()
    at = raw.index(b"data") + 8
    x = np.frombuffer(raw[at:at + (len(raw) - at) // 8 * 8], "<f4").reshape(-1, 2).astype(float)
    first = int(np.argmax(np.abs(x).max(1) > 1e-3))  # the dry impulse
    dry = x[first].copy()
    if abs(dry[0] - 0.5 * np.sqrt(0.5)) > 1e-3 or abs(dry[0] - dry[1]) > 1e-6:
        raise RuntimeError(f"unexpected dry level {dry}")
    wet = x[first:] / (dry[0] + dry[1])  # per unit of L + R
    wet[0] = 0
    # cut where less than -90 dB of the energy is left
    left = np.cumsum((wet[::-1] ** 2).sum(1))[::-1]
    return wet[:int(np.argmax(left < left[0] * 1e-9)) or len(wet)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=os.path.join("..", "public", "extracted", "audio", "mixer"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    mixers = read_mixers()
    with open(os.path.join(a.out, "mixer.json"), "w") as f:
        json.dump({"mixers": mixers}, f, indent=1)
    print(f"{len(mixers)} mixers")
    player = unity_player()
    if not player:
        print("note: no macOS Unity player in this install; room reverb not exported")
        return
    tmp = os.path.join(TOOLS, "build")
    os.makedirs(tmp, exist_ok=True)
    exe = os.path.join(tmp, "fmod_reverb")
    try:
        subprocess.run(["cc", "-O1", "-o", exe, os.path.join(HERE, "fmod_reverb.c")], check=True, capture_output=True, timeout=60)
        m = mixers["EnviroEffects"]
        idx = next(e["params"] for e in m["effects"] if e["type"] == 17)
        for s in REVERBS:
            v = m["snapshots"][s]["values"]
            wet = reverb(exe, player, [v[i] for i in idx], tmp)
            write_wav(os.path.join(a.out, s.replace(" ", "_") + ".wav"), wet)
            print(f"{s}: {len(wet) / RATE:.2f} s")
    except (OSError, subprocess.SubprocessError, RuntimeError, ValueError) as e:
        print(f"! reverb: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
