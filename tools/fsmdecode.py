"""Decode PlayMakerFSM MonoBehaviours into plain JSON-able dicts.

Mirrors HutongGames.PlayMaker.ActionData.LoadActionField / FsmUtility.ByteArrayTo* (see
reference/decompiled/playmaker/HutongGames.PlayMaker/ActionData.cs).

Notes:
- UnityPy's built-in typetree reader fails on PlayMakerFSM (the generated typetree names List<string>
  nodes "string", which the C reader parses as a single string), so this module has its own small
  pure-python typetree reader that walks the generated nodes.
- Enum names / field types come from reference/decompiled/action_index.json (build_action_index.py).
"""
import json
import os
import struct

import hkassets

HERE = os.path.dirname(os.path.abspath(__file__))
INDEX_PATH = os.path.join(HERE, "..", "reference", "decompiled", "action_index.json")

PARAM_TYPES = [
    "Integer", "Boolean", "Float", "String", "Color", "ObjectReference", "LayerMask", "Enum", "Vector2",
    "Vector3", "Vector4", "Rect", "Array", "Character", "AnimationCurve", "FsmFloat", "FsmInt", "FsmBool",
    "FsmString", "FsmGameObject", "FsmOwnerDefault", "FunctionCall", "FsmAnimationCurve", "FsmEvent",
    "FsmObject", "FsmColor", "Unsupported", "GameObject", "FsmVector3", "LayoutOption", "FsmRect",
    "FsmEventTarget", "FsmMaterial", "FsmTexture", "Quaternion", "FsmQuaternion", "FsmProperty", "FsmVector2",
    "FsmTemplateControl", "FsmVar", "CustomClass", "FsmArray", "FsmEnum",
]
VARIABLE_TYPES = {0: "Float", 1: "Int", 2: "Bool", 3: "GameObject", 4: "String", 5: "Vector2", 6: "Vector3",
                  7: "Color", 8: "Rect", 9: "Material", 10: "Texture", 11: "Quaternion", 12: "Object",
                  -1: "Unknown", 13: "Array", 14: "Enum"}
EVENT_TARGETS = ["Self", "GameObject", "GameObjectFSM", "FSMComponent", "BroadcastAll", "HostFSM", "SubFSMs"]
OWNER_OPTIONS = ["UseOwner", "SpecifyGameObject"]
# UnityEngine enums (not in the decompiled game assemblies)
UNITY_ENUMS = {
    "Space": {"0": "World", "1": "Self"},
    "UnityEngine.Space": {"0": "World", "1": "Self"},
    "ForceMode2D": {"0": "Force", "1": "Impulse"},
    "UnityEngine.ForceMode2D": {"0": "Force", "1": "Impulse"},
    "ForceMode": {"0": "Force", "1": "Impulse", "2": "VelocityChange", "5": "Acceleration"},
    "UnityEngine.ForceMode": {"0": "Force", "1": "Impulse", "2": "VelocityChange", "5": "Acceleration"},
    "PlayMode": {"0": "StopSameLayer", "4": "StopAll"},
    "RigidbodyType2D": {"0": "Dynamic", "1": "Kinematic", "2": "Static"},
    "SendMessageOptions": {"0": "RequireReceiver", "1": "DontRequireReceiver"},
    "KeyCode": {},
}

# ---------------------------------------------------------------------------------------------
# typetree reading

_PRIM = {"int": "<i", "SInt32": "<i", "UInt32": "<I", "unsigned int": "<I", "SInt64": "<q", "UInt64": "<Q",
         "float": "<f", "double": "<d", "UInt8": "<B", "SInt8": "<b", "bool": "<?", "char": "<B",
         "SInt16": "<h", "UInt16": "<H", "short": "<h", "unsigned short": "<H", "FileSize": "<q",
         "long long": "<q", "unsigned long long": "<Q", "Type*": "<i"}


class _Reader:
    __slots__ = ("b", "p")

    def __init__(self, b):
        self.b = b
        self.p = 0

    def align(self):
        self.p = (self.p + 3) & ~3


def _is_char_string(n):
    if n.m_Type != "string":
        return False
    if not n.m_Children:
        return True
    arr = n.m_Children[0]
    return len(arr.m_Children) < 2 or arr.m_Children[1].m_Type == "char"


def _read(n, r):
    t = n.m_Type
    if t in _PRIM:
        f = _PRIM[t]
        v = struct.unpack_from(f, r.b, r.p)[0]
        r.p += struct.calcsize(f)
    elif _is_char_string(n):
        sz = struct.unpack_from("<i", r.b, r.p)[0]
        if sz < 0 or r.p + 4 + sz > len(r.b):
            raise ValueError(f"bad string length {sz} at {r.p} ({n.m_Name})")
        r.p += 4
        v = r.b[r.p:r.p + sz].decode("utf-8", "replace")
        r.p += sz
        if n.m_Children and n.m_Children[0].m_MetaFlag & 0x4000:
            r.align()
    elif n.m_Children and n.m_Children[0].m_Type == "Array":
        arr = n.m_Children[0]
        sz = struct.unpack_from("<i", r.b, r.p)[0]
        if sz < 0 or sz > len(r.b):
            raise ValueError(f"bad array length {sz} at {r.p} ({n.m_Name})")
        r.p += 4
        elem = arr.m_Children[1]
        if elem.m_Type in _PRIM and not elem.m_Children and not elem.m_MetaFlag & 0x4000:
            f = _PRIM[elem.m_Type]
            w = struct.calcsize(f)
            v = list(struct.unpack_from("<" + f[1] * sz, r.b, r.p))
            r.p += w * sz
        else:
            v = [_read(elem, r) for _ in range(sz)]
        if arr.m_MetaFlag & 0x4000:
            r.align()
    else:
        v = {}
        for c in n.m_Children:
            v[c.m_Name] = _read(c, r)
    if n.m_MetaFlag & 0x4000 or (n.m_Level == 1 and n.m_Name == "m_Enabled"):
        # (the generated MonoBehaviour base nodes lack the align flag on m_Enabled)
        r.align()
    return v


def read_monobehaviour(obj):
    """Read a MonoBehaviour (e.g. PlayMakerFSM, FsmTemplate) with the generated typetree as a dict."""
    node = obj._get_typetree_node()
    r = _Reader(obj.get_raw_data())
    return _read(node, r)


read_fsm_component = read_monobehaviour


# ---------------------------------------------------------------------------------------------
# object reference resolution

class Resolver:
    """Resolves PPtrs to {type, name, file, pathID} by loading referenced asset files on demand."""

    _envs = {}

    def __init__(self, classes=None):
        self.classes = classes if classes is not None else hkassets.script_classes()
        self._name_cache = {}
        self._go_paths = {}

    @classmethod
    def env(cls, fname):
        if fname not in cls._envs:
            cls._envs[fname] = hkassets.load(fname)
        return cls._envs[fname]

    @staticmethod
    def file_objects(assets_file):
        return assets_file.objects

    def target(self, assets_file, pptr):
        fid, pid = pptr["m_FileID"], pptr["m_PathID"]
        if pid == 0:
            return None, None
        if fid == 0:
            return assets_file, pid
        try:
            ext = assets_file.externals[fid - 1]
        except IndexError:
            return None, None
        fname = os.path.basename(ext.path)
        if not os.path.exists(os.path.join(hkassets.DATA_DIR, fname)):
            return fname, pid
        env = self.env(fname)
        af = next(iter(env.files.values()))
        return af, pid

    def describe(self, assets_file, pptr):
        if not pptr or pptr.get("m_PathID", 0) == 0:
            return None
        af, pid = self.target(assets_file, pptr)
        if af is None:
            return {"unresolved": pptr}
        if isinstance(af, str):
            return {"file": af, "pathID": pid}
        key = (af.name, pid)
        if key in self._name_cache:
            return dict(self._name_cache[key])
        out = {"file": os.path.basename(af.name), "pathID": pid}
        obj = af.objects.get(pid)
        if obj is None:
            out["missing"] = True
        else:
            t = obj.type.name
            out["type"] = t
            try:
                if t == "MonoBehaviour":
                    raw = obj.get_raw_data()
                    sfid, spid = hkassets.mono_script_ref(obj)
                    out["script"] = self.classes.get(spid, f"script#{spid}")
                    (n,) = struct.unpack_from("<i", raw, 28)
                    name = raw[32:32 + n].decode("utf-8", "replace") if 0 <= n < 512 else ""
                    if not name:
                        go = struct.unpack_from("<iq", raw, 0)
                        name = self.go_name(af, go[1]) if go[0] == 0 else ""
                    out["name"] = name
                elif t == "GameObject":
                    out["name"] = self.go_name(af, pid)
                    path = self.go_path(af, pid)
                    if path and path != out["name"]:
                        out["path"] = path
                else:
                    name = obj.peek_name()
                    if name:
                        out["name"] = name
            except Exception as e:  # noqa: BLE001
                out["error"] = str(e)
        self._name_cache[key] = out
        return dict(out)

    def go_name(self, af, pid):
        obj = af.objects.get(pid)
        if obj is None:
            return None
        return obj.read_typetree(check_read=False)["m_Name"]

    def go_path(self, af, pid):
        key = (af.name, pid)
        if key in self._go_paths:
            return self._go_paths[key]
        path = None
        try:
            go = af.objects[pid].read_typetree(check_read=False)
            names = [go["m_Name"]]
            tr_ptr = go["m_Component"][0]["component"]["m_PathID"]
            tr = af.objects[tr_ptr].read_typetree(check_read=False)
            depth = 0
            while tr.get("m_Father", {}).get("m_PathID", 0) and depth < 64:
                tr = af.objects[tr["m_Father"]["m_PathID"]].read_typetree(check_read=False)
                names.append(af.objects[tr["m_GameObject"]["m_PathID"]].read_typetree(check_read=False)["m_Name"])
                depth += 1
            path = "/".join(reversed(names))
        except Exception:  # noqa: BLE001
            pass
        self._go_paths[key] = path
        return path


# ---------------------------------------------------------------------------------------------
# action field type index (enum names)

class ActionIndex:
    def __init__(self, path=INDEX_PATH):
        self.classes, self.enums = {}, {}
        if os.path.exists(path):
            with open(path) as f:
                d = json.load(f)
            self.classes, self.enums = d["classes"], d["enums"]
        self.enums_by_short = {}
        for k in self.enums:
            short = k.replace("+", ".").split(".")[-1]
            self.enums_by_short.setdefault(short, []).append(k)

    def class_chain(self, name):
        if name and name not in self.classes:
            # saved action names may lack the namespace the class has now (PlayMaker's TryFixActionName)
            short = name.split(".")[-1]
            for cand in (f"HutongGames.PlayMaker.Actions.{short}", short):
                if cand in self.classes:
                    name = cand
                    break
        seen = []
        while name and name in self.classes and name not in seen:
            seen.append(name)
            c = self.classes[name]
            b = c.get("base")
            nxt = None
            if b:
                nested = "+".join(b.rsplit(".", 1)) if "." in b else None
                for cand in (b, nested, f"{c['ns']}.{b}" if c["ns"] else None, f"HutongGames.PlayMaker.Actions.{b}"):
                    if cand and cand in self.classes:
                        nxt = cand
                        break
            name = nxt
        return seen

    def field_type(self, action, field):
        for cls in self.class_chain(action):
            t = self.classes[cls]["fields"].get(field)
            if t:
                return t, cls
        return None, None

    def resolve_enum(self, type_name, context_cls=None):
        """Return (full enum name, {str(int): member}) or (type_name, None)."""
        if not type_name:
            return None, None
        tn = type_name.replace("+", ".")
        if context_cls:
            for cls in [context_cls] + self.class_chain(context_cls):
                cand = f"{cls}+{tn}"
                if cand in self.enums:
                    return cand, self.enums[cand]
        ns = self.classes.get(context_cls, {}).get("ns", "") if context_cls else ""
        ns_cands = []
        while ns:  # enclosing namespaces of the action class (C# name lookup order)
            ns_cands.append(f"{ns}.{tn}")
            ns = ns.rpartition(".")[0]
        for cand in (type_name, tn, "+".join(tn.rsplit(".", 1)), *ns_cands):
            if cand in self.enums:
                return cand, self.enums[cand]
        if type_name in UNITY_ENUMS:
            return type_name, UNITY_ENUMS[type_name]
        short = tn.split(".")[-1]
        cands = self.enums_by_short.get(short, [])
        # prefer candidates whose dotted name ends with the given (possibly qualified) name
        best = [c for c in cands if c.replace("+", ".").endswith(tn)]
        if len(best) == 1:
            return best[0], self.enums[best[0]]
        if len(cands) == 1:
            return cands[0], self.enums[cands[0]]
        return type_name, None


# ---------------------------------------------------------------------------------------------
# decoding

def _fsm_var(d, value):
    """Common FsmXxx shape: {"value":..} plus useVariable/name when a variable (or None) is used."""
    out = {"value": value}
    if d.get("useVariable"):
        out["useVariable"] = True
        out["name"] = d.get("name", "")
        if not out["name"]:
            out["isNone"] = True
    return out


def _vec(d, keys):
    return {k: d[k] for k in keys}


class FsmDecoder:
    def __init__(self, resolver, index=None):
        self.res = resolver
        self.index = index or ActionIndex()
        self.undecoded = {}

    # -- variables ---------------------------------------------------------------------------
    def pptr(self, p):
        return self.res.describe(self.af, p)

    def fsm_object(self, d):
        out = _fsm_var(d, self.pptr(d.get("value")))
        if d.get("typeName"):
            out["typeName"] = d["typeName"]
        return out

    def fsm_array(self, d):
        vt = VARIABLE_TYPES.get(d.get("type", -1), str(d.get("type")))
        vals = {
            "Float": d.get("floatValues"), "Int": d.get("intValues"),
            "Bool": [bool(x) for x in d.get("boolValues", [])], "String": d.get("stringValues"),
            "Vector2": [_vec(v, "xy") for v in d.get("vector4Values", [])],
            "Vector3": [_vec(v, "xyz") for v in d.get("vector4Values", [])],
            "Color": [{"r": v["x"], "g": v["y"], "b": v["z"], "a": v["w"]} for v in d.get("vector4Values", [])],
            "Rect": [{"x": v["x"], "y": v["y"], "width": v["z"], "height": v["w"]} for v in d.get("vector4Values", [])],
            "Quaternion": [_vec(v, "xyzw") for v in d.get("vector4Values", [])],
            "Enum": d.get("intValues"),
        }.get(vt)
        if vals is None and vt in ("GameObject", "Object", "Material", "Texture"):
            vals = [self.pptr(p) for p in d.get("objectReferences", [])]
        out = _fsm_var(d, vals)
        out["arrayType"] = vt
        if d.get("objectTypeName"):
            out["objectTypeName"] = d["objectTypeName"]
        return out

    def fsm_enum(self, d):
        out = _fsm_var(d, d.get("intValue"))
        en = d.get("enumName")
        if en:
            full, members = self.index.resolve_enum(en)
            out["enum"] = en
            if members and str(d.get("intValue")) in members:
                out["label"] = members[str(d["intValue"])]
        return out

    def fsm_gameobject(self, d):
        return _fsm_var(d, self.pptr(d.get("value")))

    def owner_default(self, d):
        opt = d.get("ownerOption", 0)
        if opt == 0:
            return {"ownerOption": "UseOwner"}
        return {"ownerOption": OWNER_OPTIONS[opt] if opt < len(OWNER_OPTIONS) else opt,
                "gameObject": self.fsm_gameobject(d.get("gameObject", {}))}

    def typed_fsm(self, kind, d):
        """Decode a serialized FsmXxx dict of a known kind (Float/Int/Bool/String/...)."""
        if kind in ("Float", "Int", "String"):
            return _fsm_var(d, d.get("value"))
        if kind == "Bool":
            return _fsm_var(d, bool(d.get("value")))
        if kind in ("Vector2", "Vector3", "Rect", "Quaternion", "Color"):
            return _fsm_var(d, d.get("value"))
        if kind == "GameObject":
            return self.fsm_gameobject(d)
        if kind in ("Object", "Material", "Texture"):
            return self.fsm_object(d)
        if kind == "Array":
            return self.fsm_array(d)
        if kind == "Enum":
            return self.fsm_enum(d)
        return {"_undecoded": kind}

    def variables(self, v):
        out = {}
        kinds = [("float", "Float"), ("int", "Int"), ("bool", "Bool"), ("string", "String"),
                 ("vector2", "Vector2"), ("vector3", "Vector3"), ("color", "Color"), ("rect", "Rect"),
                 ("quaternion", "Quaternion"), ("gameObject", "GameObject"), ("object", "Object"),
                 ("material", "Material"), ("texture", "Texture"), ("array", "Array"), ("enum", "Enum")]
        for key, kind in kinds:
            lst = v.get(f"{key}Variables") or []
            if not lst:
                continue
            o = {}
            for d in lst:
                dec = self.typed_fsm(kind, d)
                dec.pop("useVariable", None)
                dec.pop("name", None)
                dec.pop("isNone", None)
                o[d["name"]] = dec["value"] if len(dec) == 1 else dec
            out[kind] = o
        return out

    # -- actions -------------------------------------------------------------------------------
    def decode_state_actions(self, ad):
        self.ad = ad
        self.bytes = bytes(ad.get("byteData") or [])
        self.use_string_params = self.data_version > 1 and bool(ad.get("stringParams"))
        names = ad.get("actionNames") or []
        starts = ad.get("actionStartIndex") or []
        n_params = len(ad.get("paramDataType") or [])
        actions = []
        for i, name in enumerate(names):
            a = {"type": name}
            enabled = ad["actionEnabled"][i] if i < len(ad.get("actionEnabled", [])) else 1
            a["enabled"] = bool(enabled)
            cn = ad["customNames"][i] if i < len(ad.get("customNames", [])) else ""
            if cn and cn != "~AutoName":
                a["customName"] = cn
            start = starts[i] if i < len(starts) else n_params
            end = starts[i + 1] if i + 1 < len(starts) else n_params
            params = {}
            j = start
            self.cur_action = name
            while j < end:
                pname = ad["paramName"][j]
                try:
                    val, j2 = self.decode_param(j, field_type=self.index.field_type(name, pname))
                except Exception as e:  # noqa: BLE001
                    val, j2 = {"_undecoded": PARAM_TYPES[ad["paramDataType"][j]], "error": repr(e)}, j + 1
                    self._note_undecoded(f"error:{PARAM_TYPES[ad['paramDataType'][j]]}")
                params[pname] = val
                j = j2
            if j != end:
                a["_paramMismatch"] = [j, end]
            a["params"] = params
            actions.append(a)
        return actions

    def _note_undecoded(self, key):
        self.undecoded[key] = self.undecoded.get(key, 0) + 1

    def _str_bytes(self, pos, size):
        return self.bytes[pos:pos + size].decode("utf-8", "replace") if size > 0 else ""

    def _f(self, pos, n=1):
        return list(struct.unpack_from("<" + "f" * n, self.bytes, pos))

    def decode_enum_int(self, value, ftype):
        type_name, ctx = ftype if ftype else (None, None)
        if type_name and type_name.endswith("[]"):
            type_name = type_name[:-2]
        full, members = self.index.resolve_enum(type_name, ctx)
        out = {"value": value}
        if full:
            out["enum"] = full
        if members is not None and str(value) in members:
            out["label"] = members[str(value)]
        return out

    def decode_param(self, j, field_type=None):
        """Decode param j; returns (value, next_param_index)."""
        ad = self.ad
        t = ad["paramDataType"][j]
        tn = PARAM_TYPES[t] if 0 <= t < len(PARAM_TYPES) else f"#{t}"
        pos = ad["paramDataPos"][j]
        size = ad["paramByteDataSize"][j] if j < len(ad["paramByteDataSize"]) else 0
        b = self.bytes
        v1 = self.data_version <= 1

        if tn == "Integer":
            return struct.unpack_from("<i", b, pos)[0], j + 1
        if tn == "Boolean":
            return b[pos] != 0, j + 1
        if tn == "Float":
            return self._f(pos)[0], j + 1
        if tn == "String":
            if self.use_string_params:
                return ad["stringParams"][pos], j + 1
            return self._str_bytes(pos, size), j + 1
        if tn == "Enum":
            return self.decode_enum_int(struct.unpack_from("<i", b, pos)[0], field_type), j + 1
        if tn == "Color":
            return dict(zip("rgba", self._f(pos, 4))), j + 1
        if tn == "Vector2":
            return dict(zip("xy", self._f(pos, 2))), j + 1
        if tn == "Vector3":
            return dict(zip("xyz", self._f(pos, 3))), j + 1
        if tn in ("Vector4", "Quaternion"):
            return dict(zip("xyzw", self._f(pos, 4))), j + 1
        if tn == "Rect":
            return dict(zip(("x", "y", "width", "height"), self._f(pos, 4))), j + 1
        if tn in ("ObjectReference", "GameObject"):
            lst = ad.get("unityObjectParams") or []
            return (self.pptr(lst[pos]) if pos < len(lst) else None), j + 1
        if tn == "FsmEvent":
            if self.use_string_params:
                s = ad["stringParams"][pos]
            else:
                s = self._str_bytes(pos, size)
            return (s or None), j + 1

        # FsmXxx byte-encoded in data version 1, typed lists in data version 2
        simple = {"FsmFloat": ("fsmFloatParams", 4, "f"), "FsmInt": ("fsmIntParams", 4, "i"),
                  "FsmBool": ("fsmBoolParams", 1, "?"), "FsmVector2": ("fsmVector2Params", 8, "ff"),
                  "FsmVector3": ("fsmVector3Params", 12, "fff"), "FsmRect": ("fsmRectParams", 16, "ffff"),
                  "FsmQuaternion": ("fsmQuaternionParams", 16, "ffff"), "FsmColor": ("fsmColorParams", 16, "ffff")}
        if tn in simple:
            lst_name, width, fmt = simple[tn]
            if not v1:
                lst = ad.get(lst_name) or []
                d = lst[pos] if pos < len(lst) else {}
                val = d.get("value")
                if tn == "FsmBool":
                    val = bool(val)
                return _fsm_var(d, val), j + 1
            raw = struct.unpack_from("<" + fmt, b, pos)
            use_var = b[pos + width] != 0
            # (a few params carry stale NUL padding as their "name"; PlayMaker would look up a missing
            # variable and get a default-valued one, so treat it as no name)
            name = self._str_bytes(pos + width + 1, size - width - 1).strip("\x00")
            if tn in ("FsmFloat", "FsmInt", "FsmBool"):
                val = raw[0]
            elif tn == "FsmVector2":
                val = dict(zip("xy", raw))
            elif tn == "FsmVector3":
                val = dict(zip("xyz", raw))
            elif tn == "FsmRect":
                val = dict(zip(("x", "y", "width", "height"), raw))
            elif tn == "FsmColor":
                val = dict(zip("rgba", raw))
            else:
                val = dict(zip("xyzw", raw))
            return _fsm_var({"useVariable": use_var or bool(name), "name": name}, val), j + 1

        def item(list_name):
            lst = ad.get(list_name) or []
            return lst[pos] if pos < len(lst) else None

        if tn == "FsmString":
            d = item("fsmStringParams") or {}
            return _fsm_var(d, d.get("value", "")), j + 1
        if tn == "FsmGameObject":
            return self.fsm_gameobject(item("fsmGameObjectParams") or {}), j + 1
        if tn == "FsmOwnerDefault":
            return self.owner_default(item("fsmOwnerDefaultParams") or {}), j + 1
        if tn in ("FsmObject", "FsmMaterial", "FsmTexture"):
            return self.fsm_object(item("fsmObjectParams") or {}), j + 1
        if tn == "FsmArray":
            return self.fsm_array(item("fsmArrayParams") or {}), j + 1
        if tn == "FsmEnum":
            return self.fsm_enum(item("fsmEnumParams") or {}), j + 1
        if tn == "FsmVar":
            d = item("fsmVarParams") or {}
            vt = VARIABLE_TYPES.get(d.get("type", -1), d.get("type"))
            out = {"variableType": vt}
            if d.get("variableName"):
                out["name"] = d["variableName"]
                out["useVariable"] = True
            elif d.get("useVariable"):
                out["useVariable"] = True
            if d.get("objectType"):
                out["objectType"] = d["objectType"]
            vec = d.get("vector4Value", {})
            out["value"] = {
                "Float": d.get("floatValue"), "Int": d.get("intValue"), "Bool": bool(d.get("boolValue")),
                "String": d.get("stringValue"), "Vector2": _vec(vec, "xy") if vec else None,
                "Vector3": _vec(vec, "xyz") if vec else None, "Quaternion": vec, "Rect": vec,
                "Color": vec, "Enum": d.get("intValue"),
                "GameObject": self.pptr(d.get("objectReference")), "Object": self.pptr(d.get("objectReference")),
                "Material": self.pptr(d.get("objectReference")), "Texture": self.pptr(d.get("objectReference")),
                "Array": self.fsm_array(d["arrayValue"]) if d.get("arrayValue") else None,
            }.get(vt)
            return out, j + 1
        if tn == "FsmEventTarget":
            d = item("fsmEventTargetParams") or {}
            tgt = d.get("target", 0)
            out = {"target": EVENT_TARGETS[tgt] if 0 <= tgt < len(EVENT_TARGETS) else tgt}
            if tgt != 0:
                out["excludeSelf"] = _fsm_var(d.get("excludeSelf", {}), bool(d.get("excludeSelf", {}).get("value")))
                out["gameObject"] = self.owner_default(d.get("gameObject", {}))
                out["fsmName"] = _fsm_var(d.get("fsmName", {}), d.get("fsmName", {}).get("value", ""))
                out["sendToChildren"] = _fsm_var(d.get("sendToChildren", {}),
                                                 bool(d.get("sendToChildren", {}).get("value")))
                comp = self.pptr(d.get("fsmComponent"))
                if comp:
                    out["fsmComponent"] = comp
            return out, j + 1
        if tn == "FunctionCall":
            d = item("functionCallParams") or {}
            out = {"FunctionName": d.get("FunctionName"), "parameterType": d.get("parameterType")}
            pt = d.get("parameterType") or "None"
            key = {"bool": "BoolParameter", "float": "FloatParameter", "int": "IntParameter",
                   "GameObject": "GameObjectParameter", "Object": "ObjectParameter", "string": "StringParameter",
                   "Vector2": "Vector2Parameter", "Vector3": "Vector3Parameter", "Rect": "RectParamater",
                   "Quaternion": "QuaternionParameter", "Material": "MaterialParameter",
                   "Texture": "TextureParameter", "Color": "ColorParameter", "Enum": "EnumParameter",
                   "Array": "ArrayParameter"}.get(pt)
            kind = {"bool": "Bool", "float": "Float", "int": "Int", "string": "String"}.get(pt, pt)
            if key and key in d:
                out["parameter"] = self.typed_fsm(kind, d[key])
            return out, j + 1
        if tn == "FsmProperty":
            d = item("fsmPropertyParams") or {}
            out = {"TargetObject": self.fsm_object(d.get("TargetObject", {})),
                   "TargetTypeName": d.get("TargetTypeName"), "PropertyName": d.get("PropertyName"),
                   "setProperty": bool(d.get("setProperty"))}
            for key, kind in (("BoolParameter", "Bool"), ("FloatParameter", "Float"), ("IntParameter", "Int"),
                              ("GameObjectParameter", "GameObject"), ("StringParameter", "String"),
                              ("Vector2Parameter", "Vector2"), ("Vector3Parameter", "Vector3"),
                              ("RectParamater", "Rect"), ("QuaternionParameter", "Quaternion"),
                              ("ObjectParameter", "Object"), ("MaterialParameter", "Material"),
                              ("TextureParameter", "Texture"), ("ColorParameter", "Color"),
                              ("EnumParameter", "Enum"), ("ArrayParameter", "Array")):
                if key in d and (d[key].get("name") or d[key].get("useVariable") or (kind in ("Bool", "Float", "Int") and d[key].get("value"))):
                    out[key] = self.typed_fsm(kind, d[key])
            return out, j + 1
        if tn == "LayoutOption":
            d = item("layoutOptionParams") or {}
            return {"option": d.get("option"),
                    "floatParam": _fsm_var(d.get("floatParam", {}), d.get("floatParam", {}).get("value")),
                    "boolParam": _fsm_var(d.get("boolParam", {}), bool(d.get("boolParam", {}).get("value")))}, j + 1
        if tn == "FsmAnimationCurve":
            d = item("animationCurveParams") or {}
            c = d.get("curve", {})
            return {"keys": [{k: kf[k] for k in ("time", "value", "inSlope", "outSlope")} for kf in c.get("m_Curve", [])],
                    "preWrapMode": c.get("m_PreInfinity"), "postWrapMode": c.get("m_PostInfinity")}, j + 1
        if tn == "FsmTemplateControl":
            d = item("fsmTemplateControlParams") or {}
            return {"fsmTemplate": self.pptr(d.get("fsmTemplate")),
                    "fsmVarOverrides": d.get("fsmVarOverrides")}, j + 1
        if tn == "Array":
            n = ad["arrayParamSizes"][pos]
            elem_type = ad["arrayParamTypes"][pos]
            ft = field_type
            if ft and ft[0]:
                ft = (ft[0][:-2] if ft[0].endswith("[]") else ft[0], ft[1])
            else:
                ft = (elem_type, None)
            items = []
            k = j + 1
            for _ in range(n):
                val, k = self.decode_param(k, field_type=ft)
                items.append(val)
            return items, k
        if tn == "CustomClass":
            n = ad["customTypeSizes"][pos]
            cls = ad["customTypeNames"][pos]
            out = {"_class": cls}
            k = j + 1
            for _ in range(n):
                fname = ad["paramName"][k]
                ft = self.index.field_type(cls, fname)
                val, k = self.decode_param(k, field_type=ft if ft[0] else None)
                out[fname] = val
            return out, k

        self._note_undecoded(tn)
        return {"_undecoded": tn, "pos": pos, "size": size}, j + 1

    # -- whole FSM -----------------------------------------------------------------------------
    def decode(self, comp, assets_file):
        """Decode a PlayMakerFSM component dict. If it uses an FsmTemplate, the template's
        states/events/transitions are used with the component's own variables (as PlayMakerFSM.Init does)."""
        self.af = assets_file
        fsm = comp["fsm"]
        own_variables = fsm["variables"]
        tmpl_ref = comp.get("fsmTemplate") or {}
        tmpl_desc = None
        states_file = assets_file
        if tmpl_ref.get("m_PathID"):
            tmpl_desc = self.pptr(tmpl_ref)
            taf, tpid = self.res.target(assets_file, tmpl_ref)
            if taf is not None and not isinstance(taf, str) and tpid in taf.objects:
                tmpl = read_monobehaviour(taf.objects[tpid])
                fsm = tmpl["fsm"]
                states_file = taf
        out = self._decode_fsm(fsm, own_variables, assets_file, states_file)
        out["name"] = comp["fsm"]["name"]  # PlayMakerFSM.InitTemplate keeps the component's FSM name
        if tmpl_desc:
            out = {"fsmTemplate": tmpl_desc, **out}
            if fsm is comp["fsm"]:
                out["_templateNotLoaded"] = True
        return out

    def _decode_fsm(self, fsm, own_variables, comp_file, states_file):
        self.af = comp_file
        out_vars = self.variables(own_variables)
        self.af = states_file
        dv = fsm.get("dataVersion", 0)
        if dv == 0:
            dv = 1
            for st in fsm["states"]:
                ad = st["actionData"]
                if any(ad.get(k) for k in ("fsmArrayParams", "fsmEnumParams", "fsmFloatParams", "fsmIntParams",
                                           "fsmBoolParams", "fsmVector2Params", "fsmVector3Params",
                                           "fsmColorParams", "fsmRectParams", "fsmQuaternionParams",
                                           "stringParams")):
                    dv = 2
                    break
        self.data_version = dv
        out = {
            "name": fsm["name"],
            "startState": fsm["startState"],
            "dataVersion": fsm.get("dataVersion"),
        }
        if not fsm.get("RestartOnEnable", True):
            out["restartOnEnable"] = False
        if fsm.get("description"):
            out["description"] = fsm["description"]
        out["events"] = [{"name": e["name"], **({"isGlobal": True} if e.get("isGlobal") else {}),
                          **({"isSystemEvent": True} if e.get("isSystemEvent") else {})} for e in fsm["events"]]
        out["globalTransitions"] = [{"event": t["fsmEvent"]["name"], "toState": t["toState"]}
                                    for t in fsm["globalTransitions"]]
        out["variables"] = out_vars
        flags = {k: True for k in fsm if k.startswith("handle") and fsm[k]}
        if flags:
            out["eventHandlers"] = sorted(flags)
        states = []
        for st in fsm["states"]:
            s = {"name": st["name"]}
            if st.get("description"):
                s["description"] = st["description"]
            s["transitions"] = [{"event": t["fsmEvent"]["name"], "toState": t["toState"]} for t in st["transitions"]]
            s["actions"] = self.decode_state_actions(st["actionData"])
            states.append(s)
        out["states"] = states
        return out
