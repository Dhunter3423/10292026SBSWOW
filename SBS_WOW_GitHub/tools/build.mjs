#!/usr/bin/env node
// Builds index.html from src/dashboard.html by inlining tools/sldr-core.cjs.
// Only needed after editing either file:  node tools/build.mjs
//
// One source serves two dashboards. lob.json at the repo root says which:
//   { "lob": "therapy" }  Therapy WOW (visits, clinics and home therapy)
//   { "lob": "sbs" }      Schools+ WOW (hours, School Based Services)
// For SBS the build also swaps the words on screen (visits become hours, clients
// become students, payers become districts). Only display text is touched: a
// match must not touch a letter, digit, dot, hash or hyphen on either side, so
// code names such as renderVisits, c-visits or F.payer never change.
import fs from 'node:fs';
import path from 'node:path';
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
let src = fs.readFileSync(path.join(root, 'src/dashboard.html'), 'utf8');
const core = fs.readFileSync(path.join(root, 'tools/sldr-core.cjs'), 'utf8');
const lobFile = path.join(root, 'lob.json');
const lob = fs.existsSync(lobFile) ? JSON.parse(fs.readFileSync(lobFile, 'utf8')).lob : 'therapy';
if (core.includes('</script')) throw new Error('core must not contain </script');
const marker = '/*__SLDR_CORE__*/';
if (!src.includes(marker)) throw new Error('marker missing from src/dashboard.html');
if (!src.includes("'__LOB__'")) throw new Error('LOB slot missing from src/dashboard.html');
src = src.replace("'__LOB__'", JSON.stringify(lob));

// Longest phrases first. [from, to]
const SBS_WORDS = [
  ['Therapy+ Division · Therapy Line of Business', 'Therapy+ Division · School Based Services'],
  ['Therapy Week over Week', 'Schools+ Week over Week'],
  ['Weekly targets (whole Therapy line)', 'Weekly targets (all of SBS)'],
  ['Company (all Therapy+)', 'Company (all Schools+)'],
  ['Therapy+ location report', 'Schools+ location report'],
  ['Therapy+ company', 'Schools+ company'],
  ['Therapy WOW backend', 'Schools+ WOW backend'],
  ['No Therapy rows', 'No School Based Services rows'],
  ['Therapy_location_report', 'Schools_location_report'],
  ['therapy_wow_', 'sbs_wow_'],
  ['Weekly completed visits', 'Weekly billed hours'], ['Daily completed visits', 'Daily billed hours'],
  ['Completed visits', 'Billed hours'], ['completed visits', 'billed hours'], ['completed visit', 'billed hour'],
  ['Missed visit rate', 'Missed hours rate'], ['missed visit rate', 'missed hours rate'],
  ['Missed visits', 'Missed hours'], ['missed visits', 'missed hours'], ['Missed visit', 'Missed hours'],
  ['scheduled visits', 'scheduled hours'], ['Scheduled visits', 'Scheduled hours'],
  ['Non-visit', 'Non-billable'], ['non-visit', 'non-billable'],
  ['Visit pay', 'Billable pay'], ['visit pay', 'billable pay'],
  ['Revenue per visit', 'Revenue per hour'], ['revenue per visit', 'revenue per hour'], ['per visit', 'per hour'],
  ['Rev/visit', 'Rev/hour'], ['rev/visit', 'rev/hour'], ['Pay/visit', 'Pay/hour'],
  ['Visits are completed, billed and held visits.', 'Hours are billed and held hours.'],
  ['a visit', 'an hour'], ['Visits', 'Hours'], ['visits', 'hours'], ['Visit', 'Hour'], ['visit', 'hour'],
  ['Active clients', 'Active schools'], ['test clients', 'test lines'], ['Clients', 'Schools'], ['clients', 'schools'], ['Client', 'School'], ['client', 'school'],
  ['Credential', 'Service code'], ['credentials', 'service codes'], ['credential', 'service code'],
  ['All service lines', 'All service groups'], ['Service line', 'Service group'], ['service lines', 'service groups'], ['service line', 'service group'],
  ['Family side', 'School and student side'], ['Branch detail', 'State team detail'], ['Home branch', 'Home team'],
  ['Payer detail', 'District detail'], ['Top payers', 'Top districts'], ['All payers', 'All districts'],
  ['Payers', 'Districts'], ['payers', 'districts'], ['Payer', 'District'], ['payer', 'district'],
];
function swapWords(text) {
  let n = 0;
  for (const [from, to] of SBS_WORDS) {
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // not glued to an identifier, selector or object key on either side
    const re = new RegExp('(?<![\\w.#\\-$])' + esc + '(?![\\w\\-$]|[:(]|\\s*=(?!=))', 'g');
    text = text.replace(re, (m, off, all) => {
      const before = all[off - 1], after = all[off + m.length];
      // a whole quoted lowercase word is a key ('payer', 'visits'), and an attribute
      // value (data-band="payers") names code: leave both alone
      if ((before === "'" || before === '"') && (after === "'" || after === '"') && m === m.toLowerCase()) return m;
      if (before === '"' && all[off - 2] === '=') return m;
      if (before === '|' || after === '|') return m; // inside a regular expression
      n++; return to;
    });
  }
  return { text, n };
}
let swaps = 0;
if (lob === 'sbs') {
  // the inline script and the markup are both swapped; the core is inserted afterwards
  const r = swapWords(src); src = r.text; swaps = r.n;
}
const out = src.replace(marker, () => core);
fs.writeFileSync(path.join(root, 'index.html'), out);
console.log(`index.html written (${lob}), ${(out.length / 1024).toFixed(0)}KB` + (lob === 'sbs' ? `, ${swaps} wording swaps` : ''));
