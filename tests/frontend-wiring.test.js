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
  // service worker ამავე ვერსიის ჩარჩოს ინახავს: ნომერი თუ არ გაიზარდა, ტელეფონები ძველზე დარჩება
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.equal(/const CACHE = 'ft-static-v(\d+)'/.exec(sw)[1], [...versions][0]);
});

test('the page cannot be zoomed by pinch, double tap or focusing a field', () => {
  const login = readFileSync(new URL('../public/login.html', import.meta.url), 'utf8'), css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  for (const [name, page, styles, code] of [['index', html, css, js], ['login', login, login, login]]) {
    const vp = /<meta name="viewport" content="([^"]+)"/.exec(page)[1];
    assert.match(vp, /maximum-scale=1\b/, name); assert.match(vp, /user-scalable=no/, name);
    assert.match(styles, /(^|\n)\*\{[^}]*touch-action:pan-x pan-y/, name);
    assert.match(code, /'gesturestart'[^\n]*preventDefault\(\)[^\n]*passive: false/, name);
  }
  assert.ok(![css, login].some(s => /touch-action:[^;}]*(manipulation|pinch-zoom|auto)/.test(s)));
});

test('small grey text stays readable on every surface, light and dark', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const lum = h => { const c = [1, 3, 5].map(i => parseInt((h.length === 4 ? '#' + [...h.slice(1)].map(x => x + x).join('') : h).slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const roots = [...css.matchAll(/:root\{\s*--ac:[\s\S]*?\}/g)].map(m => Object.fromEntries([...m[0].matchAll(/--([\w-]+):(#[0-9a-f]{3,6})\b/g)].map(x => [x[1], x[2]])));
  assert.equal(roots.length, 2);
  for (const c of roots) for (const bg of ['bg', 'card', 'field', 'ac-2']) assert.ok(ratio(c.mu, c[bg]) >= 4.5, `${c.mu} on ${bg}: ${ratio(c.mu, c[bg]).toFixed(2)}`);
});
