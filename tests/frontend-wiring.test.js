// ბრაუზერის კოდის მარტივი შემოწმება ბრაუზერის გარეშე: app.js-ში დასახელებული ყოველი #id არსებობს index.html-ში
// (ან app.js-ის შაბლონში იქმნება), და ყოველი ხედი, რომელზეც show() გადადის, გვერდზე არის.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const defined = new Set([...html.matchAll(/\bid="([\w-]+)"/g), ...js.matchAll(/\bid="([\w-]+)"/g)].map(m => m[1]));

test('every #id that app.js looks up exists', () => {
  const used = new Set([...js.matchAll(/\$\('#([\w-]+)['\s.\[:]/g)].map(m => m[1]));
  const missing = [...used].filter(id => id.endsWith('-') ? ![...defined].some(d => d.startsWith(id)) : !defined.has(id));   // 'clte-r-' + role
  assert.deepEqual(missing, []);
});

test('every view in the "more" menu has a section', () => {
  const goes = [...html.matchAll(/data-go="([\w-]+)"/g)].map(m => m[1]);
  assert.ok(goes.includes('calendar'));
  for (const v of goes) assert.ok(defined.has(`view-${v}`), `view-${v} missing`);
});

test('asset versions match between pages', () => {
  const versions = new Set([...html.matchAll(/\?v=(\d+)/g), ...readFileSync(new URL('../public/login.html', import.meta.url), 'utf8').matchAll(/\?v=(\d+)/g)].map(m => m[1]));
  assert.equal(versions.size, 1, [...versions].join(','));
});
