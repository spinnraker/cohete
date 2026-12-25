const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine.js');
const seed = require('../seed.json');

const TODAY = '2026-12-21';
const SNEAKER = { id: 'sneaker', name: 'Everyday sneakers', category: 'shoes', color: 'white', tags: ['sneaker'], formality: 2, warmth: 0, status: 'owned' };

// The seed closet plus a generic owned sneaker, with optional seed items flipped to owned.
// The spec's acceptance tests run against the original seed closet (seed version 1).
const ORIGINAL = seed.items.filter((i) => (i.since || 1) === 1);
function closet(own = [], extra = []) {
  return ORIGINAL
    .map((i) => (own.includes(i.id) ? Object.assign({}, i, { status: 'owned' }) : Object.assign({}, i)))
    .concat(SNEAKER, extra);
}

function pick(pantsId, feelsLike, opts = {}) {
  const items = opts.items || closet(opts.own, opts.extra);
  const pants = items.find((i) => i.id === pantsId);
  return E.pickOutfits(
    pants,
    { feelsLike, rainChance: opts.rain || 0, date: TODAY },
    opts.flags || {},
    items,
    opts.rules || seed.rules,
    opts.wornLog || [],
    { bands: seed.bands }
  );
}

const ids = (o) => o.pieces.map((p) => p.id);
const layerIds = (o) => o.layers.map((l) => l.id);
const GRAY = 'seed-pants-gray';
// The spec's meeting-day rules, retired from the seed on Dec 25 (no meeting-day
// distinction). The engine still supports flag-gated rules, so the spec's
// tests for them keep running against these definitions.
const MEETING = [{"id": "S4", "type": "soft", "weight": 3, "enabled": true, "flags": {"meetingDay": true}, "each": {"formality": 3}, "text": "Meeting day: favor dressy pieces (formality 3).", "why": "Dressed up for the meeting."}, {"id": "S5", "type": "soft", "weight": -2, "enabled": true, "flags": {"meetingDay": true}, "each": {"tag": "quilted-vest"}, "text": "Meeting day: avoid quilted vests.", "why": "A quilted vest is too casual for a meeting."}];
const WITH_MEETING = seed.rules.concat(MEETING);
const NAVY = 'seed-pants-navy';

test('1. gray pants at 50°F: white or pink shirt, blazer or gray tailored vest, never both', () => {
  const r = pick(GRAY, 50);
  for (const o of [r.best, r.alternate]) {
    assert.ok(['seed-shirt-white', 'seed-shirt-pink'].includes(o.shirt.id));
    assert.equal(o.layers.length, 1);
    assert.ok(['seed-blazer-navy', 'seed-vest-gray-tailored'].includes(o.layers[0].id));
  }
  for (const o of r.all) {
    assert.ok(!(layerIds(o).includes('seed-blazer-navy') && o.layers.some((l) => l.category === 'vest')));
  }
});

test('2. navy pants at 50°F: no navy blazer or black vest; best is gray vest with pink shirt', () => {
  const r = pick(NAVY, 50);
  for (const o of r.all) {
    assert.ok(!ids(o).includes('seed-blazer-navy'), 'R1');
    assert.ok(!ids(o).includes('seed-vest-black-quilted'), 'R2');
  }
  assert.equal(r.best.shirt.id, 'seed-shirt-pink');
  assert.deepEqual(layerIds(r.best), ['seed-vest-gray-tailored']);
});

test('3. navy pants at 80°F: no layer, no outerwear, pink shirt', () => {
  const r = pick(NAVY, 80);
  assert.equal(r.band.name, 'Warm');
  assert.deepEqual(r.best.layers, []);
  assert.equal(r.best.outerwear, null);
  assert.equal(r.best.shirt.id, 'seed-shirt-pink');
  assert.ok(r.best.notes.some((n) => /sleeves/i.test(n)));
});

test('4. gray pants, 65°F, meeting day, Winchester owned: Winchester with blazer or tailored vest', () => {
  const r = pick(GRAY, 65, { own: ['seed-shirt-winchester'], flags: { meetingDay: true }, rules: WITH_MEETING });
  assert.equal(r.best.shirt.id, 'seed-shirt-winchester');
  assert.equal(r.best.layers.length, 1);
  assert.ok(['seed-blazer-navy', 'seed-vest-gray-tailored'].includes(r.best.layers[0].id));
});

// Changed from the spec (Dec 25): light blue goes with navy pants only under a vest or sweater.
test('5. navy pants get the Winchester shirt only under a vest or sweater, in any weather', () => {
  for (const f of [90, 70, 50, 40, 20]) {
    const r = pick(NAVY, f, { own: ['seed-shirt-winchester'] });
    for (const o of r.all) {
      if (o.shirt && o.shirt.id === 'seed-shirt-winchester') {
        assert.ok(o.layers.some((l) => l.category === 'vest' || l.category === 'sweater'), `${f}°F`);
      }
    }
  }
  // Warm days have no layer, so never then.
  assert.ok(!pick(NAVY, 80, { own: ['seed-shirt-winchester'] }).all.some((o) => o.shirt.id === 'seed-shirt-winchester'));
});

test('6. gray tailored vest with gray tailored pants is a matching set, with the S3 bonus', () => {
  const r = pick(GRAY, 50);
  const set = r.all.find((o) => layerIds(o).includes('seed-vest-gray-tailored'));
  assert.ok(set, 'allowed despite R1');
  assert.ok(set.fired.some((f) => f.id === 'S3'));
  // The same vest with navy pants gets no bonus.
  const navy = pick(NAVY, 50).all.find((o) => layerIds(o).includes('seed-vest-gray-tailored'));
  assert.ok(!navy.fired.some((f) => f.id === 'S3'));
});

test('7. olive sweater, navy pants, 40°F, no coat: sweater over shirt, under-dressed, add a coat', () => {
  const r = pick(NAVY, 40, { own: ['seed-sweater-olive'] });
  assert.deepEqual(layerIds(r.best), ['seed-sweater-olive']);
  assert.ok(r.best.shirt, 'sweater goes over a collared shirt');
  assert.ok(r.best.notes.some((n) => /collar/i.test(n)), 'layering note');
  assert.ok(r.best.underdressed);
  assert.ok(r.best.notes.some((n) => /under-dressed/i.test(n)));
  assert.ok(r.best.missing.includes('Add a coat'));
  for (const o of r.all) assert.ok(!ids(o).includes('seed-vest-black-quilted'));
});

test('8. black socks are never chosen', () => {
  const black = { id: 'socks-black', name: 'Black socks', category: 'socks', color: 'black', tags: [], formality: 2, warmth: 1, status: 'owned' };
  for (const p of [GRAY, NAVY]) {
    for (const f of [80, 50, 20]) {
      const r = pick(p, f, { extra: [black] });
      for (const o of r.all) assert.ok(!o.socks || o.socks.id !== 'socks-black');
    }
  }
});

test('9. shirt worn yesterday is skipped', () => {
  const yesterday = E.addDays(TODAY, -1);
  let r = pick(GRAY, 50, { wornLog: [{ date: yesterday, itemIds: ['seed-shirt-white', GRAY] }] });
  assert.equal(r.best.shirt.id, 'seed-shirt-pink');
  r = pick(GRAY, 50, { wornLog: [{ date: yesterday, itemIds: ['seed-shirt-pink', GRAY] }] });
  assert.equal(r.best.shirt.id, 'seed-shirt-white');
});

test('10. socks match the pants', () => {
  const own = ['seed-socks-charcoal', 'seed-socks-navy'];
  assert.equal(pick(GRAY, 50, { own }).best.socks.id, 'seed-socks-charcoal');
  assert.equal(pick(NAVY, 50, { own }).best.socks.id, 'seed-socks-navy');
  // Without matching socks the card names the missing piece.
  assert.ok(pick(NAVY, 50).best.missing.includes('Add navy socks for navy pants'));
});

test('11. a new item added through the UI works with no code change', () => {
  const camel = { id: 'new-camel', name: 'Camel trousers', category: 'pants', color: 'camel', tags: ['tailored'], formality: 2, warmth: 1, status: 'owned' };
  const brownSocks = { id: 'new-socks', name: 'Brown socks', category: 'socks', color: 'brown', tags: ['merino'], formality: 2, warmth: 1, status: 'owned' };
  const r = pick('new-camel', 50, { extra: [camel, brownSocks] });
  assert.ok(r.best.shirt);
  assert.equal(r.best.layers.length, 1);
  assert.equal(r.best.socks.id, 'new-socks', 'R7 maps camel to brown');
});

test('12. offline with a 3-hour-old cached forecast still generates', () => {
  const fetchedAt = Date.parse('2026-12-21T06:00:00');
  const hourly = { time: [], apparent_temperature: [], precipitation_probability: [] };
  for (let h = 0; h < 24; h++) {
    hourly.time.push(`${TODAY}T${String(h).padStart(2, '0')}:00`);
    hourly.apparent_temperature.push(h === 8 ? 48 : h === 3 ? 30 : 58); // 3 AM is outside the window
    hourly.precipitation_probability.push(h === 12 ? 60 : 10);
  }
  const cache = { fetchedAt, hourly };
  const state = E.cacheState(cache, fetchedAt + 3 * 3600000);
  assert.equal(state.usable, true);
  assert.equal(state.fresh, false);
  const w = E.summarize(cache.hourly, TODAY);
  assert.deepEqual(w, { date: TODAY, feelsLike: 48, rainChance: 60 });
  const items = closet();
  const r = E.pickOutfits(items.find((i) => i.id === GRAY), w, {}, items, seed.rules, [], { bands: seed.bands });
  assert.ok(r.best.shirt);
  assert.ok(r.best.notes.some((n) => /umbrella/i.test(n)));
});

// ---------- beyond the acceptance table ----------

test('belt is cognac when owned', () => {
  const brownBelt = { id: 'belt-brown', name: 'Brown belt', category: 'belt', color: 'brown', tags: [], formality: 2, warmth: 0, status: 'owned' };
  assert.equal(pick(GRAY, 50, { extra: [brownBelt] }).best.belt.id, 'belt-brown');
  assert.equal(pick(GRAY, 50, { extra: [brownBelt], own: ['seed-belt-cognac'] }).best.belt.id, 'seed-belt-cognac');
  assert.ok(pick(GRAY, 50).best.missing.includes('Add a cognac belt'));
});

test('wishlist items are never used', () => {
  for (const f of [80, 65, 50, 40, 20]) {
    for (const p of [GRAY, NAVY]) {
      for (const o of pick(p, f).all) assert.ok(o.pieces.every((i) => i.status === 'owned'));
    }
  }
});

test('cold weather with a coat requires it and reaches the warmth minimum', () => {
  const coat = { id: 'coat', name: 'Camel wool coat', category: 'outerwear', color: 'camel', tags: ['coat'], formality: 2, warmth: 3, status: 'owned' };
  const r = pick(GRAY, 38, { extra: [coat], own: ['seed-sweater-olive'] });
  assert.equal(r.best.outerwear.id, 'coat');
  assert.ok(!r.best.underdressed);
  assert.ok(r.best.warmth >= 3);
});

test('freezing needs two layers', () => {
  const coat = { id: 'coat', name: 'Wool coat', category: 'outerwear', color: 'camel', tags: ['coat'], formality: 2, warmth: 3, status: 'owned' };
  const r = pick(GRAY, 20, { extra: [coat], own: ['seed-sweater-olive'] });
  assert.equal(r.band.name, 'Freezing');
  assert.deepEqual(layerIds(r.best).sort(), ['seed-blazer-navy', 'seed-sweater-olive']);
});

test('meeting day avoids the quilted vest', () => {
  const r = pick(GRAY, 50, { flags: { meetingDay: true }, rules: WITH_MEETING });
  assert.ok(!layerIds(r.best).includes('seed-vest-black-quilted'));
});

// Changed Dec 25: a lunch walk always happens, so S6 has no flag.
test('below 55°F a vest is favored every day (lunch walk assumed)', () => {
  for (const flags of [{}, { lunchWalk: false }]) {
    assert.ok(pick(NAVY, 50, { flags }).best.fired.some((f) => f.id === 'S6'));
  }
  assert.ok(!pick(NAVY, 60).best.fired.some((f) => f.id === 'S6'));
});

test('v6: upgrade drops the lunch-walk flag from S6, keeping your weight', () => {
  const old = seed.rules.map((r) => (r.id === 'S6' ? Object.assign({}, r, { flags: { lunchWalk: true }, weight: 3 }) : r));
  const up = E.upgrade(E.normalize({ items: seed.items, rules: old, bands: seed.bands }).closet, seed, 5);
  const s6 = up.rules.find((r) => r.id === 'S6');
  assert.equal(s6.flags, undefined);
  assert.equal(s6.weight, 3);
});

test('alternate differs in shirt or layer', () => {
  for (const f of [80, 65, 50]) {
    const r = pick(GRAY, f);
    assert.ok(r.alternate);
    assert.ok(r.alternate.shirt.id !== r.best.shirt.id || layerIds(r.alternate).join() !== layerIds(r.best).join());
  }
});

test('results are stable', () => {
  const a = pick(GRAY, 50);
  const b = pick(GRAY, 50);
  assert.deepEqual(ids(a.best), ids(b.best));
  assert.deepEqual(a.all.map(ids), b.all.map(ids));
});

test('why lines come from rules that fired, at most two', () => {
  const r = pick(NAVY, 50);
  assert.ok(r.best.why.length >= 1 && r.best.why.length <= 2);
  assert.ok(r.best.why.some((w) => /with navy is a strong pairing/i.test(w)));
});

test('turning a rule off changes results; a user clash removes combinations', () => {
  const rules = seed.rules.map((r) => (r.id === 'R2' ? Object.assign({}, r, { enabled: false }) : r));
  assert.ok(pick(NAVY, 50, { rules }).all.some((o) => layerIds(o).includes('seed-vest-black-quilted')));
  const clash = { id: 'U1', type: 'hard', kind: 'clash', enabled: true, a: { color: 'pink' }, b: { color: 'gray' }, text: 'Never pink with gray' };
  const r = pick(GRAY, 50, { rules: seed.rules.concat(clash) });
  for (const o of r.all) assert.notEqual(o.shirt.id, 'seed-shirt-pink');
});

test('soft weights are editable data', () => {
  const rules = seed.rules.map((r) => (r.id === 'S2' ? Object.assign({}, r, { weight: -10 }) : r));
  assert.equal(pick(NAVY, 80, { rules }).best.shirt.id, 'seed-shirt-white');
});

test('swap one piece keeps the rest of the outfit', () => {
  const r = pick(GRAY, 50);
  const swaps = E.swapOptions(r, r.best, 'shirt');
  assert.ok(swaps.length >= 1);
  for (const o of swaps) {
    assert.notEqual(o.shirt.id, r.best.shirt.id);
    assert.deepEqual(layerIds(o), layerIds(r.best));
  }
  const layerSwaps = E.swapOptions(r, r.best, 'layers');
  assert.ok(layerSwaps.every((o) => o.shirt.id === r.best.shirt.id));
});

test('no shirt that works: partial outfit names the missing piece', () => {
  const items = closet(['seed-shirt-winchester']).map((i) =>
    i.category === 'shirt' && i.id !== 'seed-shirt-winchester' ? Object.assign({}, i, { status: 'wishlist' }) : i);
  const r = pick(NAVY, 80, { items }); // warm: no layer, so light blue can't go with navy
  assert.equal(r.best.shirt, null);
  assert.ok(r.best.missing.includes('Add a shirt that works with navy pants'));
});

test('no layer owned in the cold: names it', () => {
  const items = closet().map((i) => (E.LAYERS.includes(i.category) ? Object.assign({}, i, { status: 'wishlist' }) : i));
  const r = pick(GRAY, 50, { items });
  assert.ok(r.best.missing.includes('Add a layer: a sweater, vest or blazer'));
  assert.ok(r.best.underdressed);
});

test('below freezing with no sweater: never two vests, and it asks for a sweater', () => {
  for (const f of [30, 20, 5]) {
    const r = pick(GRAY, f);
    assert.equal(r.band.name, 'Freezing');
    for (const o of r.all) {
      const cats = o.pieces.map((p) => p.category);
      assert.equal(new Set(cats).size, cats.length, `${f}°F: ${o.pieces.map((p) => p.name).join(', ')}`);
    }
    assert.ok(r.best.missing.includes('Add a sweater'), r.best.missing.join('; '));
    assert.ok(r.best.missing.includes('Add a coat'));
    assert.ok(r.best.underdressed);
  }
});

test('a user-added second vest is never worn with the first', () => {
  const extra = [{ id: 'v2', name: 'Navy quilted vest', category: 'vest', color: 'cream', tags: ['quilted-vest'], formality: 1, warmth: 2, status: 'owned' }];
  for (const f of [65, 50, 40, 20]) {
    for (const o of pick(GRAY, f, { extra }).all) assert.ok(o.layers.filter((l) => l.category === 'vest').length <= 1);
  }
});

test('warm days allow no-show socks', () => {
  const noShow = { id: 'noshow', name: 'No-show socks', category: 'socks', color: 'cream', tags: ['no-show'], formality: 1, warmth: 0, status: 'owned' };
  assert.equal(pick(GRAY, 80, { extra: [noShow] }).best.socks.id, 'noshow');
  assert.equal(pick(GRAY, 50, { extra: [noShow] }).best.socks, null);
  assert.deepEqual(pick(GRAY, 80).best.missing.filter((m) => /socks/.test(m)), []);
});

test('weather bands are data and editable', () => {
  const bands = seed.bands.map((b) => (b.name === 'Mild' ? Object.assign({}, b, { min: 50 }) : b));
  const items = closet();
  const r = E.pickOutfits(items.find((i) => i.id === GRAY), { feelsLike: 52, rainChance: 0, date: TODAY }, {}, items, seed.rules, [], { bands });
  assert.equal(r.band.name, 'Mild');
});

test('closet preview: works with and never with', () => {
  const items = closet();
  const blazer = items.find((i) => i.id === 'seed-blazer-navy');
  const c = E.compatibility(blazer, items, seed.rules);
  assert.deepEqual(c.worksWith.map((i) => i.id), [GRAY]);
  assert.ok(c.neverWith.some((i) => i.id === NAVY));
  assert.ok(c.neverWith.some((i) => i.id === 'seed-vest-gray-tailored'));
  const socks = Object.assign({}, items.find((i) => i.id === 'seed-socks-navy'), { status: 'owned' });
  assert.deepEqual(E.compatibility(socks, items, seed.rules).worksWith.map((i) => i.id), [NAVY]);
  const black = { id: 'b', name: 'Black socks', category: 'socks', color: 'black', tags: [], status: 'owned' };
  assert.ok(E.compatibility(black, items, seed.rules).never);
});

test('worn log drives wear count and last worn', () => {
  const items = E.applyWornLog(closet(), [
    { date: '2026-12-01', itemIds: [GRAY, 'seed-shirt-white'] },
    { date: '2026-12-03', itemIds: [GRAY] },
  ]);
  const gray = items.find((i) => i.id === GRAY);
  assert.equal(gray.wearCount, 2);
  assert.equal(gray.lastWorn, '2026-12-03');
  assert.equal(items.find((i) => i.id === 'seed-shirt-pink').wearCount, 0);
});

test('normalize keeps good data and drops what it cannot read', () => {
  const { closet: c, dropped } = E.normalize({
    items: seed.items.concat({ name: 'Bad', category: 'hat', color: 'gray' }),
    rules: seed.rules,
    bands: seed.bands,
    wornLog: [{ date: 'nope', itemIds: [] }],
  });
  assert.equal(c.items.length, seed.items.length);
  assert.equal(c.rules.length, seed.rules.length);
  assert.equal(c.bands.length, seed.bands.length);
  assert.equal(dropped, 2);
});

test('°F and °C', () => {
  assert.equal(E.toC(50), 10);
  assert.equal(E.toF(10), 50);
});

test('planning the night before: today’s outfit counts as yesterday', () => {
  // Thursday evening, planning Friday: the pink shirt worn Thursday is skipped.
  const items = closet();
  const r = E.pickOutfits(items.find((i) => i.id === GRAY), { feelsLike: 50, rainChance: 0, date: '2026-12-25' }, {}, items, seed.rules,
    [{ date: '2026-12-24', itemIds: ['seed-shirt-pink', GRAY] }], { bands: seed.bands });
  assert.equal(r.best.shirt.id, 'seed-shirt-white');
});

test('the version agrees everywhere it appears', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  assert.match(E.VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(E.RELEASED, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, E.VERSION, 'package.json');
  assert.ok(fs.readFileSync(path.join(root, 'sw.js'), 'utf8').includes(`const CACHE = 'cohete-${E.VERSION}'`), 'sw.js CACHE');
  assert.ok(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').includes(`**${E.VERSION}**`), 'CHANGELOG.md');
});

test('office days: "yesterday" can be the last office day', () => {
  // Planning Tuesday Dec 22; the white shirt was worn Thursday Dec 17.
  const items = closet();
  const log = [{ date: '2026-12-17', itemIds: ['seed-shirt-white', GRAY] }];
  const opts = { bands: seed.bands };
  const w = { feelsLike: 50, rainChance: 0, date: '2026-12-22' };
  const calendar = E.pickOutfits(items.find((i) => i.id === GRAY), w, {}, items, seed.rules, log, opts);
  assert.ok(!calendar.best.fired.some((f) => f.id === 'S8'));
  const office = E.pickOutfits(items.find((i) => i.id === GRAY), w, {}, items, seed.rules, log, Object.assign({ previousDay: '2026-12-17' }, opts));
  assert.ok(office.all.find((o) => o.shirt.id === 'seed-shirt-white').fired.some((f) => f.id === 'S8'));
  assert.equal(office.best.shirt.id, 'seed-shirt-pink');
});

test('missing socks and belt are named as wanted rows', () => {
  const r = pick(NAVY, 50);
  assert.deepEqual(r.best.wanted.map((w) => [w.category, w.color]), [['belt', 'cognac'], ['socks', 'navy']]);
  const owned = pick(NAVY, 50, { own: ['seed-socks-navy', 'seed-belt-cognac'] });
  assert.deepEqual(owned.best.wanted, []);
  assert.equal(owned.best.socks.id, 'seed-socks-navy');
});

// ---------- seed version 2: new shirts and rules ----------

const ALL = () => seed.items.map((i) => Object.assign({}, i)).concat(SNEAKER);

test('v2 shirts: navy button-down never with navy pants or the navy blazer', () => {
  const items = ALL();
  for (const f of [80, 65, 50, 40]) {
    for (const o of pick(NAVY, f, { items }).all) assert.notEqual(o.shirt.id, 'seed-shirt-navy');
    for (const o of pick(GRAY, f, { items }).all) {
      if (o.shirt.id === 'seed-shirt-navy') assert.ok(!o.layers.some((l) => l.id === 'seed-blazer-navy'));
    }
  }
  assert.ok(pick(GRAY, 50, { items }).all.some((o) => o.shirt.id === 'seed-shirt-navy' && o.layers.some((l) => l.id === 'seed-vest-gray-tailored')));
});

test('v2 shirts: lilac works like pink, and loves the olive sweater', () => {
  const items = ALL().map((i) => (i.id === 'seed-sweater-olive' ? Object.assign(i, { status: 'owned' }) : i));
  const navy = pick(NAVY, 80, { items });
  const lilac = navy.all.find((o) => o.shirt.id === 'seed-shirt-lilac-stripe');
  assert.ok(lilac.fired.some((f) => f.id === 'S2'));
  const cold = pick(GRAY, 40, { items }).all.find((o) => o.shirt.id === 'seed-shirt-lilac-stripe' && o.layers.some((l) => l.id === 'seed-sweater-olive'));
  assert.ok(cold.fired.some((f) => f.id === 'S9'));
});

test('v2: polka dots work with navy pants; one pattern per outfit', () => {
  const items = ALL();
  assert.ok(pick(NAVY, 50, { items }).all.some((o) => o.shirt.id === 'seed-shirt-polka'));
  const scarfish = { id: 'pv', name: 'Patterned sweater', category: 'sweater', color: 'cream', tags: ['pattern'], formality: 2, warmth: 2, status: 'owned' };
  for (const o of pick(GRAY, 50, { items: items.concat(scarfish) }).all) {
    assert.ok(o.pieces.filter((p) => (p.tags || []).includes('pattern')).length <= 1);
  }
});

test('upgrade adds new seed pieces and rules, keeps your settings and deletions', () => {
  // Version 1 had no R10, R11 or S9, and S2 matched pink only.
  const oldRules = seed.rules.filter((r) => !['R10', 'R11', 'S9', 'S10', 'S11'].includes(r.id)).map((r) => JSON.parse(JSON.stringify(r)));
  oldRules.find((r) => r.id === 'S2').all[1].color = 'pink';
  const v1 = E.normalize({ items: ORIGINAL, rules: oldRules, bands: seed.bands }).closet;
  v1.rules.find((r) => r.id === 'S2').weight = 5;
  v1.rules.find((r) => r.id === 'S1').enabled = false;
  const up = E.upgrade(v1, seed, 1);
  for (const id of ['seed-shirt-polka', 'seed-shirt-pinstripe', 'seed-shirt-lilac-stripe', 'seed-shirt-navy']) {
    assert.equal(up.items.find((i) => i.id === id).status, 'owned');
  }
  for (const id of ['R10', 'R11', 'S9']) assert.ok(up.rules.some((r) => r.id === id));
  const s2 = up.rules.find((r) => r.id === 'S2');
  assert.equal(s2.weight, 5, 'your weight stays');
  assert.deepEqual(s2.all[1].color, ['pink', 'lilac'], 'the rule itself updates');
  assert.equal(up.rules.find((r) => r.id === 'S1').enabled, false, 'your switch stays');
  // Running it again changes nothing.
  assert.equal(E.upgrade(up, seed, 2).items.length, up.items.length);
  // A piece you deleted after upgrading doesn't come back.
  const gone = Object.assign({}, up, { items: up.items.filter((i) => i.id !== 'seed-shirt-polka') });
  assert.ok(!E.upgrade(gone, seed, 2).items.some((i) => i.id === 'seed-shirt-polka'));
});

// ---------- seed version 3: Fursac shirts, camel sweater ----------

test('v3: light blue with navy pants only under a vest or sweater, never bare or with just the blazer', () => {
  const items = ALL();
  for (const f of [80, 65, 50, 40, 20]) {
    for (const o of pick(NAVY, f, { items }).all) {
      if (o.shirt.color !== 'light-blue') continue;
      assert.ok(o.layers.some((l) => l.category === 'vest' || l.category === 'sweater'), `${f}°F ${o.pieces.map((p) => p.name)}`);
    }
  }
  assert.ok(pick(NAVY, 50, { items }).all.some((o) => o.shirt.id === 'seed-shirt-fursac-1'));
});

test('v3: light blue + gray pants + navy blazer is the classic', () => {
  const r = pick(GRAY, 50, { items: ALL() });
  const classic = r.all.find((o) => o.shirt.id === 'seed-shirt-fursac-1' && o.layers.some((l) => l.id === 'seed-blazer-navy'));
  assert.ok(classic.fired.some((f) => f.id === 'S10'));
});

test('v3: camel sweater over light blue', () => {
  const items = ALL().map((i) => (i.id === 'seed-sweater-camel' ? Object.assign(i, { status: 'owned' }) : i));
  const o = pick(NAVY, 40, { items }).all.find((x) => x.shirt.color === 'light-blue' && x.layers.some((l) => l.id === 'seed-sweater-camel'));
  assert.ok(o && o.fired.some((f) => f.id === 'S11'));
  assert.equal(seed.items.find((i) => i.id === 'seed-sweater-camel').status, 'wishlist');
});

test('v3: upgrade from 2 adds both Fursac shirts and loosens R5, keeping its switch', () => {
  const v2 = E.normalize({ items: seed.items.filter((i) => (i.since || 1) <= 2), rules: seed.rules.filter((r) => !['S10', 'S11'].includes(r.id)).map((r) => (r.id === 'R5' ? Object.assign({}, r, { unless: undefined, enabled: false }) : r)), bands: seed.bands }).closet;
  const up = E.upgrade(v2, seed, 2);
  assert.ok(up.items.some((i) => i.id === 'seed-shirt-fursac-2'));
  const r5 = up.rules.find((r) => r.id === 'R5');
  assert.deepEqual(r5.unless, { category: ['vest', 'sweater'] });
  assert.equal(r5.enabled, false);
});

test('closet preview: light blue isn’t listed as never with navy pants (a layer makes it work)', () => {
  const items = ALL();
  const c = E.compatibility(items.find((i) => i.id === 'seed-shirt-fursac-1'), items, seed.rules);
  assert.ok(!c.neverWith.some((i) => i.id === NAVY));
});

test('v4: Fursac shirts are smart casual, patched in place on saved closets', () => {
  for (const id of ['seed-shirt-fursac-1', 'seed-shirt-fursac-2']) assert.equal(seed.items.find((i) => i.id === id).formality, 2);
  const v3 = E.normalize({ items: seed.items.map((i) => (/fursac/.test(i.id) ? Object.assign({}, i, { formality: 3, wearCount: 4 }) : i)), rules: seed.rules, bands: seed.bands }).closet;
  const up = E.upgrade(v3, seed, 3);
  const f1 = up.items.find((i) => i.id === 'seed-shirt-fursac-1');
  assert.equal(f1.formality, 2);
  assert.equal(f1.wearCount, 4, 'everything else stays');
  assert.equal(up.items.length, v3.items.length);
});

test('v5: meeting-day rules are retired, from the seed and from saved closets', () => {
  assert.ok(!seed.rules.some((r) => r.id === 'S4' || r.id === 'S5'));
  const v4 = E.normalize({ items: seed.items, rules: WITH_MEETING, bands: seed.bands }).closet;
  const up = E.upgrade(v4, seed, 4);
  assert.ok(!up.rules.some((r) => r.id === 'S4' || r.id === 'S5'));
  assert.equal(up.rules.length, seed.rules.length);
  // A flag nobody sets anymore changes nothing.
  const a = pick(GRAY, 50, { items: ALL(), flags: { meetingDay: true } });
  const b = pick(GRAY, 50, { items: ALL() });
  assert.deepEqual(ids(a.best), ids(b.best));
});
