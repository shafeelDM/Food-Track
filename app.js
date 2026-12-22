'use strict';

(() => {
  const STORAGE_KEY = 'food-tracker-simple-v1';
  const DAY_STARTS_AT = 4; // a 1 am snack belongs to the evening before
  const HISTORY_PAGE = 30;
  const BACKUP_REMINDER_DAYS = 14;

  /* ---------- Scales. Every one runs 0 = fine to 3 = worst. ---------- */

  const SYMPTOMS = {
    fog: {
      label: 'Brain fog',
      levels: [
        ['Clear', 'Thinking at my normal speed.'],
        ['Slight', 'A bit slow, but I got through what I planned.'],
        ['Foggy', 'Rereading things and losing my train of thought.'],
        ['Heavy', "Couldn't follow a page or a conversation."],
      ],
    },
    gut: {
      label: 'Gut discomfort',
      levels: [
        ['None', "Didn't notice my gut at all."],
        ['Slight', 'Noticed it, but it was easy to ignore.'],
        ['Medium', 'It kept pulling my attention.'],
        ['Bad', 'It changed what I did, or I had to lie down.'],
      ],
    },
    focus: {
      label: 'Trouble focusing',
      levels: [
        ['None', 'Could stay on one thing for 45 minutes or more.'],
        ['Slight', 'Drifted off after about 20 to 45 minutes.'],
        ['Medium', 'Drifted off in under 20 minutes.'],
        ['Bad', "Couldn't start, or couldn't stay with anything."],
      ],
    },
  };

  const STOOL = [
    null,
    'Hard, separate lumps',
    'Lumpy sausage',
    'Sausage with cracks',
    'Smooth and soft',
    'Soft blobs, clear edges',
    'Mushy, ragged edges',
    'Watery, no solid pieces',
  ];

  const AFTER = { better: 'Better', same: 'Same', worse: 'Worse' };
  const EXERCISE = { none: 'None', light: 'Light', hard: 'Hard' };
  const SLEEP = { 4: '4 or less', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9+' };

  /* ---------- Small helpers ---------- */

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const pad = (n) => String(n).padStart(2, '0');
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const tidy = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

  // Times are stored as plain wall-clock text ("2026-12-22T14:05"), so an entry
  // keeps the time you saw on the clock even if you change time zone.
  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const stamp = (d = new Date()) => `${dateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isStamp = (s) =>
    typeof s === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) &&
    !Number.isNaN(new Date(s).getTime()) &&
    stamp(new Date(s)).slice(0, 10) === s.slice(0, 10);
  const isDay = (s) => typeof s === 'string' && isStamp(`${s}T12:00`);
  const noon = (day) => new Date(`${day}T12:00`);
  const shiftDay = (day, by) => {
    const d = noon(day);
    d.setDate(d.getDate() + by);
    return dateKey(d);
  };
  const dayOf = (at) =>
    Number(at.slice(11, 13)) < DAY_STARTS_AT ? shiftDay(at.slice(0, 10), -1) : at.slice(0, 10);
  const today = () => dayOf(stamp());
  const clock = (at) =>
    new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const xOf = (at) => {
    const mins = Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
    return `${((((mins - DAY_STARTS_AT * 60 + 1440) % 1440) / 1440) * 100).toFixed(2)}%`;
  };

  const parseIngredients = (text) => [
    ...new Set(
      String(text ?? '')
        .split(/[,;\n]/)
        .map((s) => tidy(s, 60).toLowerCase())
        .filter(Boolean)
    ),
  ];

  /* ---------- Storage ---------- */

  const emptyState = () => ({
    version: 1,
    meals: [],
    entries: [],
    days: {},
    symptom: 'fog',
    lastBackup: null,
  });

  const level = (v) => (Number.isInteger(v) && v >= 0 && v <= 3 ? v : null);
  const safeId = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : uid());
  const list = (v) => (Array.isArray(v) ? parseIngredients(v.join(',')) : []);

  function cleanEntry(e) {
    if (!e || !isStamp(e.at)) return null;
    const base = { id: safeId(e.id), type: e.type, at: e.at, note: tidy(e.note, 500) };
    if (e.type === 'food') {
      const name = tidy(e.name, 80);
      return name ? { ...base, name, ingredients: list(e.ingredients) } : null;
    }
    if (e.type === 'bowel') {
      return STOOL[e.stool]
        ? { ...base, stool: Number(e.stool), after: Object.hasOwn(AFTER, e.after) ? e.after : null }
        : null;
    }
    if (e.type === 'feel') {
      const f = { fog: level(e.fog), gut: level(e.gut), focus: level(e.focus) };
      return Object.values(f).some((v) => v !== null) ? { ...base, ...f } : null;
    }
    return e.type === 'urge' ? base : null;
  }

  function cleanDay(d) {
    const out = {};
    if (Object.hasOwn(SLEEP, d?.sleep)) out.sleep = Number(d.sleep);
    if (Object.hasOwn(EXERCISE, d?.exercise)) out.exercise = d.exercise;
    const unusual = tidy(d?.unusual, 200);
    if (unusual) out.unusual = unusual;
    return out;
  }

  // Used for both saved data and backup files. Returns null if it isn't ours.
  function readState(raw) {
    if (!raw || raw.version !== 1 || !Array.isArray(raw.entries) || !Array.isArray(raw.meals)) {
      return null;
    }
    const next = emptyState();
    let skipped = 0;
    const seen = new Set();
    for (const e of raw.entries) {
      const clean = cleanEntry(e);
      if (!clean) {
        skipped++;
        continue;
      }
      if (seen.has(clean.id)) clean.id = uid();
      seen.add(clean.id);
      next.entries.push(clean);
    }
    for (const m of raw.meals) {
      const name = tidy(m?.name, 80);
      if (name) next.meals.push({ id: safeId(m.id), name, ingredients: list(m.ingredients) });
      else skipped++;
    }
    for (const [day, d] of Object.entries(raw.days ?? {})) {
      const clean = cleanDay(d);
      if (isDay(day) && Object.keys(clean).length) next.days[day] = clean;
    }
    if (Object.hasOwn(SYMPTOMS, raw.symptom)) next.symptom = raw.symptom;
    if (typeof raw.lastBackup === 'string' && !Number.isNaN(Date.parse(raw.lastBackup))) {
      next.lastBackup = raw.lastBackup;
    }
    return { state: next, skipped };
  }

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch {
      showBanner("This browser is blocking storage, so nothing you log will be kept. Turn off private browsing or allow site data.");
      return emptyState();
    }
    if (!raw) return emptyState();
    let result = null;
    try {
      result = readState(JSON.parse(raw));
    } catch {
      /* handled below */
    }
    if (result && !result.skipped) return result.state;
    // Never overwrite something we couldn't fully read: keep the original aside.
    try {
      localStorage.setItem(`${STORAGE_KEY}-unreadable-${Date.now()}`, raw);
    } catch {
      /* no room for a copy */
    }
    showBanner(
      result
        ? `${plural(result.skipped, 'saved item')} couldn't be read. The original data was kept in this browser's storage.`
        : "Your saved data couldn't be read. The original was kept in this browser's storage. If you have a backup, restore it from the Backup tab."
    );
    return result ? result.state : emptyState();
  }

  let savedOk = true;

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (!savedOk) $('#banner').hidden = true;
      savedOk = true;
    } catch {
      savedOk = false;
      showBanner("That didn't save. This device may be out of space. Download a backup now so you don't lose anything.");
    }
  }

  function showBanner(text) {
    const el = $('#banner');
    el.textContent = text;
    el.hidden = false;
  }

  let state = load();
  let tab = 'today';
  let openDay = null;
  let historyShown = HISTORY_PAGE;

  const findEntry = (id) => state.entries.find((e) => e.id === id);
  const findMeal = (id) => state.meals.find((m) => m.id === id);
  const entriesOn = (day) =>
    state.entries
      .filter((e) => dayOf(e.at) === day)
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  function commit() {
    save();
    render();
  }

  function addEntry(entry) {
    state.entries.push(entry);
    commit();
    navigator.storage?.persist?.().catch(() => {});
  }

  function removeEntry(id) {
    state.entries = state.entries.filter((e) => e.id !== id);
    commit();
  }

  /* ---------- Markers: the same four shapes on buttons, lists and timelines ---------- */

  const BAR = [3, 8, 13, 18];
  const shape = {
    food: () => '<circle class="m-food" r="5.5"/>',
    bowel: () => '<path class="m-bowel" d="M0-7 7 0 0 7-7 0z"/>',
    urge: () => '<path class="m-urge" d="M0-6 6.5 5.5H-6.5z"/>',
    feel: (score = 2) => {
      const h = BAR[score];
      return `<path class="m-feel" d="M-3.5 0V${-h + 2}q0-2 2-2h3q2 0 2 2V0z"/>`;
    },
  };
  const marker = (type) =>
    `<svg class="marker" viewBox="-9 -9 18 18" width="18" height="18" aria-hidden="true">${
      type === 'feel' ? `<g transform="translate(0 6.5)">${shape.feel()}</g>` : shape[type]()
    }</svg>`;

  const TICKS = [
    [6, '6 am'],
    [12, 'Noon'],
    [18, '6 pm'],
    [0, 'Midnight'],
  ];
  const tickX = (h) => xOf(`2000-01-01T${pad(h)}:00`);

  const axis = () =>
    `<svg class="axis" width="100%" height="16" aria-hidden="true">${TICKS.map(
      ([h, label]) => `<text x="${tickX(h)}" y="12" text-anchor="middle">${label}</text>`
    ).join('')}</svg>`;

  // One day, 4 am to 4 am: meals on top, bowel movements and urges in the
  // middle, and the chosen symptom as bars along the bottom.
  function strip(day, entries, showNow = false) {
    const at = (e, y, body, title) =>
      `<svg x="${xOf(e.at)}" y="${y}" overflow="visible"><title>${esc(title)}</title>${body}</svg>`;
    const s = state.symptom;
    const marks = [
      ...entries
        .filter((e) => e.type === 'feel' && e[s] !== null)
        .map((e) => at(e, 58, shape.feel(e[s]), `${clock(e.at)}, ${SYMPTOMS[s].label} ${e[s]}`)),
      ...entries
        .filter((e) => e.type === 'food')
        .map((e) => at(e, 10, shape.food(), `${clock(e.at)}, ${e.name}`)),
      ...entries
        .filter((e) => e.type === 'bowel' || e.type === 'urge')
        .map((e) => at(e, 28, shape[e.type](), `${clock(e.at)}, ${entryTitle(e)}`)),
    ];
    const grid = TICKS.map(
      ([h]) => `<line class="grid" x1="${tickX(h)}" x2="${tickX(h)}" y1="0" y2="58"/>`
    ).join('');
    const now = showNow
      ? `<line class="now" x1="${xOf(stamp())}" x2="${xOf(stamp())}" y1="0" y2="58"/>`
      : '';
    return `<svg class="strip" width="100%" height="58" role="img" aria-label="${esc(
      describeDay(entries)
    )}">${grid}${now}${marks.join('')}</svg>`;
  }

  function worst(entries, key) {
    const scores = entries.filter((e) => e.type === 'feel' && e[key] !== null).map((e) => e[key]);
    return scores.length ? Math.max(...scores) : null;
  }

  function describeDay(entries) {
    if (!entries.length) return 'Nothing logged';
    const n = (t) => entries.filter((e) => e.type === t).length;
    const parts = [];
    if (n('food')) parts.push(plural(n('food'), 'food entry', 'food entries'));
    if (n('bowel')) parts.push(plural(n('bowel'), 'bowel movement'));
    if (n('urge')) parts.push(plural(n('urge'), 'urge'));
    const w = worst(entries, state.symptom);
    if (w !== null) parts.push(`worst ${SYMPTOMS[state.symptom].label.toLowerCase()} ${w} out of 3`);
    return parts.join(', ') || 'Feelings logged';
  }

  /* ---------- Entries as text ---------- */

  function entryTitle(e) {
    if (e.type === 'food') return e.name;
    if (e.type === 'bowel') return 'Bowel movement';
    if (e.type === 'urge') return 'Urge';
    return Object.keys(SYMPTOMS)
      .filter((k) => e[k] !== null)
      .map((k, i) => `${i ? SYMPTOMS[k].label.toLowerCase() : SYMPTOMS[k].label} ${e[k]}`)
      .join(', ');
  }

  function entryDetail(e) {
    const parts = [];
    if (e.type === 'food' && e.ingredients.length) parts.push(e.ingredients.join(', '));
    if (e.type === 'bowel') {
      parts.push(`Type ${e.stool}: ${STOOL[e.stool].toLowerCase()}`);
      if (e.after) parts.push(`Felt ${AFTER[e.after].toLowerCase()} after`);
    }
    if (e.note) parts.push(e.note);
    return parts.join('. ');
  }

  const entryList = (entries) =>
    `<ul class="entries">${entries
      .map((e) => {
        const detail = entryDetail(e);
        return `<li><button type="button" class="entry" data-act="edit" data-id="${esc(e.id)}">
          <time>${esc(clock(e.at))}</time>${marker(e.type)}
          <span class="what"><strong>${esc(entryTitle(e))}</strong>${
            detail ? `<span>${esc(detail)}</span>` : ''
          }</span></button></li>`;
      })
      .join('')}</ul>`;

  /* ---------- Views ---------- */

  const chips = (name, options, current, cls = '') =>
    `<div class="chips ${cls}">${Object.entries(options)
      .map(
        ([value, label]) =>
          `<label><input type="radio" name="${name}" value="${value}" ${
            String(current ?? '') === value ? 'checked data-on="1"' : ''
          }/><span>${label}</span></label>`
      )
      .join('')}</div>`;

  function dailyForm(day) {
    const d = state.days[day] ?? {};
    return `<div class="daily" data-day="${day}">
      <fieldset><legend>Hours of sleep the night before</legend>${chips(
        `sleep-${day}`,
        { ...SLEEP, 4: '≤4' },
        d.sleep,
        'six'
      )}</fieldset>
      <fieldset><legend>Exercise</legend>${chips(`exercise-${day}`, EXERCISE, d.exercise, 'three')}
        <p class="hint">Light is a walk. Hard gets you out of breath.</p></fieldset>
      <label class="field"><span>Anything unusual?</span>
        <input type="text" id="unusual-${day}" name="unusual" maxlength="200" autocomplete="off"
          placeholder="Stress, illness, travel, new medicine" value="${esc(d.unusual)}"/></label>
    </div>`;
  }

  function backupReminder() {
    if (state.entries.length < 10) return '';
    const age = state.lastBackup ? (Date.now() - Date.parse(state.lastBackup)) / 864e5 : Infinity;
    if (age < BACKUP_REMINDER_DAYS) return '';
    return `<p class="reminder">${
      state.lastBackup ? `Your last backup was ${Math.floor(age)} days ago.` : "You haven't made a backup yet."
    } <button type="button" class="link" data-act="download">Back up now</button></p>`;
  }

  function todayView() {
    const day = today();
    const entries = entriesOn(day);
    const meals = state.meals
      .map(
        (m) =>
          `<button type="button" class="meal" data-act="eat" data-id="${esc(m.id)}">${esc(m.name)}</button>`
      )
      .join('');
    return `
      <header><h1>${esc(
        noon(day).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
      )}</h1></header>
      <div class="tray">${strip(day, entries, true)}${axis()}</div>

      <section aria-labelledby="h-food">
        <div class="head"><h2 id="h-food">${marker('food')}What did you eat?</h2>${
          state.meals.length
            ? '<button type="button" class="link" data-act="meals">Edit meals</button>'
            : ''
        }</div>
        ${
          state.meals.length
            ? ''
            : '<p class="hint">Save a meal you eat often, with what’s in it, and logging it takes one tap.</p>'
        }
        <div class="meals">${meals}
          ${state.meals.length ? '' : '<button type="button" class="meal" data-act="new-meal">Add a usual meal</button>'}
          <button type="button" class="meal other" data-act="new-food">Something else</button></div>
      </section>

      <section class="logs" aria-label="Log something">
        <button type="button" data-act="new-feel">${marker('feel')}How I feel</button>
        <button type="button" data-act="new-bowel">${marker('bowel')}Bowel movement</button>
        <button type="button" data-act="urge">${marker('urge')}Urge</button>
      </section>

      <section aria-labelledby="h-daily"><h2 id="h-daily">Once a day</h2>${dailyForm(day)}</section>

      <section aria-labelledby="h-log"><h2 id="h-log">Logged today</h2>${
        entries.length
          ? entryList(entries)
          : '<p class="hint">Nothing yet. Tap an entry here later to change or delete it.</p>'
      }</section>
      ${backupReminder()}`;
  }

  function historyView() {
    const end = today();
    const all = [...state.entries.map((e) => dayOf(e.at)), ...Object.keys(state.days)].sort();
    const first = all[0] && all[0] < end ? all[0] : end;
    const byDay = new Map();
    for (const e of state.entries) {
      const d = dayOf(e.at);
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(e);
    }
    const rows = [];
    let day = end;
    while (day >= first && rows.length < historyShown) {
      const entries = (byDay.get(day) ?? []).sort((a, b) => (a.at < b.at ? -1 : 1));
      const w = worst(entries, state.symptom);
      const open = openDay === day;
      const d = noon(day);
      rows.push(`<li>
        <button type="button" class="day" data-act="day" data-id="${day}" aria-expanded="${open}">
          <span class="date"><strong>${esc(d.toLocaleDateString([], { weekday: 'short' }))}</strong>${esc(
            d.toLocaleDateString([], { day: 'numeric', month: 'short' })
          )}</span>
          ${strip(day, entries)}
          <span class="score" ${w === null ? '' : `data-score="${w}"`} aria-hidden="true">${w ?? ''}</span>
        </button>
        ${
          open
            ? `<div class="detail">${
                entries.length ? entryList(entries) : '<p class="hint">Nothing logged this day.</p>'
              }${dailyForm(day)}</div>`
            : ''
        }</li>`);
      day = shiftDay(day, -1);
    }
    return `
      <header><h1>History</h1></header>
      <fieldset class="pick"><legend>Show as bars (taller is worse)</legend>${chips(
        'symptom',
        Object.fromEntries(Object.entries(SYMPTOMS).map(([k, s]) => [k, s.label])),
        state.symptom,
        'three'
      )}</fieldset>
      <p class="legend"><span>${marker('food')}Food</span><span>${marker('bowel')}Bowel movement</span><span>${marker(
        'urge'
      )}Urge</span></p>
      <div class="tray days">
        <div class="day axis-row"><span></span>${axis()}<span class="worst">Worst</span></div>
        <ol>${rows.join('')}</ol>
      </div>
      ${day >= first ? '<button type="button" class="btn" data-act="older">Show older days</button>' : ''}
      <p class="hint">Tap a day to see or change what you logged. Days run from 4 am to 4 am.</p>`;
  }

  function backupView() {
    return `
      <header><h1>Backup</h1></header>
      <p>Everything you log is stored only in this browser, on this device. If you clear the browser’s data or lose the device, a backup is the only way to get it back.</p>
      <div class="stack">
        <button type="button" class="btn primary" data-act="download">Download backup</button>
        <p class="hint">${
          state.lastBackup
            ? `Last backup: ${esc(
                new Date(state.lastBackup).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })
              )}`
            : 'No backup yet.'
        }</p>
        <label class="btn file">Restore a backup<input type="file" id="restore" accept="application/json,.json"/></label>
        <p class="hint">Use this to move your entries to another device.</p>
        <button type="button" class="btn" data-act="csv">Download spreadsheet</button>
        <p class="hint">Opens in Excel or Google Sheets, or to show a doctor.</p>
      </div>`;
  }

  const views = { today: todayView, history: historyView, backup: backupView };

  function render() {
    const active = document.activeElement;
    let refocus = null;
    if (active && $('#view').contains(active)) {
      if (active.id) refocus = `#${CSS.escape(active.id)}`;
      else if (active.dataset.act) {
        refocus = `[data-act="${active.dataset.act}"]${
          active.dataset.id ? `[data-id="${CSS.escape(active.dataset.id)}"]` : ''
        }`;
      } else if (active.name) {
        refocus = `input[name="${CSS.escape(active.name)}"][value="${CSS.escape(active.value)}"]`;
      }
    }
    $('#view').innerHTML = views[tab]();
    for (const b of document.querySelectorAll('[data-tab]')) {
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    if (refocus) $(refocus, $('#view'))?.focus({ preventScroll: true });
  }

  /* ---------- Toast ---------- */

  let toastTimer = 0;
  function toast(text, actions = []) {
    clearTimeout(toastTimer);
    const el = $('#toast');
    el.replaceChildren();
    const span = document.createElement('span');
    span.textContent = text;
    el.append(span);
    for (const [label, fn] of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => {
        hideToast();
        fn();
      });
      el.append(b);
    }
    el.classList.add('show');
    toastTimer = setTimeout(hideToast, 7000);
  }
  // Only claims something was saved if it really was. The banner covers the rest.
  function savedToast(text, actions) {
    if (savedOk) toast(text, actions);
    else hideToast();
  }
  function hideToast() {
    clearTimeout(toastTimer);
    $('#toast').classList.remove('show');
    $('#toast').replaceChildren();
  }

  const logged = (entry, label) =>
    savedToast(`${label}, ${clock(entry.at)}`, [
      ['Undo', () => removeEntry(entry.id)],
      ['Edit', () => editEntry(entry.id)],
    ]);

  /* ---------- Sheets ---------- */

  const sheet = $('#sheet');
  let onSubmit = null;
  let onDelete = null;

  function openSheet({ title, body, submit = 'Save', save: saveFn, remove, removeLabel = 'Delete' }) {
    hideToast();
    onSubmit = saveFn ?? null;
    onDelete = remove ?? null;
    sheet.innerHTML = `<form novalidate>
      <div class="sheet-head"><h2 id="sheet-title" tabindex="-1" ${
        body.includes('autofocus') ? '' : 'autofocus'
      }>${esc(title)}</h2>
        <button type="button" class="link" data-act="close">${saveFn ? 'Cancel' : 'Close'}</button></div>
      <div class="sheet-body">${body}</div>
      ${
        saveFn
          ? `<div class="sheet-foot"><p class="error" role="alert"></p>
        <button type="submit" class="btn primary">${esc(submit)}</button>
        ${remove ? `<button type="button" class="btn danger" data-act="remove">${esc(removeLabel)}</button>` : ''}</div>`
          : ''
      }</form>`;
    if (!sheet.open) sheet.showModal();
    else $('[autofocus]', sheet)?.focus();
    $('.sheet-body', sheet).scrollTop = 0;
  }

  const timeField = (at) =>
    `<label class="field"><span>Time</span><input type="datetime-local" name="at" value="${at}" max="${stamp()}" required/></label>`;
  const noteField = (note = '') =>
    `<label class="field"><span>Note (optional)</span><input type="text" name="note" maxlength="500" autocomplete="off" value="${esc(
      note
    )}"/></label>`;
  const ingredientsField = (items = [], hint = '') =>
    `<label class="field"><span>What’s in it?</span>
      <textarea name="ingredients" rows="2" autocapitalize="none" placeholder="oats, milk, banana, honey">${esc(
        items.join(', ')
      )}</textarea></label>
      <div class="suggest" aria-label="Ingredients you’ve used before"></div>
      <p class="hint">${hint}</p>`;

  function readTime(fd) {
    const at = String(fd.get('at') ?? '').slice(0, 16);
    if (!isStamp(at)) return { error: 'Pick a date and time.' };
    if (at > stamp()) return { error: 'That time is in the future. Pick now or earlier.' };
    return { at };
  }

  // Shared by all four entry types: check the time, then add or update.
  function storeEntry(existing, fd, fields, label) {
    const t = readTime(fd);
    if (t.error) return t.error;
    const next = {
      id: existing?.id ?? uid(),
      type: fields.type,
      at: t.at,
      note: tidy(fd.get('note'), 500),
      ...fields,
    };
    const i = state.entries.findIndex((e) => e.id === next.id);
    if (i >= 0) {
      state.entries[i] = next;
      commit();
      savedToast('Changes saved');
    } else {
      addEntry(next);
      logged(next, label);
    }
    return null;
  }

  const removal = (existing) =>
    existing &&
    (() => {
      const copy = { ...findEntry(existing.id) };
      removeEntry(existing.id);
      savedToast('Deleted', [['Undo', () => addEntry(copy)]]);
    });

  function foodSheet(existing) {
    openSheet({
      title: existing ? 'Edit food' : 'What did you eat?',
      body: `<label class="field"><span>Name</span><input type="text" name="name" maxlength="80" autocomplete="off" ${
        existing ? '' : 'autofocus'
      } value="${esc(existing?.name)}"/></label>
        ${ingredientsField(
          existing?.ingredients,
          existing
            ? 'Changes only this entry, not your saved meal.'
            : 'Separate with commas. Leave blank for a single food, like a banana.'
        )}
        ${
          existing
            ? ''
            : '<label class="check"><input type="checkbox" name="keep"/><span>Save as a one-tap meal</span></label>'
        }
        ${timeField(existing?.at ?? stamp())}${noteField(existing?.note)}`,
      remove: removal(existing),
      save: (fd) => {
        const name = tidy(fd.get('name'), 80);
        if (!name) return 'Type what you ate.';
        const ingredients = parseIngredients(fd.get('ingredients'));
        const keep = fd.get('keep') === 'on';
        if (keep && mealNamed(name)) return `You already have a saved meal called ${name}.`;
        const t = readTime(fd);
        if (t.error) return t.error;
        if (keep) state.meals.push({ id: uid(), name, ingredients });
        return storeEntry(existing, fd, { type: 'food', name, ingredients }, `${name} logged`);
      },
    });
  }

  // The drawings make it possible to pick by eye instead of reading seven lines.
  const STOOL_ART = [
    '',
    '<circle cx="8" cy="11" r="5"/><circle cx="22" cy="9" r="5.5"/><circle cx="36" cy="12" r="5"/><circle cx="49" cy="9" r="4.5"/>',
    '<circle cx="12" cy="11" r="7"/><circle cx="21" cy="9" r="7"/><circle cx="30" cy="11.5" r="7"/><circle cx="39" cy="9" r="7"/><circle cx="46" cy="11" r="6"/>',
    '<rect x="4" y="3.5" width="48" height="14" rx="7"/><path class="crack" d="M15 4l3 5-2 3M27 17l-2-5 3-3M39 4l-2 5 3 4"/>',
    '<path class="line" d="M7 13C17 3 27 18 38 10q6-4 11 0"/>',
    '<ellipse cx="10" cy="11" rx="7" ry="5.5"/><ellipse cx="29" cy="10" rx="8" ry="6"/><ellipse cx="47" cy="12" rx="6" ry="5"/>',
    '<path d="M4 13q-2-4 3-5 0-4 5-3 3-4 7-1 4-3 7 0 5-3 8 1 5-2 7 2 6-1 6 4 4 2 0 5-3 4-8 2-4 3-8 0-5 3-9 0-5 2-8-1-5 1-6-2-3 0-4-2z"/>',
    '<path class="thin" d="M4 7q6-4 12 0t12 0 12 0 12 0M8 13q5-3 10 0t10 0 10 0 10 0M16 18q4-2 8 0t8 0 8 0"/>',
  ];

  function bowelSheet(existing) {
    openSheet({
      title: existing ? 'Edit bowel movement' : 'Bowel movement',
      body: `<fieldset><legend>What was it like?</legend><div class="stool">${STOOL.map((text, i) =>
        text
          ? `<label><input type="radio" name="stool" value="${i}" ${
              existing?.stool === i ? 'checked data-on="1"' : ''
            }/><span><svg viewBox="0 0 56 21" width="56" height="21" aria-hidden="true">${
              STOOL_ART[i]
            }</svg><span>${text}</span><small>Type ${i}</small></span></label>`
          : ''
      ).join('')}</div></fieldset>
        <fieldset><legend>How did you feel after?</legend>${chips('after', AFTER, existing?.after, 'three')}</fieldset>
        ${timeField(existing?.at ?? stamp())}${noteField(existing?.note)}`,
      remove: removal(existing),
      save: (fd) => {
        const stool = Number(fd.get('stool'));
        if (!STOOL[stool]) return 'Pick the closest type.';
        return storeEntry(
          existing,
          fd,
          { type: 'bowel', stool, after: fd.get('after') || null },
          'Bowel movement logged'
        );
      },
    });
  }

  const levelText = (key, v) => {
    const { levels } = SYMPTOMS[key];
    return v === null
      ? `0: ${levels[0][1]} 3: ${levels[3][1]}`
      : levels[v][1];
  };

  function feelSheet(existing) {
    openSheet({
      title: existing ? 'Edit how I felt' : 'How I feel',
      body: `${Object.entries(SYMPTOMS)
        .map(
          ([key, s]) => `<fieldset><legend>${s.label}</legend>
            <div class="chips four">${s.levels
              .map(
                ([word], i) => `<label><input type="radio" name="${key}" value="${i}" aria-describedby="desc-${key}" ${
                  existing?.[key] === i ? 'checked data-on="1"' : ''
                }/><span><b>${i}</b>${word}</span></label>`
              )
              .join('')}</div>
            <p class="hint level" id="desc-${key}" aria-live="polite">${esc(
              levelText(key, existing?.[key] ?? null)
            )}</p></fieldset>`
        )
        .join('')}
        ${timeField(existing?.at ?? stamp())}${noteField(existing?.note)}`,
      remove: removal(existing),
      save: (fd) => {
        const get = (k) => (fd.get(k) === null ? null : level(Number(fd.get(k))));
        const f = { fog: get('fog'), gut: get('gut'), focus: get('focus') };
        if (Object.values(f).every((v) => v === null)) return 'Rate at least one of the three.';
        return storeEntry(existing, fd, { type: 'feel', ...f }, 'Feeling logged');
      },
    });
  }

  function urgeSheet(existing) {
    openSheet({
      title: 'Edit urge',
      body: `${timeField(existing.at)}${noteField(existing.note)}`,
      remove: removal(existing),
      save: (fd) => storeEntry(existing, fd, { type: 'urge' }, 'Urge logged'),
    });
  }

  function editEntry(id) {
    const e = findEntry(id);
    if (e) ({ food: foodSheet, bowel: bowelSheet, feel: feelSheet, urge: urgeSheet })[e.type](e);
  }

  /* ---------- Saved meals ---------- */

  const mealNamed = (name, exceptId) =>
    state.meals.find((m) => m.id !== exceptId && m.name.toLowerCase() === name.toLowerCase());

  function mealsSheet() {
    openSheet({
      title: 'Saved meals',
      body: `<ul class="entries">${state.meals
        .map(
          (m) => `<li><button type="button" class="entry plain" data-act="edit-meal" data-id="${esc(m.id)}">
          <span class="what"><strong>${esc(m.name)}</strong><span>${esc(
            m.ingredients.join(', ') || 'No ingredients listed'
          )}</span></span></button></li>`
        )
        .join('')}</ul>
        <button type="button" class="btn" data-act="new-meal">Add a meal</button>`,
    });
  }

  function mealSheet(existing) {
    openSheet({
      title: existing ? 'Edit meal' : 'Add a usual meal',
      submit: 'Save meal',
      body: `<label class="field"><span>Name</span><input type="text" name="name" maxlength="80" autocomplete="off" placeholder="Usual breakfast" ${
        existing ? '' : 'autofocus'
      } value="${esc(existing?.name)}"/></label>
        ${ingredientsField(
          existing?.ingredients,
          existing
            ? 'Changes apply from now on. Past entries keep what they had.'
            : 'Separate with commas. Include sauces, oils and drinks.'
        )}`,
      removeLabel: 'Delete meal',
      remove:
        existing &&
        (() => {
          const i = state.meals.findIndex((m) => m.id === existing.id);
          const [gone] = state.meals.splice(i, 1);
          commit();
          savedToast('Meal deleted. Past entries are kept.', [
            [
              'Undo',
              () => {
                state.meals.splice(i, 0, gone);
                commit();
              },
            ],
          ]);
        }),
      save: (fd) => {
        const name = tidy(fd.get('name'), 80);
        if (!name) return 'Give the meal a name.';
        if (mealNamed(name, existing?.id)) return `You already have a saved meal called ${name}.`;
        const ingredients = parseIngredients(fd.get('ingredients'));
        const current = existing && findMeal(existing.id);
        if (current) Object.assign(current, { name, ingredients });
        else state.meals.push({ id: uid(), name, ingredients });
        commit();
        savedToast(existing ? 'Meal saved' : `${name} saved. Tap it when you eat it.`);
        return null;
      },
    });
  }

  function suggest(textarea) {
    const box = $('.suggest', sheet);
    const parts = textarea.value.split(/[,;\n]/);
    const typing = tidy(parts.at(-1), 60).toLowerCase();
    box.replaceChildren();
    if (!typing) return;
    const used = new Set(parseIngredients(textarea.value));
    const counts = new Map();
    for (const item of [...state.meals, ...state.entries]) {
      for (const g of item.ingredients ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    [...counts]
      .filter(([g]) => !used.has(g) && g.includes(typing))
      .sort((a, b) => b[0].startsWith(typing) - a[0].startsWith(typing) || b[1] - a[1])
      .slice(0, 5)
      .forEach(([g]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = g;
        b.addEventListener('click', () => {
          const cut = Math.max(...[',', ';', '\n'].map((c) => textarea.value.lastIndexOf(c)));
          const before = textarea.value.slice(0, cut + 1);
          textarea.value = `${before}${before && !before.endsWith('\n') ? ' ' : ''}${g}, `;
          box.replaceChildren();
          textarea.focus();
        });
        box.append(b);
      });
  }

  /* ---------- Backup, restore, spreadsheet ---------- */

  async function giveFile(name, type, text) {
    const file = new File([text], name, { type });
    // Phones handle the share sheet far better than a plain download.
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return true;
      } catch (err) {
        if (err.name === 'AbortError') return false;
      }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
  }

  async function downloadBackup() {
    const at = new Date().toISOString();
    const text = JSON.stringify({ ...state, lastBackup: at }, null, 2);
    if (await giveFile(`food-tracker-backup-${dateKey(new Date())}.json`, 'application/json', text)) {
      state.lastBackup = at;
      commit();
      toast('Backup downloaded');
    }
  }

  function csvText() {
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t]/.test(s)) s = `'${s}`; // stop spreadsheets running text as a formula
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Day', 'Date', 'Time', 'Type', 'Food', 'Ingredients', 'Stool type', 'Felt after',
      'Brain fog (0-3)', 'Gut discomfort (0-3)', 'Trouble focusing (0-3)', 'Sleep hours', 'Exercise', 'Unusual', 'Note'];
    const names = { food: 'Food', bowel: 'Bowel movement', feel: 'Feeling', urge: 'Urge' };
    const rows = [
      ...Object.entries(state.days).map(([day, d]) => [day, day, '', 'Daily', '', '', '', '', '', '', '',
        d.sleep ? SLEEP[d.sleep] : '', EXERCISE[d.exercise], d.unusual, '']),
      ...state.entries.map((e) => [dayOf(e.at), e.at.slice(0, 10), e.at.slice(11), names[e.type], e.name,
        e.ingredients?.join(', '), e.stool, AFTER[e.after], e.fog, e.gut, e.focus, '', '', '', e.note]),
    ].sort((a, b) => (`${a[0]} ${a[1]} ${a[2]}` < `${b[0]} ${b[1]} ${b[2]}` ? -1 : 1));
    return `\ufeff${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}`;
  }

  async function restore(file) {
    let result = null;
    try {
      result = readState(JSON.parse(await file.text()));
    } catch {
      /* not JSON */
    }
    if (!result) {
      toast("That file isn't a backup from this tracker. Pick a food-tracker-backup file.");
      return;
    }
    const n = (s) => plural(s.entries.length, 'entry', 'entries');
    openSheet({
      title: 'Restore this backup?',
      submit: 'Replace and restore',
      body: `<p>The backup has ${n(result.state)} and ${plural(result.state.meals.length, 'saved meal')}. It will replace the ${n(
        state
      )} on this device. You can’t undo this.</p>${
        result.skipped ? `<p>${plural(result.skipped, 'item')} in the file couldn’t be read and will be left out.</p>` : ''
      }`,
      save: () => {
        state = result.state;
        commit();
        savedToast('Backup restored');
        return null;
      },
    });
  }

  /* ---------- Events ---------- */

  let lastTap = { key: '', at: 0 };
  // A shaky double tap shouldn't log the same thing twice.
  function doubleTap(key) {
    const now = Date.now();
    const again = lastTap.key === key && now - lastTap.at < 1000;
    lastTap = { key, at: now };
    return again;
  }

  const actions = {
    eat(id) {
      const m = findMeal(id);
      if (!m || doubleTap(id)) return;
      const entry = { id: uid(), type: 'food', at: stamp(), note: '', name: m.name, ingredients: [...m.ingredients] };
      addEntry(entry);
      logged(entry, `${m.name} logged`);
    },
    urge() {
      if (doubleTap('urge')) return;
      const entry = { id: uid(), type: 'urge', at: stamp(), note: '' };
      addEntry(entry);
      logged(entry, 'Urge logged');
    },
    'new-food': () => foodSheet(),
    'new-feel': () => feelSheet(),
    'new-bowel': () => bowelSheet(),
    'new-meal': () => mealSheet(),
    'edit-meal': (id) => mealSheet(findMeal(id)),
    meals: mealsSheet,
    edit: editEntry,
    day(id) {
      openDay = openDay === id ? null : id;
      render();
    },
    older() {
      historyShown += HISTORY_PAGE;
      render();
    },
    download: downloadBackup,
    csv: () => giveFile(`food-tracker-${dateKey(new Date())}.csv`, 'text/csv', csvText()),
    close: () => sheet.close(),
    remove() {
      const fn = onDelete;
      sheet.close();
      fn?.();
    },
  };

  document.addEventListener('click', (ev) => {
    const tabBtn = ev.target.closest('[data-tab]');
    if (tabBtn) {
      tab = tabBtn.dataset.tab;
      openDay = null;
      historyShown = HISTORY_PAGE;
      render();
      scrollTo(0, 0);
      return;
    }
    const btn = ev.target.closest('[data-act]');
    if (btn) actions[btn.dataset.act]?.(btn.dataset.id);
  });

  // Tapping a chosen answer again clears it.
  document.addEventListener('click', (ev) => {
    const input = ev.target;
    if (!input.matches?.('input[type="radio"]') || input.name === 'symptom') return;
    const wasOn = input.dataset.on === '1';
    for (const other of document.getElementsByName(input.name)) delete other.dataset.on;
    if (wasOn) {
      input.checked = false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      input.dataset.on = '1';
    }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.id === 'restore') {
      if (el.files[0]) restore(el.files[0]);
      el.value = '';
    } else if (el.name === 'symptom') {
      state.symptom = el.value;
      commit();
    } else if (el.type === 'radio' && sheet.contains(el) && Object.hasOwn(SYMPTOMS, el.name)) {
      $(`#desc-${el.name}`).textContent = levelText(el.name, el.checked ? Number(el.value) : null);
    } else {
      saveDaily(el);
    }
  });

  document.addEventListener('input', (ev) => {
    if (ev.target.name === 'ingredients') suggest(ev.target);
    if (ev.target.name === 'unusual') saveDaily(ev.target);
  });

  // Saves as you go. The day comes from the form itself, so a page left open
  // past 4 am still writes to the day it is showing.
  function saveDaily(el) {
    const box = el.closest?.('.daily');
    if (!box) return;
    const { day } = box.dataset;
    const picked = (name) => $(`input[name="${name}-${day}"]:checked`, box)?.value;
    const next = cleanDay({
      sleep: picked('sleep'),
      exercise: picked('exercise'),
      unusual: $('input[name="unusual"]', box).value,
    });
    if (Object.keys(next).length) state.days[day] = next;
    else delete state.days[day];
    save();
  }

  sheet.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!onSubmit) return;
    const error = onSubmit(new FormData(ev.target));
    if (error) $('.error', sheet).textContent = error;
    else sheet.close();
  });

  // An error goes away as soon as you change something.
  sheet.addEventListener('input', () => {
    const el = $('.error', sheet);
    if (el) el.textContent = '';
  });

  // Another tab saved something: pick it up so this one can't overwrite it.
  addEventListener('storage', (ev) => {
    if (ev.key !== STORAGE_KEY) return;
    state = load();
    render();
  });

  // Coming back to the app later: refresh the date and the "now" line.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && document.activeElement?.name !== 'unusual') render();
  });

  render();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
