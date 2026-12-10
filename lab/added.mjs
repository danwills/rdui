// When each rule, scene, fuzzer find and Ready pattern first came into rdui, from git history, for the rule picker's
// "newest first" (src/picker.ts): src/added.json, { choice id: unix seconds }. Rerun when things are added:
//   node lab/added.mjs
// (anything newer than the last run counts as newest in the picker meanwhile)
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const git = (...a) => execFileSync('git', a, { cwd: root, maxBuffer: 1 << 30 }).toString();
const out = {};

// the first commit each file came in, through a folder's history
function filesAdded(dir) {
  const when = {};
  let t = 0;
  for (const line of git('log', '--reverse', '--no-renames', '--diff-filter=A', '--name-only', '--format=T %at', '--', dir).split('\n')) {
    if (line.startsWith('T ')) t = +line.slice(2);
    else if (line.trim() && !(line in when)) when[line] = t;
  }
  return when;
}
// the first commit each match of `re` was added in a file's history (its + lines)
function linesAdded(file, re) {
  const when = {};
  let t = 0;
  for (const line of git('log', '--reverse', '-p', '--format=T %at', '--', file).split('\n')) {
    if (line.startsWith('T ')) t = +line.slice(2);
    else if (line.startsWith('+')) for (const m of line.matchAll(re)) if (!(m[1] in when)) when[m[1]] = t;
  }
  return when;
}

for (const [f, t] of Object.entries(filesAdded('scenes'))) if (f.endsWith('.json')) out[`scene:${path.basename(f, '.json')}`] = t;
for (const [f, t] of Object.entries(filesAdded('patterns/ready'))) if (f.endsWith('.vti')) out[`pattern:${path.basename(f, '.vti')}`] = t;
for (const [id, t] of Object.entries(linesAdded('src/fuzz-finds.ts', /"id":\s*"([^"]+)"|\bid:\s*'([^']+)'/g))) if (id !== 'undefined') out[`find:${id}`] = t;

// builtins: each const's first `export const NAME =` (rules moved between files are found in any src file), else
// the one before it in BUILTIN_RULES (they're added at the end)
const consts = linesAdded('src', /export const ([A-Z][A-Z0-9_]*)\s*[:=]/g);
const list = fs.readFileSync(path.join(root, 'src/rule.ts'), 'utf8').match(/export const BUILTIN_RULES = \[([^\]]*)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean);
let last = 0;
list.forEach((name, i) => { last = Math.max(last, consts[name] ?? 0); out[`builtin:${i}`] = last; });
fs.writeFileSync(path.join(root, 'src/added.json'), JSON.stringify(out, Object.keys(out).sort(), 0).replace(/,"/g, ',\n"') + '\n');
console.log(Object.keys(out).length, 'dated; builtins without their own:', list.filter((n) => !(n in consts)).join(' ') || 'none');
