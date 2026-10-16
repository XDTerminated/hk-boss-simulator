"""List every AudioClip referenced by a GameObject (and optionally its children).

usage: python collect_audio_refs.py <assets file> <GameObject pathID or name> [--subtree]
                                    [--follow N] [--no-raw] [--vibration] [--json OUT]

Walks each component's typetree (AudioSource.m_audioClip, MonoBehaviour fields incl. arrays,
PlayMakerFSM actionData.unityObjectParams / fsmObjectParams / variables ...) and collects every
PPtr that resolves to an AudioClip, following externals (fileID != 0) into other asset files.
PPtrs to ScriptableObject-style MonoBehaviour assets (no GameObject, e.g. MusicCue) are always
followed a few levels deep (so a cue's clips are found).
--follow N   also walk GameObjects/prefabs referenced from components (spawned objects, effect
             prefabs, ...) outside the walked subtree, up to N hops.
--no-raw     disable the brute-force scan of MonoBehaviour bytes for (fileID,pathID) pairs that
             resolve to objects (on by default: generated MonoBehaviour layouts can be misaligned
             and PlayMakerFSM typetrees fail; always used when a typetree read fails).
--vibration  include clips only reachable via PS5 VibrationData assets (haptics, skipped by default).
--json OUT   write [{name, file, pathID, via}] for `export_audio.py export --refs OUT`.
"""
import argparse
import json
import struct
import sys

import audiolib
import hkassets

SO_DEPTH = 3


class Collector:
    def __init__(self, db, follow, raw, vibration=False):
        self.vibration = vibration
        self.tt_fail = 0
        self.db = db
        self.follow = follow
        self.raw = raw
        self.clips = {}  # (file, pid) -> {name, file, pathID, via}
        self.walked_go = set()
        self.walked_so = set()
        self.queue = []  # (file, go_pid, hops, via)
        self.script_names = {}

    def script_name(self, fname, obj):
        try:
            fid, spid = hkassets.mono_script_ref(obj)
            key = self.db.external(fname, fid)
            k = (key, spid)
            if k not in self.script_names:
                so = self.db.obj(key, spid)
                self.script_names[k] = so.read().m_ClassName if so is not None else "?"
            return self.script_names[k]
        except Exception:  # noqa: BLE001
            return "?"

    def add_clip(self, fname, obj, via):
        k = (fname, obj.path_id)
        if k in self.clips:
            return
        self.clips[k] = {"name": obj.read().m_Name, "file": fname, "pathID": obj.path_id, "via": via}

    def pptrs(self, node):
        if isinstance(node, dict):
            if "m_PathID" in node and "m_FileID" in node and len(node) == 2:
                yield node
                return
            for v in node.values():
                yield from self.pptrs(v)
        elif isinstance(node, list):
            for v in node:
                yield from self.pptrs(v)

    def raw_pptrs(self, fname, obj):
        """Brute-force: every 4-byte-aligned (int32 fileID, int64 pathID) that resolves to an object."""
        raw = obj.get_raw_data()
        nfiles = len(self.db.files[self.db.load(fname)].externals)
        for off in range(0, len(raw) - 11, 4):
            fid, pid = struct.unpack_from("<iq", raw, off)
            if 0 <= fid <= nfiles and 0 < pid < (1 << 40):
                yield {"m_FileID": fid, "m_PathID": pid}

    def scan_object(self, fname, obj, via, so_depth, hops):
        """Scan one component / asset for references."""
        cands = []
        tree = None
        try:
            tree = self.db.tree(fname, obj)
            skip = (id(tree.get("m_GameObject")), id(tree.get("m_Script")))
            cands += [(p, "") for p in self.pptrs(tree) if id(p) not in skip]
        except Exception:  # noqa: BLE001
            self.tt_fail += 1
        # MonoBehaviour typetrees from the generated layouts are not always aligned with the data
        # (and PlayMakerFSM fails outright), so raw-scan MonoBehaviours too unless --no-raw.
        if tree is None or (self.raw and obj.type.name == "MonoBehaviour"):
            seen = {(p["m_FileID"], p["m_PathID"]) for p, _ in cands}
            for p in self.raw_pptrs(fname, obj):
                if (p["m_FileID"], p["m_PathID"]) not in seen:
                    cands.append((p, " [raw]"))
        for p, tag in cands:
            tf, t = self.db.resolve(fname, p)
            if t is None:
                continue
            tn = t.type.name
            if tn == "AudioClip":
                self.add_clip(tf, t, via + tag)
            elif tn == "MonoBehaviour" and so_depth > 0:
                try:
                    st = self.db.tree(tf, t)
                except Exception:  # noqa: BLE001
                    continue
                go = st.get("m_GameObject", {}).get("m_PathID", 0)
                if go == 0:  # ScriptableObject asset (MusicCue, etc.)
                    sn = self.script_name(tf, t)
                    if "Vibration" in sn and not self.vibration:
                        continue
                    k = (tf, t.path_id)
                    if k not in self.walked_so:
                        self.walked_so.add(k)
                        nm = st.get("m_Name") or sn
                        self.scan_object(tf, t, f"{via}{tag} -> {sn}'{nm}'", so_depth - 1, hops)
                elif hops > 0:
                    self.queue.append((tf, go, hops - 1, via + tag))
            elif tn == "GameObject" and hops > 0:
                self.queue.append((tf, t.path_id, hops - 1, via + tag))

    def walk_go(self, fname, go_pid, subtree, hops, path):
        k = (fname, go_pid)
        if k in self.walked_go:
            return
        self.walked_go.add(k)
        go_obj = self.db.obj(fname, go_pid)
        if go_obj is None:
            return
        go = self.db.tree(fname, go_obj)
        p = f"{path}/{go['m_Name']}" if path else go["m_Name"]
        children = []
        for c in go["m_Component"]:
            cf, co = self.db.resolve(fname, c["component"])
            if co is None:
                continue
            tn = co.type.name
            if tn in ("Transform", "RectTransform"):
                children = [ch for ch in self.db.tree(cf, co)["m_Children"]]
                continue
            label = self.script_name(cf, co) if tn == "MonoBehaviour" else tn
            if label == "PlayMakerFSM":
                try:
                    label += f"<{self.db.tree(cf, co)['fsm']['name']}>"
                except Exception:  # noqa: BLE001
                    pass
            self.scan_object(cf, co, f"{p}:{label}", SO_DEPTH, hops)
        if subtree:
            for ch in children:
                tf, t = self.db.resolve(fname, ch)
                if t is not None:
                    self.walk_go(tf, self.db.tree(tf, t)["m_GameObject"]["m_PathID"], True, hops, p)

    def run(self, fname, go_pids, subtree):
        for pid in go_pids:
            self.walk_go(fname, pid, subtree, self.follow, "")
        while self.queue:
            tf, gpid, hops, via = self.queue.pop(0)
            if (tf, gpid) in self.walked_go:
                continue
            self.walk_go(tf, gpid, True, hops, f"{via} => ")


def find_gameobjects(db, fname, spec):
    key = db.load(fname)
    if spec.isdigit():
        return [int(spec)]
    out = []
    for pid, o in db.objs[key].items():
        if o.type.name == "GameObject":
            try:
                if o.read_typetree(check_read=False)["m_Name"].lower() == spec.lower():
                    out.append(pid)
            except Exception:  # noqa: BLE001
                pass
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("gameobject", nargs="+", help="pathID or name (several allowed)")
    ap.add_argument("--subtree", action="store_true")
    ap.add_argument("--follow", type=int, default=0)
    ap.add_argument("--no-raw", action="store_true", help="don't brute-force scan MonoBehaviour bytes")
    ap.add_argument("--vibration", action="store_true", help="include PS5 haptic 'VibrationData' clips")
    ap.add_argument("--json")
    args = ap.parse_args()

    db = audiolib.AssetDB()
    key = db.load(args.file)
    gos = []
    for spec in args.gameobject:
        hits = find_gameobjects(db, key, spec)
        if not hits:
            print(f"! no GameObject '{spec}' in {key}", file=sys.stderr)
        gos += hits
    col = Collector(db, args.follow, not args.no_raw, args.vibration)
    col.run(key, gos, args.subtree)
    rows = sorted(col.clips.values(), key=lambda r: r["name"].lower())
    for r in rows:
        print(f"{r['name']:<40} {r['file']:<22} {r['pathID']:>7}  via {r['via']}")
    print(f"{len(rows)} clip(s) from {len(col.walked_go)} GameObject(s); "
          f"{col.tt_fail} typetree read(s) failed -> raw-scanned", file=sys.stderr)
    if args.json:
        with open(args.json, "w") as f:
            json.dump(rows, f, indent=1)


if __name__ == "__main__":
    main()
