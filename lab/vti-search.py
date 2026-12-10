#!/usr/bin/env python3
"""The Ready collection's presets as one small list for the rule picker's find (src/picker.ts):
public/vti/families/*.json → public/vti/search.json, [family id, family name, preset name, md5, has thumb, folder].
Rerun after lab/vtipack-import.py."""
import json, os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'vti')
index = json.load(open(os.path.join(root, 'families', 'index.json')))
rows = []
for fe in index['families']:
    fam = json.load(open(os.path.join(root, 'families', fe['id'] + '.json')))
    for p in fam['presets']:
        rows.append([fe['id'], fe['name'], p['name'], p['md5'], 1 if p.get('thumb') else 0, os.path.dirname(p['path'])])
json.dump(rows, open(os.path.join(root, 'search.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
print(len(rows), 'presets')
