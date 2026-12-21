(function () {
  'use strict';

  const E = window.OutfitEngine;
  const STORE = 'cohete:v1';
  const FORECAST = 'https://api.open-meteo.com/v1/forecast';
  const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
  const HOUR = 3600000;
  const SWATCH = {
    white: '#f7f7f4', pink: '#f1c3cb', 'light-blue': '#b8d3ec', navy: '#1f2a48', gray: '#8f9297',
    charcoal: '#3b3e44', black: '#111111', olive: '#6b6b38', brown: '#6a4a2e', cognac: '#9c5a2b',
    camel: '#c39a69', cream: '#efe5cf', indigo: '#2c3459', lilac: '#c8b6e2',
  };
  const CATEGORY_LABEL = {
    pants: 'Pants', shirt: 'Shirts', sweater: 'Sweaters', vest: 'Vests', blazer: 'Blazers',
    outerwear: 'Outerwear', shoes: 'Shoes', belt: 'Belts', socks: 'Socks',
  };
  const SINGULAR = {
    pants: 'Pants', shirt: 'Shirt', sweater: 'Sweater', vest: 'Vest', blazer: 'Blazer',
    outerwear: 'Outerwear', shoes: 'Shoes', belt: 'Belt', socks: 'Socks',
  };
  const SLOT_LABEL = { shirt: 'Shirt', layers: 'Layer', outerwear: 'Outerwear', shoes: 'Shoes' };
  const FORMALITY = ['Casual', 'Smart casual', 'Dressy'];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WARMTH = ['None', 'Light', 'Medium', 'Heavy'];

  const app = document.getElementById('app');
  const sheetEl = document.getElementById('sheet');
  const toastEl = document.getElementById('toast');

  let state = null;
  let seed = null;
  let photos = {}; // itemId → data URL, mirrored from IndexedDB
  let view = 'today';
  let closetFilter = 'owned';
  let rulesEdit = false;
  let clashDraft = { a: 'black', b: 'navy' };
  let sheet = null;
  let shown = 'best'; // 'best' | 'alternate' | key of a swapped outfit
  let weatherStatus = 'idle'; // idle | loading | error
  let lastToday = today();
  let targetMode = null; // 'today' | 'next': which day the Today tab is dressing for
  let pantsChoice = {}; // date → pants picked in this session

  // ---------- storage ----------

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORE);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const { closet, dropped } = E.normalize(parsed);
      if (dropped) localStorage.setItem(`${STORE}:unreadable:${Date.now()}`, raw);
      return Object.assign(defaults(), pickKnown(parsed), closet);
    } catch (e) {
      // Unreadable data: keep a copy instead of overwriting it on the next save.
      try { if (raw) localStorage.setItem(`${STORE}:unreadable:${Date.now()}`, raw); } catch (e2) { /* storage unavailable */ }
      return null;
    }
  }

  function pickKnown(p) {
    const out = {};
    if (p.settings && typeof p.settings === 'object') out.settings = Object.assign(defaults().settings, p.settings);
    if (p.days && typeof p.days === 'object') out.days = p.days;
    if (out.settings && out.settings.reminder === '07:00') out.settings.reminder = '20:00'; // morning default → evening
    if (out.settings) {
      const od = Array.isArray(out.settings.officeDays) ? out.settings.officeDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
      out.settings.officeDays = od.length ? Array.from(new Set(od)).sort() : [2, 3, 4];
    }
    if (typeof p.lastPants === 'string') out.lastPants = p.lastPants;
    if (typeof p.setupDone === 'boolean') out.setupDone = p.setupDone;
    if (Number.isInteger(p.seedVersion)) out.seedVersion = p.seedVersion;
    if (p.weather && typeof p.weather.fetchedAt === 'number') out.weather = p.weather;
    if (Number.isFinite(p.manualTemp)) out.manualTemp = p.manualTemp;
    return out;
  }

  function defaults() {
    return {
      items: [], rules: [], bands: [], wornLog: [],
      settings: { unit: 'F', location: null, rainThreshold: 50, reminder: '20:00', officeDays: [2, 3, 4] },
      days: {},
      lastPants: null,
      setupDone: false,
      weather: null,
      manualTemp: 60,
    };
  }

  function fromSeed() {
    const { closet } = E.normalize(seed);
    return Object.assign(defaults(), closet, { seedVersion: seed.seedVersion || 1 });
  }

  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { toast('Couldn’t save on this device'); }
  }

  // Photos live in IndexedDB: localStorage is too small for them.
  function db() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('no indexedDB')); return; }
      const req = indexedDB.open('cohete', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('photos');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function photoTx(mode, fn) {
    return db().then((d) => new Promise((resolve, reject) => {
      const tx = d.transaction('photos', mode);
      const out = fn(tx.objectStore('photos'));
      tx.oncomplete = () => resolve(out && out.result);
      tx.onerror = () => reject(tx.error);
    }));
  }

  function loadPhotos() {
    return db().then((d) => new Promise((resolve) => {
      const out = {};
      const req = d.transaction('photos').objectStore('photos').openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (c) { out[c.key] = c.value; c.continue(); } else resolve(out);
      };
      req.onerror = () => resolve(out);
    })).catch(() => ({}));
  }

  function setPhoto(id, dataUrl) {
    if (dataUrl) photos[id] = dataUrl; else delete photos[id];
    return photoTx('readwrite', (s) => (dataUrl ? s.put(dataUrl, id) : s.delete(id))).catch(() => toast('Couldn’t save the photo'));
  }

  // Shrink a photo to a small JPEG so a whole closet fits on the phone.
  function resize(file, max = 640) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  // ---------- helpers ----------

  function today() { return E.toKey(new Date()); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }

  function item(id) { return state.items.find((i) => i.id === id); }

  function owned(cat) {
    return state.items.filter((i) => i.status === 'owned' && (!cat || i.category === cat))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function colorName(c) { return c.replace('-', ' '); }

  function temp(f) {
    if (f == null) return '–';
    return state.settings.unit === 'C' ? `${E.toC(f)}°C` : `${f}°F`;
  }

  function timeLabel(ms) {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function thumb(it, size) {
    const cls = `thumb${size ? ' ' + size : ''}`;
    if (photos[it.id]) return `<span class="${cls}"><img src="${photos[it.id]}" alt=""></span>`;
    const light = ['white', 'cream', 'pink', 'light-blue'].includes(it.color);
    return `<span class="${cls} swatch${light ? ' light' : ''}" style="--c:${SWATCH[it.color] || '#999'}" aria-hidden="true"><b>${esc(SINGULAR[it.category][0])}</b></span>`;
  }

  function seg(field, options, value, labelId) {
    return `<div class="seg" role="group" ${labelId ? `aria-labelledby="${labelId}"` : ''}>${options.map(([v, label]) =>
      `<button data-action="set" data-field="${field}" data-value="${esc(v)}" aria-pressed="${String(v) === String(value)}">${esc(label)}</button>`).join('')}</div>`;
  }

  function toggle(action, on, label, sub) {
    return `<button class="toggle" data-action="${action}" aria-pressed="${on}">
      <span><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span><i aria-hidden="true"></i>
    </button>`;
  }

  // Re-rendering replaces the DOM; put focus back on the same control.
  const FOCUS_KEYS = ['action', 'id', 'field', 'value', 'view', 'slot', 'key'];
  function focusKey() {
    const el = document.activeElement;
    if (!el || el === document.body || !el.dataset) return null;
    const sel = FOCUS_KEYS.filter((k) => el.dataset[k] !== undefined)
      .map((k) => `[data-${k}="${CSS.escape(el.dataset[k])}"]`).join('');
    return sel || null;
  }
  function refocus(root, sel) {
    if (!sel) return;
    const el = root.querySelector(sel);
    if (el && !el.disabled) el.focus({ preventScroll: true });
  }

  // ---------- toasts ----------

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
  }

  // ---------- day and weather ----------

  function weekdayOf(key) { return new Date(`${key}T12:00:00`).getDay(); }

  function officeDays() { return state.settings.officeDays && state.settings.officeDays.length ? state.settings.officeDays : [2, 3, 4]; }

  function isOfficeDay(key) { return officeDays().includes(weekdayOf(key)); }

  function nextOfficeDay(key) {
    let d = E.addDays(key, 1);
    for (let i = 0; i < 7 && !isOfficeDay(d); i++) d = E.addDays(d, 1);
    return d;
  }

  // The office day before this one: what counts as "yesterday" for repeats.
  function prevOfficeDay(key) {
    let d = E.addDays(key, -1);
    for (let i = 0; i < 7 && !isOfficeDay(d); i++) d = E.addDays(d, -1);
    return d;
  }

  // Mornings of office days dress for today; evenings and days off plan the next office day.
  function defaultMode() {
    return !isOfficeDay(today()) || new Date().getHours() >= 14 ? 'next' : 'today';
  }

  function targetDate() {
    if (!targetMode) targetMode = defaultMode();
    return targetMode === 'today' ? today() : nextOfficeDay(today());
  }

  function dayName(key) { return new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long' }); }

  function dayFlags(date) {
    if (!state.days) state.days = {};
    Object.keys(state.days).forEach((k) => { if (k < today()) delete state.days[k]; });
    if (!state.days[date]) state.days[date] = { meetingDay: false, lunchWalk: true };
    return state.days[date];
  }

  function weatherNow(date) {
    const t = date || today();
    const w = state.weather;
    const summary = w && E.summarize(w.hourly, t);
    if (summary) {
      const s = E.cacheState(w, Date.now());
      return Object.assign(summary, { live: true, stale: !s.fresh, fetchedAt: w.fetchedAt, place: w.place });
    }
    return { date: t, feelsLike: state.manualTemp, rainChance: 0, live: false };
  }

  function fetchWeather(force) {
    const loc = state.settings.location;
    if (!loc) return;
    const w = state.weather;
    const sameSpot = w && w.lat === loc.lat && w.lon === loc.lon;
    const covered = w && E.summarize(w.hourly, today()) && E.summarize(w.hourly, nextOfficeDay(today()));
    if (!force && sameSpot && E.cacheState(w, Date.now()).fresh && covered) return;
    weatherStatus = 'loading';
    if (view === 'today' && !sheet) render();
    const url = `${FORECAST}?latitude=${loc.lat}&longitude=${loc.lon}` +
      '&hourly=apparent_temperature,precipitation_probability&temperature_unit=fahrenheit&timezone=auto&forecast_days=7';
    fetch(url)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((data) => {
        if (!data.hourly || !Array.isArray(data.hourly.time)) throw new Error('bad forecast');
        state.weather = {
          fetchedAt: Date.now(), lat: loc.lat, lon: loc.lon, place: loc.name,
          hourly: {
            time: data.hourly.time,
            apparent_temperature: data.hourly.apparent_temperature,
            precipitation_probability: data.hourly.precipitation_probability,
          },
        };
        weatherStatus = 'idle';
        save();
      })
      .catch(() => { weatherStatus = 'error'; })
      .then(() => { if (!sheet) render(); });
  }

  function useDeviceLocation() {
    if (!navigator.geolocation) { toast('Location isn’t available here'); return; }
    toast('Finding you…');
    navigator.geolocation.getCurrentPosition((pos) => {
      state.settings.location = {
        mode: 'device', name: 'Current location',
        lat: Math.round(pos.coords.latitude * 100) / 100,
        lon: Math.round(pos.coords.longitude * 100) / 100,
      };
      save();
      fetchWeather(true);
      render();
    }, () => toast('Location blocked. Search for your city instead.'), { maximumAge: 6 * HOUR, timeout: 15000 });
  }

  let cityResults = null;
  function searchCity(q) {
    if (!q.trim()) return;
    cityResults = 'loading';
    render();
    fetch(`${GEOCODE}?name=${encodeURIComponent(q.trim())}&count=6&language=en&format=json`)
      .then((r) => r.json())
      .then((d) => { cityResults = (d.results || []).map((c) => ({ name: [c.name, c.admin1, c.country_code].filter(Boolean).join(', '), lat: c.latitude, lon: c.longitude })); })
      .catch(() => { cityResults = []; toast('Couldn’t search right now'); })
      .then(render);
  }

  // ---------- outfits ----------

  function planFor(date) { return state.wornLog.find((e) => e.date === date); }

  function currentPants(date) {
    const pants = owned('pants');
    const plan = planFor(date);
    const planned = plan && pants.find((p) => plan.itemIds.includes(p.id));
    return pants.find((p) => p.id === pantsChoice[date]) || planned ||
      pants.find((p) => p.id === state.lastPants) || pants[0] || null;
  }

  function outfitKey(o) { return o.pieces.map((p) => p.id).join('|'); }

  // Picks for a day ignore that day's own log entry (and anything after), so
  // setting an outfit doesn't change the pick, and today's outfit counts as
  // "yesterday" when planning tomorrow.
  function compute(pants, date) {
    const log = state.wornLog.filter((e) => e.date < date);
    const items = E.applyWornLog(state.items, log);
    const p = items.find((i) => i.id === pants.id);
    const w = weatherNow(date);
    return E.pickOutfits(p, w, dayFlags(date), items, state.rules, log, {
      bands: state.bands, rainThreshold: state.settings.rainThreshold, today: date, previousDay: prevOfficeDay(date),
    });
  }

  function dayLabel(date) { return date === today() ? 'Today’s outfit' : `${dayName(date)}’s outfit`; }

  // The outfit card shows, in order: the plan set for that day, an alternate or
  // swapped pick, or the best pick.
  function shownOutfit(result, date, pants) {
    const plan = planFor(date);
    if (shown === 'best' && plan && plan.itemIds.includes(pants.id)) {
      // Match on the main pieces, so adding socks or a belt keeps the plan and fills them in.
      const core = (ids) => ids.filter((id) => item(id) && !['belt', 'socks'].includes(item(id).category)).join('|');
      const o = result.all.find((x) => outfitKey(x) === plan.itemIds.join('|')) ||
        result.all.find((x) => core(x.pieces.map((p) => p.id)) === core(plan.itemIds));
      if (o) {
        if (outfitKey(o) !== plan.itemIds.join('|') && date >= today()) {
          plan.itemIds = o.pieces.map((p) => p.id);
          save();
        }
        return { o, label: dayLabel(date), planned: true };
      }
      return { o: outdatedPlan(plan, date), label: dayLabel(date), planned: true, outdated: true };
    }
    if (shown === 'alternate' && result.alternate) return { o: result.alternate, label: 'Alternate' };
    if (shown !== 'best' && shown !== 'alternate') {
      const o = result.all.find((x) => outfitKey(x) === shown);
      if (o) return { o, label: 'Your pick' };
    }
    return { o: result.best, label: dayLabel(date) };
  }

  // A plan that no longer passes (the forecast or the closet changed overnight).
  function outdatedPlan(plan, date) {
    const pieces = plan.itemIds.map(item).filter(Boolean);
    const w = weatherNow(date);
    const changed = plan.feelsLike != null && Math.abs(plan.feelsLike - w.feelsLike) >= 3
      ? `The forecast changed since you set this: ${temp(plan.feelsLike)} then, ${temp(w.feelsLike)} now.`
      : 'Your closet or rules changed since you set this.';
    const by = (cat) => pieces.find((p) => p.category === cat) || null;
    return {
      pieces, pants: by('pants'), shirt: null, layers: [], belt: by('belt'), socks: by('socks'), socksLine: null,
      why: [], notes: [changed, 'It may not suit the day anymore.'], missing: [],
    };
  }

  // Wear counts only include days that have happened; a plan for tomorrow isn't worn yet.
  function refreshCounts() {
    state.items = E.applyWornLog(state.items, state.wornLog.filter((e) => e.date <= today()));
  }

  function wear(o, date) {
    const w = weatherNow(date);
    state.wornLog = state.wornLog.filter((e) => e.date !== date)
      .concat({ date, itemIds: o.pieces.map((p) => p.id), feelsLike: w.feelsLike });
    refreshCounts();
    state.lastPants = o.pants.id;
    shown = 'best';
    save();
    render();
    toast(date === today() ? 'Logged. Have a good day.' : `Set for ${dayName(date)}. Sleep well.`);
  }

  function unplan(date) {
    state.wornLog = state.wornLog.filter((e) => e.date !== date);
    refreshCounts();
    shown = 'best';
    save();
    render();
  }

  // ---------- sheet ----------

  let opener = null;
  function openSheet(s) {
    if (!sheet) opener = focusKey();
    sheet = s;
    document.body.style.overflow = 'hidden';
    app.inert = true;
    app.setAttribute('aria-hidden', 'true');
    renderSheet();
    sheetEl.scrollTop = 0;
    const title = sheetEl.querySelector('#sheet-title');
    if (title) title.focus({ preventScroll: true });
  }

  function closeSheet() {
    sheet = null;
    document.body.style.overflow = '';
    app.inert = false;
    app.removeAttribute('aria-hidden');
    renderSheet();
    render();
    refocus(app, opener);
    opener = null;
  }

  function renderSheet() {
    if (!sheet) { sheetEl.hidden = true; sheetEl.innerHTML = ''; return; }
    const keep = focusKey();
    sheetEl.hidden = false;
    const body =
      sheet.type === 'form' ? formView() :
      sheet.type === 'item' ? itemView() :
      sheet.type === 'swap' ? swapView() :
      setupView();
    sheetEl.innerHTML = `<div class="sheet-inner">${body}</div>`;
    refocus(sheetEl, keep);
  }

  // ---------- render ----------

  function render() {
    if (!state) return;
    const body = view === 'today' ? todayView() : view === 'closet' ? closetView() : view === 'rules' ? rulesView() : settingsView();
    const keep = sheet ? null : focusKey();
    app.innerHTML = top() + body;
    refocus(app, keep);
  }

  function top() {
    const tab = (id, label) =>
      `<button class="tab" data-action="view" data-view="${id}" ${view === id ? 'aria-current="page"' : ''}>${label}</button>`;
    return `<header class="top">
      <nav class="tabs" aria-label="Sections">${tab('today', 'Today')}${tab('closet', 'Closet')}${tab('rules', 'Rules')}${tab('settings', 'Settings')}</nav>
      ${view === 'closet' ? '<button class="icon-btn" data-action="new" aria-label="Add item">+</button>' : ''}
    </header>`;
  }

  // ----- today -----

  function weatherStrip(date) {
    const w = weatherNow(date);
    const band = E.bandFor(w.feelsLike, state.bands);
    const attribution = '<a class="attr" href="https://open-meteo.com/" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a>';
    if (!w.live) {
      const msg = !state.settings.location ? 'Set your location for live weather.'
        : weatherStatus === 'loading' ? 'Getting the forecast…'
        : 'Offline and no forecast saved. Set the temperature by hand.';
      return `<section class="weather" aria-label="Weather">
        <div class="weather-main">
          <div class="stepper inline">
            <button data-action="manual-temp" data-delta="-5" aria-label="Colder">−</button>
            <output aria-live="polite"><b>${temp(w.feelsLike)}</b><small>${esc(band.name)}</small></output>
            <button data-action="manual-temp" data-delta="5" aria-label="Warmer">+</button>
          </div>
        </div>
        <p class="weather-sub">${msg} ${!state.settings.location ? '<button class="link inline" data-action="view" data-view="settings">Set location</button>' : ''}</p>
      </section>`;
    }
    const sub = [];
    if (w.stale) sub.push(`Weather from ${timeLabel(w.fetchedAt)}`);
    if (weatherStatus === 'loading') sub.push('Updating…');
    return `<section class="weather" aria-label="Weather">
      <div class="weather-main">
        <div><b class="big">${temp(w.feelsLike)}</b><small>feels like, 7 AM–1 PM</small></div>
        <div><b>${w.rainChance}%</b><small>rain</small></div>
        <div><b>${esc(band.name)}</b><small>${esc(w.place || '')}</small></div>
      </div>
      <p class="weather-sub">${sub.map(esc).join(' · ')}${sub.length ? ' · ' : ''}${attribution}</p>
    </section>`;
  }

  function todayView() {
    const date = targetDate();
    const isToday = date === today();
    const next = nextOfficeDay(today());
    const when = isToday ? 'Today' : date === E.addDays(today(), 1) ? 'Tomorrow' : 'Next office day';
    const dateText = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
    const head = `<div class="head-row">
        <div><div class="date">${esc(when)} · ${esc(dateText)}</div><h1>${esc(dayName(date))}</h1></div>
      </div>
      <div class="seg day-seg" role="group" aria-label="Dress for">
        <button data-action="target" data-value="today" aria-pressed="${isToday}">Today</button>
        <button data-action="target" data-value="next" aria-pressed="${!isToday}">${esc(dayName(next))}</button>
      </div>`;
    const pantsList = owned('pants');
    if (!pantsList.length) {
      return `${head}${weatherStrip(date)}<div class="empty"><p>Add the pants you own to get an outfit.</p>
        <button class="btn" data-action="new" data-category="pants">Add pants</button></div>`;
    }
    const pants = currentPants(date);
    const flags = dayFlags(date);
    const result = compute(pants, date);
    const { o, label, planned, outdated } = shownOutfit(result, date, pants);
    const isWorn = !!planned;
    const wearLabel = isToday ? (isWorn ? 'Wearing this today' : 'Wear this') : `Set for ${dayName(date)}`;

    const picker = `<div class="section-label" id="pants-label">${isToday ? 'Today I’m wearing' : `On ${esc(dayName(date))} I’m wearing`}</div>
      <div class="pants" role="radiogroup" aria-labelledby="pants-label">${pantsList.map((p) =>
        `<button class="pant" role="radio" aria-checked="${p.id === pants.id}" data-action="pants" data-id="${esc(p.id)}">
          ${thumb(p, 'lg')}<span>${esc(p.name)}</span></button>`).join('')}</div>`;

    const toggles = `<div class="toggles">
      ${toggle('meeting', flags.meetingDay, 'Meeting day')}
      ${toggle('walk', flags.lunchWalk, 'Lunch walk')}
    </div>`;

    const pill = isWorn ? (isToday ? 'Worn today' : 'Planned') : '';
    const actions = outdated
      ? `<button class="btn block" data-action="unplan">Show a fresh pick</button>`
      : `<button class="btn block" data-action="wear" ${isWorn ? 'disabled' : ''}>${esc(wearLabel)}</button>
        <div class="actions-row">
          ${result.alternate ? `<button class="link" data-action="alternate">${shown === 'best' ? 'Show alternate' : 'Show best'}</button>` : '<span></span>'}
          ${isWorn ? `<button class="link" data-action="unplan">${isToday ? 'Undo' : 'Clear plan'}</button>` : o.shirt ? '<button class="link" data-action="swap">Swap one piece</button>' : ''}
        </div>`;
    return `${head}${weatherStrip(date)}${picker}${toggles}${outfitCard(o, label, pill)}
      <div class="actions">${actions}</div>`;
  }

  function outfitCard(o, label, pill) {
    // Every piece in wear order, belt and socks included. Accessories the closet
    // lacks get a placeholder row with a one-tap "I have these".
    const wanted = o.wanted || [];
    const rows = o.pieces.map((p) => ({ cat: p.category, html: `<li>${thumb(p)}<span><b>${esc(p.name)}</b><small>${esc(SINGULAR[p.category])}</small></span></li>` }));
    wanted.forEach((w) => {
      const name = `${w.color ? colorName(w.color)[0].toUpperCase() + colorName(w.color).slice(1) + ' ' : ''}${w.category === 'socks' ? 'socks' : 'belt'}`;
      const sw = w.color ? `style="--c:${SWATCH[w.color]}"` : '';
      rows.push({ cat: w.category, html: `<li class="wanted"><span class="thumb swatch want" ${sw} aria-hidden="true"></span>
        <span><b>${esc(name)}</b><small>Not in your closet</small></span>
        ${w.color ? `<button class="have" data-action="have" data-key="${esc(w.category)}" data-value="${esc(w.color)}">I have these</button>` : ''}</li>` });
    });
    if (!o.socks && o.socksLine) rows.push({ cat: 'socks', html: `<li><span class="thumb" aria-hidden="true"></span><span><b>${esc(o.socksLine)}</b><small>Socks</small></span></li>` });
    rows.sort((a, b) => E.WEAR_ORDER.indexOf(a.cat) - E.WEAR_ORDER.indexOf(b.cat));
    const shownMissing = o.missing.filter((m) => !wanted.some((w) => w.missing === m));
    return `<section class="card" aria-label="${esc(label)}">
      <div class="card-top"><span class="eyebrow">${esc(label)}</span>${pill ? `<span class="pill">${esc(pill)}</span>` : ''}</div>
      <ol class="pieces">${rows.map((r) => r.html).join('')}</ol>
      ${o.why.length ? `<ul class="why">${o.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      ${o.notes.length ? `<ul class="notes">${o.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      ${shownMissing.length ? `<div class="missing">${shownMissing.map((m) => `<span>${esc(m)}</span>`).join('')}</div>` : ''}
    </section>`;
  }

  function swapView() {
    const date = targetDate();
    const pants = currentPants(date);
    const result = compute(pants, date);
    const { o } = shownOutfit(result, date, pants);
    const slots = ['shirt', 'layers', 'outerwear', 'shoes'];
    const blocks = slots.map((slot) => {
      const opts = E.swapOptions(result, o, slot);
      if (!opts.length) return '';
      const name = (x) => (slot === 'layers' ? (x.layers.length ? x.layers.map((l) => l.name).join(' + ') : 'No layer') : x[slot] ? x[slot].name : 'None');
      return `<div class="section-label">${SLOT_LABEL[slot]}</div>
        <div class="list">${opts.map((x) => `<button class="row-btn" data-action="pick" data-key="${esc(outfitKey(x))}">
          <b>${esc(name(x))}</b><span>${x.score >= o.score ? 'Just as good' : `${x.score - o.score} pts`}</span></button>`).join('')}</div>`;
    }).join('');
    return `<div class="sheet-top"><button data-action="close">Cancel</button><span></span></div>
      <h2 class="detail-name" id="sheet-title" tabindex="-1">Swap one piece</h2>
      <p class="hint">Only swaps that keep every hard rule are listed.</p>
      ${blocks || '<p class="hint">Nothing else in your closet works with the rest of this outfit.</p>'}`;
  }

  // ----- closet -----

  function closetView() {
    const list = state.items.filter((i) => i.status === closetFilter);
    const groups = E.CATEGORIES.map((cat) => {
      const its = list.filter((i) => i.category === cat).sort((a, b) => a.name.localeCompare(b.name));
      if (!its.length) return '';
      return `<div class="section-label">${CATEGORY_LABEL[cat]}</div>
        <div class="grid">${its.map((i) => `<button class="tile" data-action="item" data-id="${esc(i.id)}">
          ${thumb(i, 'xl')}<span>${esc(i.name)}</span>${i.wearCount ? `<small>Worn ${i.wearCount}×</small>` : ''}</button>`).join('')}</div>`;
    }).join('');
    const counts = { owned: state.items.filter((i) => i.status === 'owned').length, wishlist: state.items.filter((i) => i.status === 'wishlist').length };
    return `<h1 class="page-title">Closet</h1>
      <div class="seg" role="group" aria-label="Show">
        <button data-action="filter" data-value="owned" aria-pressed="${closetFilter === 'owned'}">Owned · ${counts.owned}</button>
        <button data-action="filter" data-value="wishlist" aria-pressed="${closetFilter === 'wishlist'}">Wishlist · ${counts.wishlist}</button>
      </div>
      ${groups || `<div class="empty"><p>${closetFilter === 'owned' ? 'Nothing here yet.' : 'Your wishlist is empty.'}</p>
        <button class="btn" data-action="new">Add an item</button></div>`}`;
  }

  function newDraft(it, category) {
    if (it) {
      return { name: it.name, category: it.category, color: it.color, tags: it.tags.slice(), formality: it.formality, warmth: it.warmth, status: it.status, photo: undefined, tagText: '' };
    }
    const cat = category || 'shirt';
    const d = E.CATEGORY_DEFAULTS[cat];
    return { name: '', category: cat, color: 'white', tags: [], formality: d.formality, warmth: d.warmth, status: closetFilter, photo: undefined, tagText: '' };
  }

  function draftValid(d) { return !!d.name.trim(); }

  function formView() {
    const d = sheet.draft;
    const editing = !!sheet.id;
    const photo = d.photo !== undefined ? d.photo : (editing ? photos[sheet.id] : null);
    const suggested = Array.from(new Set(E.CATEGORY_DEFAULTS[d.category].tags.concat(d.tags)));
    return `<div class="sheet-top">
        <button data-action="close">Cancel</button>
        <button class="done" data-action="save" ${draftValid(d) ? '' : 'disabled'}>Save</button>
      </div>
      <h2 class="detail-name" id="sheet-title" tabindex="-1">${editing ? 'Edit item' : 'New item'}</h2>
      <div class="photo-row">
        <button class="photo-btn" data-action="photo" aria-label="${photo ? 'Change photo' : 'Add photo'}">
          ${photo ? `<img src="${photo}" alt="">` : '<span>+ Photo</span>'}
        </button>
        ${photo ? '<button class="link" data-action="photo-remove">Remove photo</button>' : ''}
      </div>
      <label class="field"><span>Name</span>
        <input type="text" data-field="name" value="${esc(d.name)}" placeholder="Gray Wildfang Empower trousers" maxlength="120" autocomplete="off" enterkeyhint="done">
      </label>
      <div class="field"><span id="f-cat">Category</span>
        <div class="chips" role="group" aria-labelledby="f-cat">${E.CATEGORIES.map((c) =>
          `<button class="chip" data-action="set" data-field="category" data-value="${c}" aria-pressed="${d.category === c}">${SINGULAR[c]}</button>`).join('')}</div>
      </div>
      <div class="field"><span id="f-color">Color · ${esc(colorName(d.color))}</span>
        <div class="swatches" role="group" aria-labelledby="f-color">${E.COLORS.map((c) =>
          `<button class="sw" style="--c:${SWATCH[c]}" data-action="set" data-field="color" data-value="${c}" aria-pressed="${d.color === c}" aria-label="${esc(colorName(c))}"></button>`).join('')}</div>
      </div>
      <div class="field"><span id="f-tags">Tags</span>
        <div class="chips" role="group" aria-labelledby="f-tags">${suggested.map((t) =>
          `<button class="chip" data-action="tag" data-value="${esc(t)}" aria-pressed="${d.tags.includes(t)}">${esc(t)}</button>`).join('')}</div>
        <div class="tag-add"><input type="text" data-field="tagText" value="${esc(d.tagText)}" placeholder="Add a tag" maxlength="40" autocomplete="off" aria-label="New tag">
          <button class="link" data-action="tag-add">Add</button></div>
      </div>
      <div class="field"><span id="f-form">Formality · ${FORMALITY[d.formality - 1]}</span>${seg('formality', [[1, '1'], [2, '2'], [3, '3']], d.formality, 'f-form')}</div>
      <div class="field"><span id="f-warm">Warmth · ${WARMTH[d.warmth]}</span>${seg('warmth', [[0, '0'], [1, '1'], [2, '2'], [3, '3']], d.warmth, 'f-warm')}</div>
      <div class="field"><span id="f-status">Status</span>${seg('status', [['owned', 'Owned'], ['wishlist', 'Wishlist']], d.status, 'f-status')}</div>
      <div class="form-actions"><button class="btn block" data-action="save" ${draftValid(d) ? '' : 'disabled'}>Save</button></div>`;
  }

  function saveDraft() {
    const d = sheet.draft;
    if (!draftValid(d)) return;
    const fields = {
      name: d.name.trim().slice(0, 120), category: d.category, color: d.color, tags: d.tags.slice(),
      formality: d.formality, warmth: d.warmth, status: d.status,
    };
    let id = sheet.id;
    if (id) {
      Object.assign(item(id), fields);
    } else {
      id = `item-${uid()}`;
      state.items.push(Object.assign({ id, wearCount: 0, lastWorn: null, photo: false }, fields));
    }
    if (d.photo !== undefined) {
      item(id).photo = !!d.photo;
      setPhoto(id, d.photo);
    }
    if (fields.category === 'pants' && fields.status === 'owned' && !sheet.id) state.lastPants = state.lastPants || id;
    shown = 'best';
    save();
    closetFilter = fields.status;
    openSheet({ type: 'item', id, fresh: !sheet.id });
    render();
  }

  function itemView() {
    const it = item(sheet.id);
    if (!it) return '';
    const c = E.compatibility(it, state.items, state.rules);
    const names = (arr) => arr.map((x) => esc(x.name)).join(', ');
    const facts = [
      SINGULAR[it.category], colorName(it.color), FORMALITY[it.formality - 1].toLowerCase(),
      `${WARMTH[it.warmth].toLowerCase()} warmth`,
    ].concat(it.tags).join(' · ');
    const works = c.never ? `<p class="never">${esc(c.never)}</p>` :
      `<div class="compat">
        <p><b>This works with:</b> ${c.worksWith.length ? names(c.worksWith) : '<span>nothing you own yet</span>'}</p>
        ${c.neverWith.length ? `<p><b>Never with:</b> ${names(c.neverWith)}</p>` : ''}
      </div>`;
    return `<div class="sheet-top">
        <button data-action="close">${sheet.fresh ? 'Done' : 'Close'}</button>
        <button data-action="edit" data-id="${esc(it.id)}">Edit</button>
      </div>
      <div class="item-hero">${thumb(it, 'hero')}</div>
      <h2 class="detail-name" id="sheet-title" tabindex="-1">${esc(it.name)}</h2>
      <p class="detail-cue">${esc(facts)}</p>
      ${sheet.fresh ? '<p class="saved">Saved.</p>' : ''}
      ${it.status === 'wishlist' ? `<button class="btn block buy" data-action="bought" data-id="${esc(it.id)}">I bought this</button>` : ''}
      ${works}
      ${it.status === 'owned' ? `<div class="stats three">
        <div class="stat"><b>${it.wearCount || 0}</b><small>times worn</small></div>
        <div class="stat"><b>${it.lastWorn ? esc(new Date(it.lastWorn + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })) : '–'}</b><small>last worn</small></div>
        <div class="stat"><b>${it.formality}</b><small>formality</small></div>
      </div>` : ''}
      <div class="detail-actions">
        ${it.status === 'owned' ? `<button class="link" data-action="to-wishlist" data-id="${esc(it.id)}">Move to wishlist</button>` : ''}
        <button class="link danger" data-action="delete" data-id="${esc(it.id)}">Delete</button>
      </div>`;
  }

  // ----- rules -----

  function ruleRow(r) {
    const weight = r.type === 'soft' ? `${r.weight > 0 ? '+' : ''}${r.weight}${r.recency ? '/day' : ''}` : 'Always';
    if (!rulesEdit) {
      return `<div class="rule${r.enabled ? '' : ' off'}">
        <div class="rule-head"><b>${esc(r.text)}</b><span class="rule-w">${r.enabled ? esc(weight) : 'Off'}</span></div>
        ${r.why ? `<p>${esc(r.why.replace('{days}', 'a few'))}</p>` : ''}
      </div>`;
    }
    return `<div class="rule edit${r.enabled ? '' : ' off'}">
      <div class="rule-head"><b>${esc(r.text)}</b>
        <button class="switch" data-action="rule-toggle" data-id="${esc(r.id)}" aria-pressed="${r.enabled}" aria-label="${r.enabled ? 'Turn off' : 'Turn on'}: ${esc(r.text)}"><i></i></button>
      </div>
      ${r.type === 'soft' ? `<div class="stepper small">
        <button data-action="weight" data-id="${esc(r.id)}" data-delta="-1" aria-label="Lower weight">−</button>
        <output>${esc(weight)}</output>
        <button data-action="weight" data-id="${esc(r.id)}" data-delta="1" aria-label="Raise weight">+</button>
      </div>` : ''}
      ${r.custom ? `<button class="link danger" data-action="rule-delete" data-id="${esc(r.id)}">Delete rule</button>` : ''}
    </div>`;
  }

  function rulesView() {
    const hard = state.rules.filter((r) => r.type === 'hard');
    const soft = state.rules.filter((r) => r.type === 'soft');
    const opt = (sel) => E.COLORS.map((c) => `<option value="${c}" ${c === sel ? 'selected' : ''}>${esc(colorName(c))}</option>`).join('');
    const add = rulesEdit ? `<div class="section-label">Add a color clash</div>
      <div class="clash-add">
        <span>Never</span>
        <select data-field="clashA" aria-label="First color">${opt(clashDraft.a)}</select>
        <span>with</span>
        <select data-field="clashB" aria-label="Second color">${opt(clashDraft.b)}</select>
        <button class="btn small" data-action="clash-add">Add</button>
      </div>
      <button class="link" data-action="rules-reset">Reset all rules to the defaults</button>` : '';
    return `<div class="title-row"><h1 class="page-title">Rules</h1>
        <button class="link strong" data-action="rules-edit">${rulesEdit ? 'Done' : 'Edit'}</button></div>
      <p class="hint">Hard rules remove a combination. Soft rules add or take away points. Rules match colors, categories and tags, so new pieces follow them automatically.</p>
      <div class="section-label">Hard rules</div><div class="rules">${hard.map(ruleRow).join('')}</div>
      <div class="section-label">Soft rules</div><div class="rules">${soft.map(ruleRow).join('')}</div>
      ${add}`;
  }

  // ----- settings -----

  function bandRow(b, i, sorted) {
    const upper = i > 0 ? sorted[i - 1].min : null;
    const c = state.settings.unit === 'C';
    const range = b.min == null ? `Below ${temp(upper)}` : upper == null ? `${temp(b.min)} and up`
      : c ? `${E.toC(b.min)} to under ${temp(upper)}` : `${temp(b.min)} to ${temp(upper - 1)}`;
    return `<div class="band">
      <div class="band-head"><b>${esc(b.name)}</b><span>${esc(range)}</span></div>
      <div class="band-controls">
        ${b.min != null ? `<div class="mini"><small>From</small><div class="stepper small">
          <button data-action="band-min" data-key="${esc(b.name)}" data-delta="-1" aria-label="${esc(b.name)}: lower">−</button>
          <output>${temp(b.min)}</output>
          <button data-action="band-min" data-key="${esc(b.name)}" data-delta="1" aria-label="${esc(b.name)}: higher">+</button></div></div>` : ''}
        <div class="mini"><small>Warmth needed</small><div class="stepper small">
          <button data-action="band-warmth" data-key="${esc(b.name)}" data-delta="-1" aria-label="${esc(b.name)}: less warmth">−</button>
          <output>${b.warmth || 0}</output>
          <button data-action="band-warmth" data-key="${esc(b.name)}" data-delta="1" aria-label="${esc(b.name)}: more warmth">+</button></div></div>
      </div>
    </div>`;
  }

  function settingsView() {
    const loc = state.settings.location;
    const sorted = state.bands.slice().sort((a, b) => (b.min == null ? -Infinity : b.min) - (a.min == null ? -Infinity : a.min));
    const results = cityResults === 'loading' ? '<p class="hint">Searching…</p>' :
      Array.isArray(cityResults) ? (cityResults.length ? `<div class="list">${cityResults.map((c, i) =>
        `<button class="row-btn" data-action="city" data-key="${i}"><b>${esc(c.name)}</b><span>Use</span></button>`).join('')}</div>` : '<p class="hint">No places found.</p>') : '';
    return `<h1 class="page-title">Settings</h1>
      <div class="section-label">Location</div>
      <p class="setting-now">${loc ? esc(loc.name) : 'Not set'}</p>
      <button class="btn block ghost" data-action="locate">Use my location</button>
      <div class="search"><input type="text" data-field="city" placeholder="Or search for a city" autocomplete="off" enterkeyhint="search" aria-label="City">
        <button class="link strong" data-action="city-search">Search</button></div>
      ${results}

      <div class="section-label" id="office-label">Office days</div>
      <div class="chips" role="group" aria-labelledby="office-label">${[1, 2, 3, 4, 5, 6, 0].map((d) =>
        `<button class="chip" data-action="office-day" data-value="${d}" aria-pressed="${officeDays().includes(d)}">${esc(WEEKDAYS[d])}</button>`).join('')}</div>
      <p class="hint">In the evening and on days you’re not in, Today plans your next office day.</p>

      <div class="section-label">Units</div>
      ${seg('unit', [['F', '°F'], ['C', '°C']], state.settings.unit)}

      <div class="section-label">Weather bands</div>
      <p class="hint">Uses the lowest feels-like temperature from 7 AM to 1 PM. Warmth needed is the total warmth of your layers and coat.</p>
      <div class="bands">${sorted.map(bandRow).join('')}</div>
      <div class="band"><div class="band-head"><b>Umbrella reminder</b><span>${state.settings.rainThreshold}% rain or more</span></div>
        <div class="stepper small left">
          <button data-action="rain" data-delta="-10" aria-label="Lower rain threshold">−</button>
          <output>${state.settings.rainThreshold}%</output>
          <button data-action="rain" data-delta="10" aria-label="Raise rain threshold">+</button></div></div>

      <div class="section-label">Evening reminder</div>
      <p class="hint">Home-screen web apps can’t send scheduled notifications, so this adds a repeating event to your calendar the evening before each office day (${esc(officeDays().map((d) => WEEKDAYS[(d + 6) % 7]).join(', '))}) to set the next day’s outfit. Its link opens the app.</p>
      <div class="remind"><input type="time" id="f-remind" value="${esc(state.settings.reminder)}" aria-label="Reminder time">
        <button class="btn small" data-action="remind">Add to Calendar</button></div>

      <div class="section-label">Closet data</div>
      <div class="list">
        <button class="row-btn" data-action="export"><b>Export closet</b><span>JSON</span></button>
        <button class="row-btn" data-action="import"><b>Import closet</b><span>Replaces everything</span></button>
        <button class="row-btn" data-action="setup"><b>First-launch questions</b><span>Ask again</span></button>
        <button class="row-btn" data-action="reset"><b>Start over</b><span>Back to the seed closet</span></button>
      </div>

      <div class="section-label">App</div>
      <div class="list">
        <div class="row-btn" style="cursor:default"><b>Version</b><span>${esc(E.VERSION)} · ${esc(new Date(`${E.RELEASED}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}</span></div>
        <button class="row-btn" data-action="check-update"><b>Check for updates</b><span>${updateReady ? 'Ready to install' : ''}</span></button>
      </div>
      <p class="hint foot">Everything stays on this device. The only network call is the weather.</p>`;
  }

  // ----- first launch -----

  function setupView() {
    const d = sheet.draft;
    return `<div class="sheet-top"><span></span><button class="done" data-action="setup-done">Done</button></div>
      <h2 class="detail-name" id="sheet-title" tabindex="-1">Three quick questions</h2>
      <p class="hint">So today’s outfit works with what you actually own.</p>

      <div class="q">
        <b>1. The sneakers you wear now</b>
        <p>Add them as owned shoes, so outfits work before the Winnys arrive.</p>
        ${toggle('setup-sneakers', d.sneakers, 'Add my current sneakers')}
        ${d.sneakers ? `<label class="field tight"><span>Name</span><input type="text" data-field="sneakerName" value="${esc(d.sneakerName)}" maxlength="120" autocomplete="off"></label>
          <div class="field tight"><span id="s-color">Color · ${esc(colorName(d.sneakerColor))}</span>
            <div class="swatches" role="group" aria-labelledby="s-color">${E.COLORS.map((c) =>
              `<button class="sw" style="--c:${SWATCH[c]}" data-action="set" data-field="sneakerColor" data-value="${c}" aria-pressed="${d.sneakerColor === c}" aria-label="${esc(colorName(c))}"></button>`).join('')}</div></div>` : ''}
      </div>

      <div class="q">
        <b>2. The gray Wildfang vest</b>
        <p>Is it a tailored suit vest that matches the gray trousers?</p>
        ${seg('vest', [['tailored', 'Yes, tailored'], ['quilted', 'No, it’s quilted']], d.vest)}
      </div>

      <div class="q">
        <b>3. Already own these?</b>
        <p>They’re on your wishlist. Turn on the ones you have.</p>
        ${toggle('setup-belt', d.belt, 'Cognac leather belt')}
        ${toggle('setup-charcoal', d.charcoal, 'Charcoal merino socks')}
        ${toggle('setup-navy', d.navy, 'Navy merino socks')}
      </div>
      <div class="form-actions"><button class="btn block" data-action="setup-done">Done</button></div>`;
  }

  function setupDraft() {
    const own = (id) => !!(item(id) && item(id).status === 'owned');
    const vest = item('seed-vest-gray-tailored');
    return {
      sneakers: !owned('shoes').length, sneakerName: 'Everyday sneakers', sneakerColor: 'white',
      vest: vest && vest.tags.includes('quilted-vest') ? 'quilted' : 'tailored',
      belt: own('seed-belt-cognac'), charcoal: own('seed-socks-charcoal'), navy: own('seed-socks-navy'),
    };
  }

  function finishSetup() {
    const d = sheet.draft;
    if (d.sneakers && d.sneakerName.trim()) {
      state.items.push({
        id: `item-${uid()}`, name: d.sneakerName.trim().slice(0, 120), category: 'shoes', color: d.sneakerColor,
        tags: ['sneaker'], formality: 2, warmth: 0, status: 'owned', photo: false, wearCount: 0, lastWorn: null,
      });
    }
    const vest = item('seed-vest-gray-tailored');
    if (vest) {
      vest.tags = vest.tags.filter((t) => t !== 'tailored-vest' && t !== 'quilted-vest')
        .concat(d.vest === 'quilted' ? 'quilted-vest' : 'tailored-vest');
      if (d.vest === 'quilted') { vest.formality = 1; vest.warmth = 2; }
    }
    [['seed-belt-cognac', d.belt], ['seed-socks-charcoal', d.charcoal], ['seed-socks-navy', d.navy]].forEach(([id, on]) => {
      if (item(id)) item(id).status = on ? 'owned' : 'wishlist';
    });
    state.setupDone = true;
    save();
    closeSheet();
  }

  // ---------- files ----------

  function saveFile(text, name, type, title) {
    // Downloads are unreliable in an iPhone home-screen app; the share sheet saves to Files instead.
    const touch = window.matchMedia && matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && typeof File === 'function') {
      const file = new File([text], name, { type });
      if (navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title }).catch((e) => {
          if (e && e.name !== 'AbortError') download(text, name, type);
        });
        return;
      }
    }
    download(text, name, type);
  }

  function download(text, name, type) {
    const blob = new Blob([text], { type: type || 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function exportData() {
    const out = {
      app: 'cohete', version: 1, seedVersion: state.seedVersion || 1, exportedAt: new Date().toISOString(),
      items: state.items, rules: state.rules, bands: state.bands, wornLog: state.wornLog,
      settings: { unit: state.settings.unit, rainThreshold: state.settings.rainThreshold },
      photos,
    };
    saveFile(JSON.stringify(out, null, 2), `closet-${today()}.json`, 'application/json', 'Closet backup');
  }

  function importData() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.hidden = true;
    document.body.appendChild(input);
    input.onchange = () => {
      const file = input.files[0];
      input.remove();
      if (!file) return;
      file.text().then((text) => {
        const raw = JSON.parse(text);
        const { closet, dropped } = E.normalize(raw);
        if (!closet.items.length) throw new Error('nothing usable');
        const note = dropped ? ` ${dropped} entr${dropped === 1 ? 'y' : 'ies'} can’t be read and will be skipped.` : '';
        if (!confirm(`Replace your closet, rules and history with this file?${note}`)) return;
        state = Object.assign(state, closet, {
          rules: closet.rules.length ? closet.rules : fromSeed().rules,
          bands: closet.bands.length ? closet.bands : fromSeed().bands,
          setupDone: true,
        });
        const from = Number.isInteger(raw.seedVersion) ? raw.seedVersion : 1;
        if (from < (seed.seedVersion || 1)) Object.assign(state, E.upgrade(state, seed, from));
        state.seedVersion = Math.max(from, seed.seedVersion || 1);
        if (raw.settings) {
          if (raw.settings.unit === 'C' || raw.settings.unit === 'F') state.settings.unit = raw.settings.unit;
          if (Number.isFinite(raw.settings.rainThreshold)) state.settings.rainThreshold = raw.settings.rainThreshold;
        }
        const ids = new Set(state.items.map((i) => i.id));
        const incoming = raw.photos && typeof raw.photos === 'object' ? raw.photos : {};
        return photoTx('readwrite', (s) => s.clear()).catch(() => {}).then(() => {
          photos = {};
          return Promise.all(Object.keys(incoming)
            .filter((id) => ids.has(id) && typeof incoming[id] === 'string' && incoming[id].startsWith('data:image/'))
            .map((id) => setPhoto(id, incoming[id])));
        }).then(() => {
          shown = 'best';
          save();
          render();
          toast('Closet restored');
        });
      }).catch(() => toast('That file isn’t a closet backup'));
    };
    input.click();
  }

  function reminder(time) {
    const [hh, mm] = time.split(':');
    const start = today().replace(/-/g, '') + `T${hh}${mm}00`;
    const url = location.href.split('#')[0].split('?')[0];
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Cohete//Outfit picker//EN', 'BEGIN:VEVENT',
      `UID:cohete-${uid()}@local`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${start}`, 'DURATION:PT5M', `RRULE:FREQ=WEEKLY;BYDAY=${officeDays().map((d) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][(d + 6) % 7]).join(',')}`,
      'SUMMARY:Set tomorrow’s outfit', `URL:${url}`, `DESCRIPTION:Open ${url}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Set tomorrow’s outfit', 'TRIGGER:PT0M', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    state.settings.reminder = time;
    save();
    saveFile(ics, 'outfit-reminder.ics', 'text/calendar', 'Outfit reminder');
  }

  // ---------- events ----------

  function bandByName(name) { return state.bands.find((b) => b.name === name); }

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const id = el.dataset.id;
    const delta = Number(el.dataset.delta);

    switch (el.dataset.action) {
      case 'view':
        view = el.dataset.view;
        render();
        window.scrollTo(0, 0);
        break;
      case 'target':
        targetMode = el.dataset.value;
        shown = 'best';
        render();
        break;
      case 'unplan':
        unplan(targetDate());
        break;
      case 'pants':
        pantsChoice[targetDate()] = id;
        state.lastPants = id;
        shown = 'best';
        save();
        render();
        break;
      case 'meeting':
        dayFlags(targetDate()).meetingDay = !dayFlags(targetDate()).meetingDay;
        shown = 'best';
        save();
        render();
        break;
      case 'walk':
        dayFlags(targetDate()).lunchWalk = !dayFlags(targetDate()).lunchWalk;
        shown = 'best';
        save();
        render();
        break;
      case 'manual-temp':
        state.manualTemp = Math.max(-20, Math.min(110, state.manualTemp + delta));
        shown = 'best';
        save();
        render();
        break;
      case 'alternate':
        shown = shown === 'best' ? 'alternate' : 'best';
        render();
        break;
      case 'wear': {
        const date = targetDate();
        const pants = currentPants(date);
        wear(shownOutfit(compute(pants, date), date, pants).o, date);
        break;
      }
      case 'swap':
        openSheet({ type: 'swap' });
        break;
      case 'pick':
        shown = el.dataset.key;
        closeSheet();
        break;
      case 'filter':
        closetFilter = el.dataset.value;
        render();
        break;
      case 'new':
        openSheet({ type: 'form', draft: newDraft(null, el.dataset.category), id: null });
        break;
      case 'item':
        openSheet({ type: 'item', id });
        break;
      case 'edit':
        openSheet({ type: 'form', draft: newDraft(item(id)), id });
        break;
      case 'bought':
        item(id).status = 'owned';
        save();
        renderSheet();
        render();
        toast('Moved to your closet');
        break;
      case 'to-wishlist':
        item(id).status = 'wishlist';
        save();
        renderSheet();
        render();
        break;
      case 'delete':
        if (!confirm(`Delete “${item(id).name}”?`)) return;
        state.items = state.items.filter((i) => i.id !== id);
        setPhoto(id, null);
        if (state.lastPants === id) state.lastPants = null;
        shown = 'best';
        save();
        closeSheet();
        break;
      case 'close':
        if (sheet && sheet.type === 'form' && sheet.id && item(sheet.id)) openSheet({ type: 'item', id: sheet.id });
        else closeSheet();
        break;
      case 'save':
        saveDraft();
        break;
      case 'set': {
        const f = el.dataset.field;
        const raw = el.dataset.value;
        if (sheet && sheet.type === 'form') {
          const d = sheet.draft;
          const v = f === 'formality' || f === 'warmth' ? Number(raw) : raw;
          if (f === 'category' && v !== d.category && !sheet.id) {
            const def = E.CATEGORY_DEFAULTS[v];
            d.formality = def.formality;
            d.warmth = def.warmth;
            d.tags = d.tags.filter((t) => def.tags.includes(t));
          }
          d[f] = v;
          renderSheet();
        } else if (sheet && sheet.type === 'setup') {
          sheet.draft[f] = raw;
          renderSheet();
        } else if (f === 'unit') {
          state.settings.unit = raw;
          save();
          render();
        }
        break;
      }
      case 'tag': {
        const d = sheet.draft;
        const t = el.dataset.value;
        d.tags = d.tags.includes(t) ? d.tags.filter((x) => x !== t) : d.tags.concat(t);
        renderSheet();
        break;
      }
      case 'tag-add': {
        const d = sheet.draft;
        const t = d.tagText.trim().toLowerCase().replace(/\s+/g, '-');
        if (t && !d.tags.includes(t)) d.tags.push(t);
        d.tagText = '';
        renderSheet();
        break;
      }
      case 'photo': {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.hidden = true;
        document.body.appendChild(input);
        input.onchange = () => {
          const file = input.files[0];
          input.remove();
          if (!file || !sheet || sheet.type !== 'form') return;
          resize(file).then((url) => { sheet.draft.photo = url; renderSheet(); })
            .catch(() => toast('Couldn’t read that photo'));
        };
        input.click();
        break;
      }
      case 'photo-remove':
        sheet.draft.photo = null;
        renderSheet();
        break;
      case 'rules-edit':
        rulesEdit = !rulesEdit;
        render();
        break;
      case 'rule-toggle': {
        const r = state.rules.find((x) => x.id === id);
        r.enabled = !r.enabled;
        shown = 'best';
        save();
        render();
        break;
      }
      case 'weight': {
        const r = state.rules.find((x) => x.id === id);
        r.weight = Math.max(-20, Math.min(20, r.weight + delta));
        shown = 'best';
        save();
        render();
        break;
      }
      case 'rule-delete':
        state.rules = state.rules.filter((x) => x.id !== id);
        save();
        render();
        break;
      case 'clash-add': {
        const { a, b } = clashDraft;
        if (a === b) { toast('Pick two different colors'); return; }
        state.rules.push({
          id: `U-${uid()}`, type: 'hard', kind: 'clash', enabled: true, custom: true,
          a: { color: a }, b: { color: b },
          text: `Never ${colorName(a)} with ${colorName(b)}.`, why: 'Your rule.',
        });
        shown = 'best';
        save();
        render();
        toast('Rule added');
        break;
      }
      case 'rules-reset':
        if (!confirm('Reset every rule to the defaults? Your own clashes will be removed.')) return;
        state.rules = fromSeed().rules;
        shown = 'best';
        save();
        render();
        break;
      case 'locate':
        useDeviceLocation();
        break;
      case 'city-search': {
        const input = app.querySelector('[data-field="city"]');
        searchCity(input ? input.value : '');
        break;
      }
      case 'city': {
        const c = cityResults[Number(el.dataset.key)];
        state.settings.location = { mode: 'city', name: c.name, lat: c.lat, lon: c.lon };
        cityResults = null;
        save();
        fetchWeather(true);
        render();
        toast(`Weather for ${c.name}`);
        break;
      }
      case 'band-min': {
        const b = bandByName(el.dataset.key);
        const step = state.settings.unit === 'C' ? 2 : 1; // about 1°C
        b.min += delta * step;
        save();
        render();
        break;
      }
      case 'band-warmth': {
        const b = bandByName(el.dataset.key);
        b.warmth = Math.max(0, Math.min(8, (b.warmth || 0) + delta));
        save();
        render();
        break;
      }
      case 'rain':
        state.settings.rainThreshold = Math.max(10, Math.min(100, state.settings.rainThreshold + delta));
        save();
        render();
        break;
      case 'remind': {
        const input = document.getElementById('f-remind');
        reminder(input && /^\d{2}:\d{2}$/.test(input.value) ? input.value : '20:00');
        break;
      }
      case 'export':
        exportData();
        break;
      case 'import':
        importData();
        break;
      case 'setup':
        openSheet({ type: 'setup', draft: setupDraft() });
        break;
      case 'reset':
        if (!confirm('Start over with the seed closet? Your items, photos, rules and history will be erased.')) return;
        state = Object.assign(fromSeed(), { settings: state.settings, weather: state.weather });
        photoTx('readwrite', (s) => s.clear()).catch(() => {});
        photos = {};
        shown = 'best';
        save();
        render();
        openSheet({ type: 'setup', draft: setupDraft() });
        break;
      case 'setup-sneakers':
      case 'setup-belt':
      case 'setup-charcoal':
      case 'setup-navy': {
        const key = el.dataset.action.slice(6);
        sheet.draft[key] = !sheet.draft[key];
        renderSheet();
        break;
      }
      case 'have': {
        const cat = el.dataset.key;
        const color = el.dataset.value;
        const wish = state.items.find((i) => i.category === cat && i.color === color && i.status === 'wishlist');
        if (wish) wish.status = 'owned';
        else {
          state.items.push({
            id: `item-${uid()}`, name: `${colorName(color)[0].toUpperCase()}${colorName(color).slice(1)} ${cat === 'socks' ? 'socks' : 'belt'}`,
            category: cat, color, tags: [], formality: 2, warmth: E.CATEGORY_DEFAULTS[cat].warmth, status: 'owned',
            photo: false, wearCount: 0, lastWorn: null,
          });
        }
        save();
        render();
        toast(`Added ${wish ? wish.name : `${colorName(color)} ${cat}`} to your closet`);
        break;
      }
      case 'office-day': {
        const d = Number(el.dataset.value);
        const days = officeDays();
        if (days.includes(d) && days.length === 1) { toast('Keep at least one office day'); return; }
        state.settings.officeDays = days.includes(d) ? days.filter((x) => x !== d) : days.concat(d).sort();
        targetMode = defaultMode();
        shown = 'best';
        save();
        render();
        break;
      }
      case 'apply-update':
        applyUpdate();
        break;
      case 'check-update':
        checkForUpdate();
        break;
      case 'setup-done':
        finishSetup();
        break;
    }
  });

  sheetEl.addEventListener('input', (ev) => {
    const f = ev.target.dataset.field;
    if (!f || !sheet) return;
    sheet.draft[f] = ev.target.value;
    if (sheet.type === 'form') {
      sheetEl.querySelectorAll('[data-action="save"]').forEach((b) => { b.disabled = !draftValid(sheet.draft); });
    }
  });

  sheetEl.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !ev.target.dataset.field || !sheet) return;
    ev.preventDefault();
    if (ev.target.dataset.field === 'tagText') sheetEl.querySelector('[data-action="tag-add"]').click();
    else if (sheet.type === 'form') saveDraft();
  });

  app.addEventListener('change', (ev) => {
    const f = ev.target.dataset.field;
    if (f === 'clashA') clashDraft.a = ev.target.value;
    if (f === 'clashB') clashDraft.b = ev.target.value;
  });

  app.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.dataset.field === 'city') {
      ev.preventDefault();
      searchCity(ev.target.value);
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && sheet && sheet.type !== 'setup') closeSheet();
  });

  // A new day resets the toggles and the shown outfit; an hour-old forecast is refreshed.
  function checkDay() {
    const t = today();
    if (t !== lastToday) {
      lastToday = t;
      targetMode = defaultMode();
      pantsChoice = {};
      refreshCounts();
      save();
      shown = 'best';
      if (!sheet) render();
    }
    fetchWeather(false);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });
  window.addEventListener('online', () => fetchWeather(false));
  setInterval(checkDay, 60000);

  // ---------- updates ----------
  //
  // The service worker serves the cached app, then fetches new files in the
  // background. When a new version takes over, show a banner to reload into it
  // (never on the very first install, and never by itself while you're editing).

  let swReg = null;
  let updateReady = false;
  const banner = document.createElement('div');
  banner.className = 'update';
  banner.hidden = true;
  banner.setAttribute('role', 'status');
  document.body.appendChild(banner);

  function showUpdate() {
    updateReady = true;
    banner.innerHTML = '<span>A new version of Cohete is ready</span><button data-action="apply-update">Reload</button>';
    banner.hidden = false;
    if (view === 'settings' && !sheet) render();
  }

  function applyUpdate() {
    if (sheet && sheet.type === 'form' && !confirm('Reload now? The item you’re editing won’t be saved.')) return;
    location.reload();
  }

  function checkForUpdate() {
    if (updateReady) { applyUpdate(); return; }
    if (!swReg) { toast(`You have ${E.VERSION}`); return; }
    swReg.update().then(() => {
      if (swReg.installing || swReg.waiting) toast('Downloading the update…');
      else toast(`Up to date · ${E.VERSION}`);
    }).catch(() => toast('Can’t check while offline'));
  }

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) showUpdate(); });
    navigator.serviceWorker.register('sw.js').then((reg) => {
      swReg = reg;
      // Look for a new version whenever the app comes back to the front.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
  }

  // ---------- start ----------

  Promise.all([
    fetch('seed.json').then((r) => r.json()),
    loadPhotos(),
  ]).then(([s, p]) => {
    seed = s;
    photos = p;
    state = load() || fromSeed();
    if ((state.seedVersion || 1) < (seed.seedVersion || 1)) {
      Object.assign(state, E.upgrade(state, seed, state.seedVersion || 1), { seedVersion: seed.seedVersion });
    }
    if (!state.rules.length) state.rules = fromSeed().rules;
    if (!state.bands.length) state.bands = fromSeed().bands;
    refreshCounts();
    save();
    render();
    if (!state.setupDone) openSheet({ type: 'setup', draft: setupDraft() });
    fetchWeather(false);
  }).catch(() => {
    app.innerHTML = '<div class="empty"><p>Couldn’t start. Check your connection and reload once; after that it works offline.</p></div>';
  });
})();
