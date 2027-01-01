"""Write public/extracted/ui/icons.json: UI icon names -> extracted files (run after export_ui.py)."""
import json
import os

UI = os.path.join(os.path.dirname(__file__), "..", "public", "extracted", "ui")
m = {}
for c in json.load(open(os.path.join(UI, "charms.json"), encoding="utf8"))["charms"]:
    m[f"charm_{c['id']}"] = c["icon"]
for f in os.listdir(os.path.join(UI, "icons", "abilities")):
    m["ability_" + f[:-4]] = f"icons/abilities/{f}"
for f in os.listdir(os.path.join(UI, "icons", "spells")):
    m["spell_" + f[:-4]] = f"icons/spells/{f}"
for f in os.listdir(os.path.join(UI, "icons", "arts")):
    m["art_" + f[:-4]] = f"icons/arts/{f}"
for f in sorted(os.listdir(os.path.join(UI, "icons", "nails"))):
    m[f"nail_{int(f.split('_')[1]) - 1}"] = f"icons/nails/{f}"
m["boss_gruz_mother"] = "icons/journal/gruz_mother_portrait.png"
m["boss_training"] = m["nail_0"]
json.dump(m, open(os.path.join(UI, "icons.json"), "w"), indent=1)
print(len(m), "icons")
