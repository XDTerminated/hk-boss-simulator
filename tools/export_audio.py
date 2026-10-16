"""List / export Hollow Knight AudioClips as browser-playable audio.

usage:
  python export_audio.py list <assets file> [--filter SUBSTR]
  python export_audio.py export <assets file> <spec>... --out DIR [--manifest] [--refs refs.json]

<spec> is a clip name (exact, case-insensitive; every match is exported), a pathID, or
"<file>:<pathID>" to take the clip from another asset file. --refs reads the JSON written by
collect_audio_refs.py --json (list of {file, pathID, ...}).

FSB5 Vorbis clips (all of HK's) are rebuilt losslessly into .ogg (original packets, regenerated
headers); anything else falls back to .wav. Output is named <sanitized clip name>.<ext>.
--manifest writes/merges DIR/manifest.json: {clipName: {file, length, channels, frequency, source, pathID}}.
"""
import argparse
import json
import os
import sys

import audiolib


def cmd_list(args):
    db = audiolib.AssetDB()
    key = db.load(args.file)
    flt = args.filter.lower() if args.filter else None
    rows = []
    for pid, o in db.objs[key].items():
        if o.type.name != "AudioClip":
            continue
        info = audiolib.clip_info(o)
        if flt and flt not in info["name"].lower():
            continue
        rows.append(info)
    rows.sort(key=lambda r: r["name"].lower())
    print(f"{'pathID':>8}  {'len(s)':>8} ch  freq   codec   resource            name")
    for r in rows:
        print(f"{r['pathID']:>8}  {r['length']:>8.3f} {r['channels']:>2} {r['frequency']:>6} {r['compression']:<7} "
              f"{r['resource']:<19} {r['name']}")
    print(f"{len(rows)} clip(s)", file=sys.stderr)


def resolve_specs(db, default_file, specs):
    """-> list of (file key, ObjectReader)"""
    out = []
    for spec in specs:
        fname, s = default_file, spec
        if ":" in spec and not os.path.isabs(spec):
            fname, s = spec.rsplit(":", 1)
        key = db.load(fname)
        if s.lstrip("-").isdigit():
            o = db.objs[key].get(int(s))
            if o is None or o.type.name != "AudioClip":
                print(f"! {spec}: no AudioClip with that pathID in {key}", file=sys.stderr)
                continue
            out.append((key, o))
        else:
            hits = [o for o in db.objs[key].values()
                    if o.type.name == "AudioClip" and o.read().m_Name.lower() == s.lower()]
            if not hits:
                print(f"! {spec}: no AudioClip named that in {key}", file=sys.stderr)
            out.extend((key, o) for o in hits)
    return out


def cmd_export(args):
    db = audiolib.AssetDB()
    specs = list(args.specs)
    if args.refs:
        with open(args.refs) as f:
            for r in json.load(f):
                specs.append(f"{r['file']}:{r['pathID']}")
    targets = resolve_specs(db, args.file, specs)
    os.makedirs(args.out, exist_ok=True)
    man_path = os.path.join(args.out, "manifest.json")
    manifest = {}
    if args.manifest and os.path.exists(man_path):
        with open(man_path) as f:
            manifest = json.load(f)
    used = {v["file"]: (v.get("source"), v.get("pathID")) for v in manifest.values()}
    seen = set()
    ok = fail = 0
    for key, o in targets:
        if (key, o.path_id) in seen:
            continue
        seen.add((key, o.path_id))
        info = audiolib.clip_info(o)
        try:
            data, ext, codec = audiolib.convert_clip(o)
        except Exception as e:  # noqa: BLE001
            print(f"FAIL {info['name']} ({key}:{o.path_id}): {e}", file=sys.stderr)
            fail += 1
            continue
        base = audiolib.sanitize(info["name"])
        fn = f"{base}.{ext}"
        if fn in used and used[fn] != (key, o.path_id):
            fn = f"{base}__{key.split('.')[0]}_{o.path_id}.{ext}"
        used[fn] = (key, o.path_id)
        with open(os.path.join(args.out, fn), "wb") as f:
            f.write(data)
        ok += 1
        print(f"{fn:<48} {info['length']:>8.3f}s {info['channels']}ch {info['frequency']}Hz  {codec}  {len(data)} B")
        mname = info["name"]
        if mname in manifest and (manifest[mname].get("source"), manifest[mname].get("pathID")) != (key, o.path_id):
            mname = f"{mname}#{key}:{o.path_id}"
        manifest[mname] = {"file": fn, "length": info["length"], "channels": info["channels"],
                           "frequency": info["frequency"], "source": key, "pathID": o.path_id}
    if args.manifest:
        with open(man_path, "w") as f:
            json.dump(dict(sorted(manifest.items(), key=lambda kv: kv[0].lower())), f, indent=1)
    print(f"exported {ok}, failed {fail} -> {args.out}", file=sys.stderr)
    return 1 if fail else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    pl = sub.add_parser("list")
    pl.add_argument("file")
    pl.add_argument("--filter")
    pe = sub.add_parser("export")
    pe.add_argument("file")
    pe.add_argument("specs", nargs="*")
    pe.add_argument("--out", required=True)
    pe.add_argument("--manifest", action="store_true")
    pe.add_argument("--refs", help="JSON from collect_audio_refs.py --json")
    args = ap.parse_args()
    if args.cmd == "list":
        cmd_list(args)
    else:
        sys.exit(cmd_export(args))


if __name__ == "__main__":
    main()
