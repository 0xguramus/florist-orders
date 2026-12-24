// iPhone-ის კლავიატურა: აპიდან გასვლისას ის იხურება, ბრაუზერი კი შეიძლება ძველ, დამოკლებულ სიმაღლეს აბრუნებდეს
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), at = src.indexOf('if (window.visualViewport) {'), code = src.slice(at, src.indexOf('\n}\n', at) + 2);
function phone() {
  let now = 1e6; const css = {}, cls = new Set(), timers = [], vv = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 }), document = new EventTarget(), body = { matches: () => false };
  const field = { matches: () => true, blur() { document.activeElement = body; document.dispatchEvent(new Event('focusout')); } };
  Object.assign(document, { activeElement: body, visibilityState: 'visible', documentElement: { clientHeight: 844, classList: { toggle: (c, on) => { cls[on ? 'add' : 'delete'](c); }, contains: c => cls.has(c) }, style: { setProperty: (k, v) => { css[k] = v; } } } });
  vm.runInNewContext(code, { window: { visualViewport: vv, scrollTo() {}, scrollY: 0 }, visualViewport: vv, document, Date: { now: () => now }, setTimeout: (f, ms) => timers.push([now + ms, f]), addEventListener() {}, Math });
  return { css, vv, field, on: () => cls.has('kb'), focus() { document.activeElement = field; document.dispatchEvent(new Event('focusin')); }, size(h, t = 0) { Object.assign(vv, { height: h, offsetTop: t }); vv.dispatchEvent(new Event('resize')); },
    vis(v) { document.visibilityState = v; document.dispatchEvent(new Event('visibilitychange')); }, wait(ms) { now += ms; for (const t of timers.splice(0)) t[0] <= now ? t[1]() : timers.push(t); } };
}
const full = p => { assert.equal(p.on(), false); assert.equal(p.css['--kb'], '0px'); assert.equal(p.css['--vt'], '0px'); };

test('leaving the app with the keyboard open gives the whole screen back, even if the old height is still reported', () => {
  const p = phone(); p.focus(); p.size(444, 150); assert.equal(p.on(), true); assert.equal(p.css['--kb'], '250px'); assert.equal(p.css['--vt'], '150px');
  p.vis('hidden'); full(p); p.vis('visible'); p.vv.dispatchEvent(new Event('resize')); full(p); p.wait(1500); full(p);
  p.focus(); full(p); p.size(444, 150); assert.equal(p.css['--kb'], '250px');
});

test('the layout holds for a moment when a field loses focus, and a keyboard with the same size as before is noticed', () => {
  const p = phone(); p.focus(); p.size(444); p.field.blur(); p.size(444); assert.equal(p.on(), true); p.wait(430); full(p);
  p.focus(); p.wait(410); assert.equal(p.css['--kb'], '400px');
});
