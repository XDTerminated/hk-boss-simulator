"""Shared helpers for reading Hollow Knight's Unity assets with UnityPy.

Reads from the local Steam install. Set HK_DIR / HK_MANAGED to override paths.
HK_MANAGED should point at a folder of *vanilla* managed DLLs (the modding API
replaces Assembly-CSharp.dll, which can change serialized layouts).
"""
import os
import struct
import UnityPy
from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator

HK_DIR = os.environ.get("HK_DIR", r"C:\Program Files (x86)\Steam\steamapps\common\Hollow Knight")
DATA_DIR = os.path.join(HK_DIR, "hollow_knight_Data")
HK_MANAGED = os.environ.get("HK_MANAGED", os.path.join(DATA_DIR, "Managed"))

_generator = None


def generator():
    global _generator
    if _generator is None:
        with open(os.path.join(DATA_DIR, "globalgamemanagers"), "rb") as f:
            head = f.read(200)
        ver = head.split(b"\x00")
        version = next(v.decode() for v in ver if v[:4].isdigit() or v.startswith(b"20") or v.startswith(b"6000"))
        _generator = TypeTreeGenerator(version)
        for f in os.listdir(HK_MANAGED):
            if not f.endswith(".dll"):
                continue
            with open(os.path.join(HK_MANAGED, f), "rb") as fh:
                try:
                    _generator.load_dll(fh.read())
                except Exception:  # noqa: BLE001 - native / non-IL DLLs
                    pass
    return _generator


def load(name):
    env = UnityPy.load(os.path.join(DATA_DIR, name))
    env.typetree_generator = generator()
    return env


def asset_files():
    for f in sorted(os.listdir(DATA_DIR)):
        if f.endswith(".assets") or (f.startswith("level") and "." not in f) or f in ("globalgamemanagers", "resources.assets"):
            yield f


def script_classes():
    """pathID -> class name for every MonoScript (they live in globalgamemanagers.assets)."""
    env = load("globalgamemanagers.assets")
    out = {}
    for obj in env.objects:
        if obj.type.name == "MonoScript":
            d = obj.read()
            out[obj.path_id] = d.m_ClassName
    return out


def mono_script_ref(obj):
    """Return (fileID, pathID) of a MonoBehaviour's m_Script without a full parse."""
    raw = obj.get_raw_data()
    # m_GameObject PPtr (int32 + int64), m_Enabled (uint8, aligned to 4), m_Script PPtr
    file_id, path_id = struct.unpack_from("<iq", raw, 12 + 4)
    return file_id, path_id


def external_name(obj, file_id):
    if file_id == 0:
        return os.path.basename(obj.assets_file.name)
    ext = obj.assets_file.externals[file_id - 1]
    return os.path.basename(ext.path)
