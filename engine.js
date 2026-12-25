/*
 * Cohete outfit engine.
 *
 * Pure logic, no DOM and no storage, so every rule is unit-testable.
 *
 * Rules are data. They match items by category, color, tags and formality,
 * never by id, so a newly added piece inherits every rule automatically.
 *
 *   Hard rules remove a combination:
 *     clash      an item matching `a` and another matching `b` can't be worn
 *                together (optionally only when they share a color, with an
 *                `except` pair that is allowed anyway, or `unless` the outfit
 *                also holds a piece matching `unless`)
 *     never      an item matching `item` is never used
 *     layering   an outfit with an item matching `when` needs one matching
 *                `needs`; its `note` is shown on the card
 *     accessory  how socks and belts are added after the outfit is chosen
 *
 *   Soft rules add `weight` points when they fire:
 *     all        once, when the outfit holds an item for every matcher
 *     each       once per item that matches
 *     recency    once per day since the matching item was last worn
 *   gated by `flags` (day flags, none used today) and `below` (feels-like °F).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OutfitEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CATEGORIES = ['pants', 'shirt', 'sweater', 'vest', 'blazer', 'outerwear', 'shoes', 'belt', 'socks'];
  const COLORS = ['white', 'pink', 'light-blue', 'navy', 'gray', 'charcoal', 'black', 'olive', 'brown', 'cognac', 'camel', 'cream', 'indigo', 'lilac'];
  const LAYERS = ['sweater', 'vest', 'blazer'];
  // The order pieces go on, used for the outfit card.
  const WEAR_ORDER = ['shirt', 'pants', 'belt', 'socks', 'sweater', 'vest', 'blazer', 'shoes', 'outerwear'];
  const CATEGORY_DEFAULTS = {
    pants: { formality: 2, warmth: 1, tags: ['tailored', 'jeans', 'chino'] },
    shirt: { formality: 2, warmth: 0, tags: ['button-down', 'oxford', 'winchester', 'pattern', 'stripe', 'pinstripe', 'polka-dot'] },
    sweater: { formality: 2, warmth: 2, tags: ['fine-knit', 'crewneck', 'v-neck', 'cardigan'] },
    vest: { formality: 2, warmth: 2, tags: ['tailored-vest', 'quilted-vest'] },
    blazer: { formality: 3, warmth: 1, tags: ['single-breasted', 'double-breasted'] },
    outerwear: { formality: 2, warmth: 3, tags: ['coat', 'light-jacket', 'trench', 'puffer'] },
    shoes: { formality: 2, warmth: 0, tags: ['sneaker', 'loafer', 'boot'] },
    belt: { formality: 2, warmth: 0, tags: ['leather'] },
    socks: { formality: 2, warmth: 1, tags: ['merino', 'no-show'] },
  };
  // Bump on every release, together with package.json, the CACHE name in sw.js
  // and a line in CHANGELOG.md (a test checks they agree). A new cache name is
  // what makes phones download the new files.
  const VERSION = '1.10.0';
  const RELEASED = '2026-12-25';

  const RECENCY_MAX = 7;
  const RAIN_THRESHOLD = 50;

  // ---------- dates (YYYY-MM-DD, calendar dates) ----------

  function toKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }

  function addDays(key, n) {
    const t = new Date(parseKey(key) + n * 86400000);
    return t.toISOString().slice(0, 10);
  }

  function diffDays(a, b) { return Math.round((parseKey(b) - parseKey(a)) / 86400000); }

  // ---------- matching ----------

  function list(v) { return Array.isArray(v) ? v : [v]; }

  function matches(item, m, ctx) {
    if (!item) return false;
    if (!m) return true;
    if (m.category != null && !list(m.category).includes(item.category)) return false;
    if (m.notCategory != null && list(m.notCategory).includes(item.category)) return false;
    if (m.color != null && !list(m.color).includes(item.color)) return false;
    if (m.tag != null && !list(m.tag).some((t) => (item.tags || []).includes(t))) return false;
    if (m.formality != null && item.formality !== m.formality) return false;
    if (m.wornYesterday && !(ctx && ctx.yesterday && ctx.yesterday.has(item.id))) return false;
    if (m.any && !m.any.some((x) => matches(item, x, ctx))) return false;
    return true;
  }

  // Can each matcher be given its own item from the outfit (sharing one color if asked)?
  function assign(items, matchers, sameColor, ctx, used = [], color = null) {
    if (used.length === matchers.length) return true;
    const m = matchers[used.length];
    return items.some((it) => !used.includes(it) &&
      matches(it, m, ctx) &&
      (!sameColor || color === null || it.color === color) &&
      assign(items, matchers, sameColor, ctx, used.concat(it), sameColor ? it.color : null));
  }

  // ---------- hard rules ----------

  function clashes(rule, items, ctx) {
    // `unless`: the pairing is fine when the outfit also holds a matching piece.
    if (rule.unless && items.some((i) => matches(i, rule.unless, ctx))) return false;
    for (const a of items) {
      if (!matches(a, rule.a, ctx)) continue;
      for (const b of items) {
        if (a === b || !matches(b, rule.b, ctx)) continue;
        if (rule.sameColor && a.color !== b.color) continue;
        if (rule.except && matches(a, rule.except.a, ctx) && matches(b, rule.except.b, ctx)) continue;
        return true;
      }
    }
    return false;
  }

  // The first hard rule the items break, or null.
  function broken(items, hard, ctx) {
    for (const r of hard) {
      if (r.kind === 'clash' && clashes(r, items, ctx)) return r;
      if (r.kind === 'never' && items.some((i) => matches(i, r.item, ctx))) return r;
      if (r.kind === 'layering' && items.some((i) => matches(i, r.when, ctx)) &&
          !items.some((i) => matches(i, r.needs, ctx))) return r;
    }
    return null;
  }

  // ---------- soft rules ----------

  function daysSince(item, ctx, max) {
    const last = ctx.lastWorn[item.id];
    if (!last) return max;
    return Math.max(0, Math.min(max, diffDays(last, ctx.today)));
  }

  function score(items, soft, ctx) {
    let total = 0;
    const fired = [];
    for (const r of soft) {
      if (r.flags && Object.keys(r.flags).some((k) => !!ctx.flags[k] !== !!r.flags[k])) continue;
      if (r.below != null && !(ctx.feelsLike < r.below)) continue;
      if (r.above != null && !(ctx.feelsLike >= r.above)) continue;
      let n = 0;
      let why = r.why || r.text || '';
      if (r.recency) {
        const it = items.find((i) => matches(i, r.recency, ctx));
        if (it) {
          n = daysSince(it, ctx, r.recency.max || RECENCY_MAX);
          why = ctx.lastWorn[it.id] ? why.replace('{days}', n) : (r.whyNew || why);
        }
      } else if (r.each) {
        n = items.filter((i) => matches(i, r.each, ctx)).length;
      } else if (r.all) {
        n = assign(items, r.all, !!r.sameColor, ctx) ? 1 : 0;
      }
      if (!n) continue;
      const points = (Number(r.weight) || 0) * n;
      total += points;
      fired.push({ id: r.id, points, why, recency: !!r.recency });
    }
    return { total, fired };
  }

  // Up to two reasons: strongest pairing rules first, rotation last.
  function whyLines(fired) {
    return fired.filter((f) => f.points > 0)
      .sort((a, b) => (a.recency - b.recency) || (b.points - a.points))
      .slice(0, 2).map((f) => f.why);
  }

  // ---------- weather ----------

  function bandFor(feelsLike, bands) {
    const sorted = bands.slice().sort((a, b) => (b.min == null ? -Infinity : b.min) - (a.min == null ? -Infinity : a.min));
    return sorted.find((b) => b.min == null || feelsLike >= b.min) || sorted[sorted.length - 1];
  }

  // `hourly` is Open-Meteo's hourly block in °F with local times ("2026-12-19T07:00").
  // Returns the lowest feels-like and highest rain chance between 7 AM and 1 PM.
  function summarize(hourly, dateKey, fromHour = 7, toHour = 13) {
    if (!hourly || !Array.isArray(hourly.time)) return null;
    let feels = Infinity;
    let rain = 0;
    let n = 0;
    hourly.time.forEach((t, i) => {
      if (typeof t !== 'string' || t.slice(0, 10) !== dateKey) return;
      const h = Number(t.slice(11, 13));
      if (h < fromHour || h > toHour) return;
      const f = hourly.apparent_temperature && hourly.apparent_temperature[i];
      if (typeof f === 'number') { feels = Math.min(feels, f); n++; }
      const p = hourly.precipitation_probability && hourly.precipitation_probability[i];
      if (typeof p === 'number') rain = Math.max(rain, p);
    });
    if (!n) return null;
    return { date: dateKey, feelsLike: Math.round(feels), rainChance: rain };
  }

  // Use the cache for an hour; past that, refetch, but keep using it when offline.
  function cacheState(cache, now, maxAgeMs = 3600000) {
    if (!cache || typeof cache.fetchedAt !== 'number') return { usable: false, fresh: false, ageMs: Infinity };
    const ageMs = now - cache.fetchedAt;
    return { usable: true, fresh: ageMs >= 0 && ageMs < maxAgeMs, ageMs };
  }

  function toC(f) { return Math.round(((f - 32) * 5) / 9); }
  function toF(c) { return Math.round((c * 9) / 5 + 32); }

  // ---------- worn log ----------

  function wornOn(wornLog, key) {
    const ids = new Set();
    (wornLog || []).forEach((e) => { if (e.date === key) e.itemIds.forEach((id) => ids.add(id)); });
    return ids;
  }

  function lastWornMap(closet, wornLog) {
    const map = {};
    closet.forEach((i) => { if (i.lastWorn) map[i.id] = i.lastWorn; });
    (wornLog || []).forEach((e) => e.itemIds.forEach((id) => {
      if (!map[id] || map[id] < e.date) map[id] = e.date;
    }));
    return map;
  }

  // wear_count and last_worn are derived from the log, so re-logging a day can't drift.
  function applyWornLog(closet, wornLog) {
    const count = {};
    const last = {};
    (wornLog || []).forEach((e) => e.itemIds.forEach((id) => {
      count[id] = (count[id] || 0) + 1;
      if (!last[id] || last[id] < e.date) last[id] = e.date;
    }));
    return closet.map((i) => Object.assign({}, i, { wearCount: count[i.id] || 0, lastWorn: last[i.id] || null }));
  }

  // ---------- outfit generation ----------

  function byName(a, b) { return a.name.localeCompare(b.name); }

  function combos(patterns, layerItems, ctx) {
    const out = [];
    const seen = new Set();
    patterns.forEach((pattern) => {
      (function walk(i, picked) {
        if (i === pattern.length) {
          const key = picked.map((p) => p.id).sort().join('|');
          if (!seen.has(key)) { seen.add(key); out.push(picked); }
          return;
        }
        layerItems.forEach((it) => {
          if (!picked.includes(it) && matches(it, pattern[i], ctx)) walk(i + 1, picked.concat(it));
        });
      })(0, []);
    });
    return out;
  }

  // Every layer combination of up to two pieces from different categories:
  // the fallback when the band's patterns find none.
  function anyLayers(layerItems) {
    const out = [[]];
    layerItems.forEach((a, i) => {
      out.push([a]);
      layerItems.slice(i + 1).forEach((b) => { if (b.category !== a.category) out.push([a, b]); });
    });
    return out;
  }

  // An outfit holds at most one piece per category: never two vests or two sweaters.
  function oneEach(items) {
    const seen = new Set();
    return items.every((i) => !seen.has(i.category) && seen.add(i.category));
  }

  // The piece every one of the band's layer patterns is missing, e.g. "sweater" when
  // the band wants a sweater plus a blazer or vest and the closet has no sweater.
  function neededLayer(patterns, layerItems, ctx) {
    const lacking = patterns.map((pattern) => pattern.filter((m) => !layerItems.some((it) => matches(it, m, ctx))));
    if (!lacking.length || lacking.some((l) => !l.length)) return null;
    const label = (m) => (m.tag && !Array.isArray(m.tag) ? String(m.tag) : String(list(m.category)[0] || 'layer')).replace(/-/g, ' ');
    const first = lacking[0].map(label);
    const common = first.find((name) => lacking.every((l) => l.some((m) => label(m) === name)));
    return common || null;
  }

  function warmthOf(layers, outer) {
    return layers.reduce((s, l) => s + (l.warmth || 0), 0) + (outer ? outer.warmth || 0 : 0);
  }

  function wearOrder(items) {
    return items.filter(Boolean).slice().sort((a, b) =>
      WEAR_ORDER.indexOf(a.category) - WEAR_ORDER.indexOf(b.category) || byName(a, b));
  }

  function plainColor(c) { return String(c).replace('-', ' '); }

  function pickSocks(outfitItems, pants, rule, band, usable, hard, ctx) {
    const socks = usable.filter((i) => i.category === 'socks' && !broken(outfitItems.concat(i), hard, ctx));
    if (band.noShowSocks) {
      const noShow = socks.find((s) => (s.tags || []).includes('no-show'));
      if (noShow) return { item: noShow };
    }
    if (!rule) return { item: socks[0] || null };
    const want = (rule.byPantsColor && rule.byPantsColor[pants.color]) || rule.default;
    const match = socks.find((s) => !want || s.color === want);
    if (match) return { item: match };
    if (band.noShowSocks) return { item: null, line: 'No-show socks, or none' };
    const missing = `Add ${want ? plainColor(want) + ' ' : 'matching '}socks for ${plainColor(pants.color)} pants`;
    return { item: null, missing, wanted: { category: 'socks', color: want || null, missing } };
  }

  function pickBelt(outfitItems, rule, usable, hard, ctx) {
    const belts = usable.filter((i) => i.category === 'belt' && !broken(outfitItems.concat(i), hard, ctx));
    const prefer = (rule && rule.prefer) || [];
    for (const c of prefer) {
      const b = belts.find((x) => x.color === c);
      if (b) return { item: b };
    }
    if (belts.length) return { item: belts[0] };
    const missing = `Add a ${prefer.length ? plainColor(prefer[0]) + ' ' : ''}belt`;
    return { item: null, missing, wanted: { category: 'belt', color: prefer[0] || null, missing } };
  }

  /*
   * pickOutfits(pants, weather, flags, closet, rules, wornLog, options) → { best, alternate, all, band }
   *   weather: { feelsLike (°F), rainChance (%), date (YYYY-MM-DD) }
   *   flags:   optional day flags; a soft rule's `flags` can require them
   *   options: { bands, rainThreshold, today, previousDay }
   *   previousDay is the day before this one that counts as "yesterday" for
   *   repeats (the last office day); it defaults to the calendar day before.
   */
  function pickOutfits(pants, weather, flags, closet, rules, wornLog, options) {
    const opts = options || {};
    if (!opts.bands || !opts.bands.length) throw new Error('pickOutfits needs weather bands');
    const today = (weather && weather.date) || opts.today || toKey(new Date());
    const feelsLike = weather ? weather.feelsLike : 65;
    const active = (rules || []).filter((r) => r.enabled !== false);
    const hard = active.filter((r) => r.type === 'hard');
    const soft = active.filter((r) => r.type === 'soft');
    const ctx = {
      today,
      feelsLike,
      flags: Object.assign({ meetingDay: false, lunchWalk: true }, flags),
      yesterday: wornOn(wornLog, opts.previousDay || addDays(today, -1)),
      lastWorn: lastWornMap(closet, wornLog),
    };

    const band = bandFor(feelsLike, opts.bands);
    const never = hard.filter((r) => r.kind === 'never');
    const usable = closet.filter((i) => i.status === 'owned' && i.id !== pants.id &&
      !never.some((r) => matches(i, r.item, ctx)));
    const of = (cats) => usable.filter((i) => list(cats).includes(i.category)).sort(byName);

    const missing = [];
    let shirts = of('shirt');
    if (!shirts.length) { missing.push('Add a shirt'); shirts = [null]; }
    let shoes = of('shoes');
    if (!shoes.length) { missing.push('Add a pair of shoes'); shoes = [null]; }
    const layerItems = of(LAYERS);
    let coats = of('outerwear');
    const outerMode = band.outerwear || 'none';
    if (outerMode === 'warmest' && coats.length) {
      const top = Math.max(...coats.map((c) => c.warmth || 0));
      coats = coats.filter((c) => (c.warmth || 0) === top);
    }
    const needsCoat = outerMode === 'required' || outerMode === 'warmest';

    function build(layerSets, outers) {
      const out = [];
      shirts.forEach((shirt) => layerSets.forEach((layers) => outers.forEach((outer) => shoes.forEach((shoe) => {
        const items = [pants, shirt].concat(layers, [outer, shoe]).filter(Boolean);
        if (!oneEach(items) || broken(items, hard, ctx)) return;
        out.push({ pants, shirt, layers: wearOrder(layers), outerwear: outer, shoes: shoe, items, warmth: warmthOf(layers, outer) });
      }))));
      return out;
    }

    const bandLayers = combos(band.layers || [[]], layerItems, ctx);
    const noCoat = [null];
    const attempts = [];
    if (outerMode === 'none') attempts.push([bandLayers, noCoat]);
    else if (outerMode === 'optional') attempts.push([bandLayers, noCoat], [bandLayers, coats.concat(null)]);
    else attempts.push([bandLayers, coats.length ? coats : noCoat]);

    let candidates = [];
    let found = false;
    for (const [layers, outers] of attempts) {
      candidates = build(layers, outers);
      if (candidates.some((c) => c.warmth >= (band.warmth || 0))) { found = true; break; }
    }
    if (!found) {
      // Nothing meets the band. Prefer the band's own layer patterns; fall back to any layers.
      let pool = build(bandLayers, coats.concat(null));
      const need = neededLayer(band.layers || [[]], layerItems, ctx);
      if (!pool.length && layerItems.length && (band.warmth || 0) > 0) {
        pool = build(anyLayers(layerItems), coats.concat(null));
        if (pool.length) missing.push(need ? `Add a ${need}` : `Add a layer that works with ${plainColor(pants.color)} pants`);
      }
      if (!pool.length && (band.warmth || 0) > 0 && !layerItems.length) missing.push(need ? `Add a ${need}` : 'Add a layer: a sweater, vest or blazer');
      if (!pool.length) pool = build([[]], noCoat);
      candidates = pool;
    }
    if (needsCoat && !candidates.some((c) => c.outerwear)) missing.push(coats.length ? `Add a coat that works with ${plainColor(pants.color)} pants` : 'Add a coat');
    if (!candidates.length) {
      // Even the shirt clashes: hand back the pants alone and name the piece to add.
      if (shirts[0]) missing.push(`Add a shirt that works with ${plainColor(pants.color)} pants`);
      candidates = [{ pants, shirt: null, layers: [], outerwear: null, shoes: null, items: [pants], warmth: 0 }];
    }

    const meets = candidates.filter((c) => c.warmth >= (band.warmth || 0));
    let underdressed = false;
    if (meets.length) candidates = meets;
    else {
      const top = Math.max(...candidates.map((c) => c.warmth));
      candidates = candidates.filter((c) => c.warmth === top);
      underdressed = true;
    }

    const socksRule = hard.find((r) => r.kind === 'accessory' && r.slot === 'socks');
    const beltRule = hard.find((r) => r.kind === 'accessory' && r.slot === 'belt');
    const rainAt = opts.rainThreshold != null ? opts.rainThreshold : RAIN_THRESHOLD;

    const all = candidates.map((c) => {
      const s = score(c.items, soft, ctx);
      const belt = pickBelt(c.items, beltRule, usable, hard, ctx);
      const socks = pickSocks(c.items.concat(belt.item || []), pants, socksRule, band, usable, hard, ctx);
      const pieces = wearOrder(c.items.concat(belt.item || [], socks.item || []));
      const notes = [];
      if (band.note) notes.push(band.note);
      hard.forEach((r) => { if (r.kind === 'layering' && r.note && pieces.some((i) => matches(i, r.when, ctx))) notes.push(r.note); });
      if (outerMode === 'optional' && !c.outerwear && coats.length) notes.push('A light jacket is optional.');
      if (weather && weather.rainChance >= rainAt) notes.push(`Rain likely (${weather.rainChance}%): bring an umbrella.`);
      if (underdressed) notes.push('Under-dressed for this weather: this is the warmest your closet allows.');
      const outfitMissing = missing.concat(belt.missing || [], socks.missing || []);
      return Object.assign(c, {
        belt: belt.item,
        socks: socks.item,
        socksLine: socks.line || null,
        // Accessories the outfit calls for but the closet lacks, for the card to show as rows.
        wanted: [belt.wanted, socks.wanted].filter(Boolean),
        pieces,
        score: s.total,
        fired: s.fired,
        why: whyLines(s.fired),
        notes,
        missing: outfitMissing,
        underdressed,
      });
    });

    const nameKey = (o) => o.pieces.map((p) => p.name).join('\u0000');
    const shirtWorn = (o) => (o.shirt && ctx.lastWorn[o.shirt.id]) || '';
    all.sort((a, b) => (b.score - a.score) ||
      shirtWorn(a).localeCompare(shirtWorn(b)) ||
      nameKey(a).localeCompare(nameKey(b)));

    const best = all[0];
    const layerKey = (o) => o.layers.map((l) => l.id).join('|');
    const alternate = all.find((o) => o !== best &&
      ((o.shirt && o.shirt.id) !== (best.shirt && best.shirt.id) || layerKey(o) !== layerKey(best))) || null;
    return { best, alternate, all, band };
  }

  // Other valid choices for one slot, keeping the rest of the outfit as it is.
  const SLOTS = ['shirt', 'layers', 'outerwear', 'shoes'];
  function slotKey(o, slot) {
    if (slot === 'layers') return o.layers.map((l) => l.id).join('|');
    return o[slot] ? o[slot].id : '';
  }
  function swapOptions(result, current, slot) {
    return result.all.filter((o) => slotKey(o, slot) !== slotKey(current, slot) &&
      SLOTS.every((s) => s === slot || slotKey(o, s) === slotKey(current, s)));
  }

  // ---------- closet preview ----------

  // "This works with …" and "Never with …" for one item, from the hard rules alone.
  function compatibility(item, closet, rules) {
    const hard = (rules || []).filter((r) => r.enabled !== false && r.type === 'hard');
    const ctx = { yesterday: new Set(), flags: {} };
    const owned = closet.filter((i) => i.status === 'owned' && i.id !== item.id);
    const never = hard.find((r) => r.kind === 'never' && matches(item, r.item, ctx));
    if (never) return { never: never.text, worksWith: [], neverWith: [] };
    const socksRule = hard.find((r) => r.kind === 'accessory' && r.slot === 'socks');
    const pants = owned.filter((i) => i.category === 'pants');
    // A clash with `unless` is allowed with the right layer, so it isn't a "never".
    const clash = (other) => hard.some((r) => r.kind === 'clash' && !r.unless && clashes(r, [item, other], ctx));
    let partners;
    if (item.category === 'pants') partners = owned.filter((i) => i.category === 'shirt' || LAYERS.includes(i.category));
    else partners = pants;
    let worksWith = partners.filter((p) => !clash(p));
    if (item.category === 'socks' && socksRule) {
      worksWith = pants.filter((p) => ((socksRule.byPantsColor || {})[p.color] || socksRule.default) === item.color);
    }
    const neverWith = owned.filter(clash);
    return { never: null, worksWith: worksWith.sort(byName), neverWith: neverWith.sort(byName) };
  }

  // ---------- validation (load and import) ----------

  function cleanItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
    if (!name || !CATEGORIES.includes(raw.category) || !COLORS.includes(raw.color)) return null;
    const d = CATEGORY_DEFAULTS[raw.category];
    const num = (v, lo, hi, def) => (Number.isInteger(v) && v >= lo && v <= hi ? v : def);
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 64) : null,
      name,
      category: raw.category,
      color: raw.color,
      tags: Array.isArray(raw.tags)
        ? Array.from(new Set(raw.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().toLowerCase().slice(0, 40))))
        : [],
      formality: num(raw.formality, 1, 3, d.formality),
      warmth: num(raw.warmth, 0, 3, d.warmth),
      status: raw.status === 'wishlist' ? 'wishlist' : 'owned',
      photo: raw.photo === true,
      wearCount: num(raw.wearCount, 0, 1e6, 0),
      lastWorn: typeof raw.lastWorn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastWorn) ? raw.lastWorn : null,
    };
  }

  function cleanRule(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
    if (raw.type !== 'hard' && raw.type !== 'soft') return null;
    if (raw.type === 'hard' && !['clash', 'never', 'layering', 'accessory'].includes(raw.kind)) return null;
    if (raw.type === 'soft' && !raw.all && !raw.each && !raw.recency) return null;
    const r = JSON.parse(JSON.stringify(raw));
    r.enabled = raw.enabled !== false;
    if (r.type === 'soft') r.weight = Number.isFinite(Number(r.weight)) ? Math.max(-20, Math.min(20, Math.round(Number(r.weight)))) : 0;
    if (typeof r.text !== 'string') r.text = r.id;
    return r;
  }

  function cleanBand(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string') return null;
    if (raw.min !== null && !Number.isFinite(raw.min)) return null;
    if (!Array.isArray(raw.layers)) return null;
    return JSON.parse(JSON.stringify(raw));
  }

  function cleanLog(raw) {
    if (!raw || typeof raw !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date) || !Array.isArray(raw.itemIds)) return null;
    return {
      date: raw.date,
      itemIds: raw.itemIds.filter((x) => typeof x === 'string'),
      feelsLike: Number.isFinite(raw.feelsLike) ? raw.feelsLike : null,
    };
  }

  function cleanList(arr, fn) {
    const out = [];
    let dropped = 0;
    (Array.isArray(arr) ? arr : []).forEach((x) => { const c = fn(x); if (c) out.push(c); else dropped++; });
    return { out, dropped };
  }

  // Brings saved data up to the current seed: adds seed items and rules newer
  // than `fromVersion`, updates changed seed rules while keeping your on/off
  // switch and weight, applies `patches` (field changes to seed items you
  // still have) and drops `retired` seed rules. Pieces you deleted from an
  // older seed stay gone.
  function upgrade(closet, seed, fromVersion) {
    const from = Number.isInteger(fromVersion) ? fromVersion : 1;
    const items = closet.items.slice();
    const rules = closet.rules.slice();
    (seed.items || []).filter((i) => (i.since || 1) > from && !items.some((x) => x.id === i.id)).forEach((raw) => {
      const c = cleanItem(raw);
      if (c) items.push(c);
    });
    (seed.patches || []).filter((p) => (p.since || 1) > from).forEach((p) => {
      const at = items.findIndex((x) => x.id === p.id);
      if (at === -1) return;
      const c = cleanItem(Object.assign({}, items[at], p.set));
      if (c) items[at] = Object.assign(c, { id: items[at].id });
    });
    (seed.rules || []).filter((r) => (r.since || 1) > from).forEach((raw) => {
      const c = cleanRule(raw);
      if (!c) return;
      const at = rules.findIndex((x) => x.id === c.id);
      if (at === -1) { rules.push(c); return; }
      c.enabled = rules[at].enabled;
      if (c.type === 'soft' && rules[at].type === 'soft') c.weight = rules[at].weight;
      rules[at] = c;
    });
    const gone = new Set();
    (seed.retired || []).filter((x) => (x.since || 1) > from).forEach((x) => x.ids.forEach((id) => gone.add(id)));
    return Object.assign({}, closet, { items, rules: rules.filter((r) => !gone.has(r.id)) });
  }

  // Returns { closet: { items, rules, bands, wornLog }, dropped }.
  function normalize(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const items = cleanList(src.items, cleanItem);
    const ids = new Set();
    items.out.forEach((i, n) => {
      if (!i.id || ids.has(i.id)) i.id = `item-${n}-${Math.random().toString(36).slice(2, 8)}`;
      ids.add(i.id);
    });
    const rules = cleanList(src.rules, cleanRule);
    const bands = cleanList(src.bands, cleanBand);
    const log = cleanList(src.wornLog, cleanLog);
    return {
      closet: { items: items.out, rules: rules.out, bands: bands.out, wornLog: log.out },
      dropped: items.dropped + rules.dropped + bands.dropped + log.dropped,
    };
  }

  return {
    VERSION,
    RELEASED,
    CATEGORIES,
    COLORS,
    LAYERS,
    WEAR_ORDER,
    CATEGORY_DEFAULTS,
    toKey,
    addDays,
    diffDays,
    matches,
    clashes,
    broken,
    score,
    bandFor,
    summarize,
    cacheState,
    toC,
    toF,
    wornOn,
    applyWornLog,
    pickOutfits,
    swapOptions,
    compatibility,
    normalize,
    upgrade,
  };
});
