// Packs tizen/ into an unsigned .wgt (a zip). The installer signs it for the TV it goes to.
// node scripts/build-tizen.mjs [out.wgt]
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';

const out = path.resolve(process.argv[2] || 'tizen/build/AbsoluteCinema.wgt');
const files = {};
for (const f of ['config.xml', 'index.html', 'loader.js', 'icon.png']) files[f] = new Uint8Array(fs.readFileSync(path.join('tizen', f)));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, zipSync(files));
console.log(out, fs.statSync(out).size);
