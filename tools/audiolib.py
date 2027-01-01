"""Shared helpers for Hollow Knight AudioClip export (used by export_audio.py / collect_audio_refs.py).

- AssetDB: lazily loads asset files (via hkassets.load) and resolves PPtrs across externals.
- convert_clip(): AudioClip -> (bytes, ext). FSB5 Vorbis is rebuilt losslessly into an Ogg
  container (the original Vorbis packets, with the setup header regenerated through libvorbis,
  which comes from the PyOgg wheel's libvorbis.dll). FSB5 PCM -> WAV. Anything else -> WAV via
  FMOD (UnityPy / fmod_toolkit) as a fallback.

Extra deps: `pip install fsb5 soundfile` and `pip install --pre pyogg` (only for its DLLs).
"""
import ctypes
import importlib.util
import io
import os
import re
import struct
import sys

import hkassets

COMPRESSION = {0: "PCM", 1: "Vorbis", 2: "ADPCM", 3: "MP3", 4: "PSMVAG", 5: "HEVAG", 6: "XMA",
               7: "AAC", 8: "GCADPCM", 9: "ATRAC9"}


# --------------------------------------------------------------------------- asset access

class AssetDB:
    """Caches loaded asset files and resolves (file, fileID, pathID) PPtrs."""

    def __init__(self):
        self.envs = {}
        self.objs = {}
        self.cache = {}

    def _key(self, name):
        return os.path.basename(name).lower()

    def load(self, name):
        key = self._key(name)
        if key not in self.envs:
            env = hkassets.load(name if os.path.isabs(name) else os.path.basename(name))
            self.envs[key] = env
            sf = next(f for f in env.files.values() if hasattr(f, "objects"))
            self.files = getattr(self, "files", {})
            self.files[key] = sf
            self.objs[key] = dict(sf.objects)
        return key

    def obj(self, fname, path_id):
        key = self.load(fname)
        return self.objs[key].get(path_id)

    def external(self, fname, file_id):
        """Return the asset-file name a fileID refers to, from the perspective of `fname`."""
        key = self.load(fname)
        if file_id == 0:
            return key
        ext = self.files[key].externals[file_id - 1]
        return os.path.basename(ext.path).lower()

    def resolve(self, fname, pptr):
        """pptr: dict with m_FileID/m_PathID (or (fileID, pathID)). -> (file key, ObjectReader) or (None, None)."""
        if isinstance(pptr, dict):
            fid, pid = pptr["m_FileID"], pptr["m_PathID"]
        else:
            fid, pid = pptr
        if pid == 0:
            return None, None
        try:
            target = self.external(fname, fid)
            if target.startswith("library/") or "unity default resources" in target or target.endswith(".dll"):
                return None, None
            if not os.path.exists(os.path.join(hkassets.DATA_DIR, target)):
                return None, None
            return target, self.obj(target, pid)
        except (IndexError, FileNotFoundError):
            return None, None

    def tree(self, fname, obj):
        k = (self._key(fname), obj.path_id)
        if k not in self.cache:
            self.cache[k] = obj.read_typetree(check_read=False)
        return self.cache[k]


def sanitize(name):
    s = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._")
    return s or "clip"


# --------------------------------------------------------------------------- clip data

def clip_info(obj):
    c = obj.read()
    r = c.m_Resource
    return {
        "name": c.m_Name,
        "pathID": obj.path_id,
        "length": round(float(c.m_Length), 4),
        "channels": int(c.m_Channels),
        "frequency": int(c.m_Frequency),
        "compression": COMPRESSION.get(int(c.m_CompressionFormat), str(c.m_CompressionFormat)),
        "loadType": int(c.m_LoadType),
        "resource": os.path.basename(r.m_Source) if r and r.m_Source else "(inline)",
        "size": int(r.m_Size) if r else 0,
        "_clip": c,
    }


def clip_bytes(obj, clip=None):
    from UnityPy.helpers.ResourceReader import get_resource_data
    clip = clip or obj.read()
    if clip.m_AudioData:
        return bytes(clip.m_AudioData)
    r = clip.m_Resource
    return bytes(get_resource_data(r.m_Source, obj.assets_file, r.m_Offset, r.m_Size))


# --------------------------------------------------------------------------- vorbis rebuild

_vorbis_mod = None
_header_cache = {}


def _native_lib_dir():
    """Folder holding libogg/libvorbis: .tools/libbuild/lib (built by setup.sh; the PyOgg wheel ships no macOS or
    Linux binaries), else the PyOgg package."""
    local = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".tools", "libbuild", "lib")
    if os.path.isdir(local):
        return os.path.abspath(local)
    spec = importlib.util.find_spec("pyogg")
    if spec is None or not spec.submodule_search_locations:
        raise RuntimeError("PyOgg not installed (pip install --pre pyogg) - needed for libvorbis/libogg DLLs")
    return list(spec.submodule_search_locations)[0]


def _vorbis():
    """Import fsb5.vorbis with its native libs pointed at our libogg/libvorbis."""
    global _vorbis_mod
    if _vorbis_mod is None:
        import fsb5.utils
        d = _native_lib_dir()
        if hasattr(os, "add_dll_directory"):
            os.add_dll_directory(d)

        def load_lib(*names):
            for n in names:
                for cand in (f"lib{n}.dll", f"{n}.dll", f"lib{n}.so", f"lib{n}.dylib"):
                    p = os.path.join(d, cand)
                    if os.path.exists(p):
                        return ctypes.CDLL(p)
            raise OSError(f"could not load {names} from {d}")

        fsb5.utils.load_lib = load_lib
        from fsb5 import vorbis
        _vorbis_mod = vorbis
    return _vorbis_mod


def _ogg_crc(data):
    # Ogg CRC32: poly 0x04c11db7, no reflection, init 0
    global _CRC_TABLE
    try:
        tbl = _CRC_TABLE
    except NameError:
        tbl = []
        for i in range(256):
            r = i << 24
            for _ in range(8):
                r = ((r << 1) ^ 0x04C11DB7) if r & 0x80000000 else (r << 1)
            tbl.append(r & 0xFFFFFFFF)
        _CRC_TABLE = tbl
    crc = 0
    for b in data:
        crc = ((crc << 8) & 0xFFFFFFFF) ^ tbl[((crc >> 24) & 0xFF) ^ b]
    return crc


def rebuild_vorbis(sample):
    """FSB5 Vorbis sample -> Ogg Vorbis bytes (original packets, lossless)."""
    import zlib
    import fsb5
    from fsb5.vorbis_headers import lookup
    V = _vorbis()

    vd = sample.metadata.get(fsb5.MetadataChunkType.VORBISDATA)
    if vd is None:
        raise ValueError("no VORBISDATA chunk")
    try:
        quality, channels, rate = lookup[vd.crc32]
    except KeyError:
        raise ValueError(f"unknown vorbis setup header crc32={vd.crc32}") from None
    hk = (quality, channels, rate)
    if hk not in _header_cache:
        _header_cache[hk] = V.get_header_info(quality, channels, rate)
    bs_short, bs_long, setup_buf = _header_cache[hk]
    if zlib.crc32(setup_buf) != vd.crc32:
        raise ValueError("regenerated setup header CRC mismatch")

    info = V.VorbisInfo()
    comment = V.VorbisComment()
    id_h = V.rebuild_id_header(sample.channels, sample.frequency, bs_short, bs_long)
    cm_h = V.rebuild_comment_header()
    st_h = V.rebuild_setup_header(setup_buf)
    for h in (id_h, cm_h, st_h):
        V.vorbis.vorbis_synthesis_headerin(info, comment, h)

    # collect audio packets + granule positions
    data = sample.data
    pos = 0
    packets = []
    while pos + 2 <= len(data):
        n = struct.unpack_from("<H", data, pos)[0]
        pos += 2
        if n == 0:
            break
        packets.append(data[pos:pos + n])
        pos += n
    granules = []
    g = 0
    prev = 0
    for p in packets:
        pk = V.OggPacket()
        buf = ctypes.create_string_buffer(p, len(p))
        pk.packet = ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))
        pk.bytes = len(p)
        bs = V.vorbis.vorbis_packet_blocksize(info, pk)
        g = (g + (bs + prev) // 4) if prev else 0
        prev = bs
        granules.append(g)
    total = sample.samples
    if granules and total and granules[-1] > total:
        granules[-1] = total  # trim encoder padding at the end

    out = io.BytesIO()
    serial = 0x484B  # arbitrary
    seq = [0]

    def page(segs_packets, granule, bos=False, eos=False, cont=False):
        lacing = []
        body = b""
        for p in segs_packets:
            n = len(p)
            while n >= 255:
                lacing.append(255)
                n -= 255
            lacing.append(n)
            body += p
        hdr_type = (1 if cont else 0) | (2 if bos else 0) | (4 if eos else 0)
        hdr = struct.pack("<4sBBqIII", b"OggS", 0, hdr_type, granule, serial, seq[0], 0) + bytes([len(lacing)]) + bytes(lacing)
        crc = _ogg_crc(hdr + body)
        hdr = hdr[:22] + struct.pack("<I", crc) + hdr[26:]
        out.write(hdr)
        out.write(body)
        seq[0] += 1

    def packet_bytes(pk):
        return bytes(pk.packet[:pk.bytes])

    page([packet_bytes(id_h)], 0, bos=True)
    page([packet_bytes(cm_h), packet_bytes(st_h)], 0)  # setup header fits (< 255*255)

    # audio pages: pack packets up to ~4KB / 255 lacing values; packets never split across pages
    cur, cur_lace, cur_size, last_g = [], 0, 0, 0
    for i, p in enumerate(packets):
        lace = len(p) // 255 + 1
        if cur and (cur_lace + lace > 255 or cur_size + len(p) > 4096):
            page(cur, last_g)
            cur, cur_lace, cur_size = [], 0, 0
        if lace > 255:  # huge packet (never happens for these clips)
            raise ValueError("packet too large for single page")
        cur.append(p)
        cur_lace += lace
        cur_size += len(p)
        last_g = granules[i]
    if cur:
        page(cur, last_g, eos=True)
    return out.getvalue()


def pcm_to_wav(pcm, channels, rate, width):
    hdr = struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + len(pcm), b"WAVE", b"fmt ", 16, 1, channels, rate,
                      rate * channels * width, channels * width, width * 8, b"data", len(pcm))
    return hdr + pcm


def convert_clip(obj):
    """-> (bytes, ext, codec_path)"""
    import fsb5
    clip = obj.read()
    raw = clip_bytes(obj, clip)
    if raw[:4] == b"OggS":
        return raw, "ogg", "raw-ogg"
    if raw[:4] == b"RIFF":
        return raw, "wav", "raw-wav"
    if raw[:4] == b"FSB5":
        f = fsb5.load(raw)
        s = f.samples[0]
        mode = f.header.mode
        if mode == fsb5.SoundFormat.VORBIS:
            try:
                return rebuild_vorbis(s), "ogg", "fsb5-vorbis->ogg"
            except Exception as e:  # noqa: BLE001
                print(f"  ! vorbis rebuild failed for {clip.m_Name}: {e}; falling back to FMOD wav", file=sys.stderr)
        elif mode in (fsb5.SoundFormat.PCM16, fsb5.SoundFormat.PCM8):
            w = 2 if mode == fsb5.SoundFormat.PCM16 else 1
            return pcm_to_wav(s.data[: s.samples * s.channels * w], s.channels, s.frequency, w), "wav", "fsb5-pcm->wav"
    # generic fallback: decode through FMOD
    samples = clip.samples
    if not samples:
        raise ValueError("FMOD decode returned nothing")
    data = next(iter(samples.values()))
    return bytes(data), "wav", "fmod->wav"
