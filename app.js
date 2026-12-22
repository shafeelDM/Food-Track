'use strict';

(() => {
  const STORAGE_KEY = 'food-tracker-daily-v2';
  const OLD_KEY = 'food-tracker-simple-v1'; // the version that logged each meal; read once, never changed
  const DAY_STARTS_AT = 4; // a 1 am check-in still counts as the evening before
  const HISTORY_PAGE = 30;
  const BACKUP_REMINDER_DAYS = 14;

  /* ---------- The daily ratings. Every one runs 0 = fine to 3 = worst. ---------- */

  const LEVERS = {
    gi: {
      label: 'Gut (GI)',
      short: 'GI',
      levels: [
        ['None', "Didn't notice my gut."],
        ['Slight', 'Noticed it, but it was easy to ignore.'],
        ['Medium', 'It kept pulling my attention.'],
        ['Bad', 'It changed what I did.'],
      ],
    },
    adhd: {
      label: 'ADHD',
      short: 'ADHD',
      levels: [
        ['None', 'Started things and stayed on them.'],
        ['Slight', 'Drifted a bit, but did what I planned.'],
        ['Medium', 'Kept switching and left things unfinished.'],
        ['Bad', "Couldn't start or stick with anything."],
      ],
    },
    addiction: {
      label: 'Addiction',
      short: 'Addiction',
      levels: [
        ['None', 'No real urges.'],
        ['Slight', 'Had urges, but they passed.'],
        ['Medium', 'Strong urges I had to fight, or a small slip.'],
        ['Bad', 'Lost control, or it took over my day.'],
      ],
    },
    anger: {
      label: 'Anger',
      short: 'Anger',
      levels: [
        ['None', 'Nothing really got to me.'],
        ['Slight', 'Irritated, but kept it to myself.'],
        ['Medium', 'Snapped, or stayed angry for a while.'],
        ['Bad', "Blew up, or couldn't calm down."],
      ],
    },
  };

  // Index is the Bristol type. 0 means no bowel movement that day.
  const BRISTOL = [
    'No bowel movement',
    'Hard, separate lumps',
    'Lumpy sausage',
    'Sausage with cracks',
    'Smooth and soft',
    'Soft blobs, clear edges',
    'Mushy, ragged edges',
    'Watery, no solid pieces',
  ];

  // The drawings make it possible to pick by eye instead of reading.
  const BRISTOL_ART = [
    '',
    '<circle cx="8" cy="11" r="5"/><circle cx="22" cy="9" r="5.5"/><circle cx="36" cy="12" r="5"/><circle cx="49" cy="9" r="4.5"/>',
    '<circle cx="12" cy="11" r="7"/><circle cx="21" cy="9" r="7"/><circle cx="30" cy="11.5" r="7"/><circle cx="39" cy="9" r="7"/><circle cx="46" cy="11" r="6"/>',
    '<rect x="4" y="3.5" width="48" height="14" rx="7"/><path class="crack" d="M15 4l3 5-2 3M27 17l-2-5 3-3M39 4l-2 5 3 4"/>',
    '<path class="line" d="M7 13C17 3 27 18 38 10q6-4 11 0"/>',
    '<ellipse cx="10" cy="11" rx="7" ry="5.5"/><ellipse cx="29" cy="10" rx="8" ry="6"/><ellipse cx="47" cy="12" rx="6" ry="5"/>',
    '<path d="M4 13q-2-4 3-5 0-4 5-3 3-4 7-1 4-3 7 0 5-3 8 1 5-2 7 2 6-1 6 4 4 2 0 5-3 4-8 2-4 3-8 0-5 3-9 0-5 2-8-1-5 1-6-2-3 0-4-2z"/>',
    '<path class="thin" d="M4 7q6-4 12 0t12 0 12 0 12 0M8 13q5-3 10 0t10 0 10 0 10 0M16 18q4-2 8 0t8 0 8 0"/>',
  ];

  const EXERCISE = { none: 'None', light: 'Light', hard: 'Hard' };
  const SLEEP = { 4: '≤4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9+' };

  /* ---------- Small helpers ---------- */

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const pad = (n) => String(n).padStart(2, '0');
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const tidy = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const noon = (day) => new Date(`${day}T12:00`);
  const isDay = (s) =>
    typeof s === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(noon(s).getTime()) &&
    dateKey(noon(s)) === s;
  const shiftDay = (day, by) => {
    const d = noon(day);
    d.setDate(d.getDate() + by);
    return dateKey(d);
  };
  const today = () => {
    const d = new Date();
    return d.getHours() < DAY_STARTS_AT ? shiftDay(dateKey(d), -1) : dateKey(d);
  };
  const say = (day, options) => noon(day).toLocaleDateString([], options);

  // "Oats,  Milk, milk" becomes ["oats", "milk"], so the same food always matches.
  const foodList = (v) => [
    ...new Set(
      (Array.isArray(v) ? v.join(',') : String(v ?? ''))
        .split(/[,;\n]/)
        .map((s) => tidy(s, 60).toLowerCase())
        .filter(Boolean)
    ),
  ];

  /* ---------- Storage ---------- */

  const emptyState = () => ({ version: 2, days: {}, foods: [], lastBackup: null });

  const whole = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

  // `ate` is what was eaten the day BEFORE this check-in.
  function cleanDay(d) {
    const out = {};
    for (const key of Object.keys(LEVERS)) if (whole(d?.[key], 3)) out[key] = d[key];
    if (whole(d?.bristol, 7)) out.bristol = d.bristol;
    const ate = foodList(d?.ate ?? []);
    if (ate.length) out.ate = ate;
    if (Object.hasOwn(SLEEP, d?.sleep)) out.sleep = Number(d.sleep);
    if (Object.hasOwn(EXERCISE, d?.exercise)) out.exercise = d.exercise;
    const note = tidy(d?.note, 500);
    if (note) out.note = note;
    return out;
  }

  // Turns the earlier per-meal log into daily check-ins. Anything without an
  // exact match (brain fog, focus, urges) is kept as words in that day's note.
  function fromV1(raw) {
    const days = {};
    const extra = {};
    const on = (day) => (days[day] ??= {});
    const remember = (day) => (extra[day] ??= { fog: null, focus: null, urges: 0, notes: [] });
    const entries = raw.entries
      .filter((e) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(e?.at) && isDay(e.at.slice(0, 10)))
      .sort((a, b) => (a.at < b.at ? -1 : 1));
    for (const e of entries) {
      const date = e.at.slice(0, 10);
      const day = Number(e.at.slice(11, 13)) < DAY_STARTS_AT ? shiftDay(date, -1) : date;
      if (e.type === 'food') {
        const next = on(shiftDay(day, 1)); // eaten that day, so it's "yesterday" to the next one
        next.ate = [...(next.ate ?? []), e.name, ...(Array.isArray(e.ingredients) ? e.ingredients : [])];
      } else if (e.type === 'bowel') {
        on(day).bristol = e.stool;
      } else if (e.type === 'feel') {
        if (whole(e.gut, 3)) on(day).gi = Math.max(on(day).gi ?? 0, e.gut);
        for (const k of ['fog', 'focus']) {
          if (whole(e[k], 3)) remember(day)[k] = Math.max(remember(day)[k] ?? 0, e[k]);
        }
      } else if (e.type === 'urge') {
        remember(day).urges++;
      }
      if (e.note) remember(day).notes.push(e.note);
    }
    for (const [day, d] of Object.entries(raw.days ?? {})) {
      Object.assign(on(day), { sleep: d?.sleep, exercise: d?.exercise });
      if (d?.unusual) remember(day).notes.unshift(d.unusual);
    }
    for (const [day, x] of Object.entries(extra)) {
      const words = [...x.notes];
      if (x.fog !== null) words.push(`Brain fog ${x.fog}`);
      if (x.focus !== null) words.push(`Trouble focusing ${x.focus}`);
      if (x.urges) words.push(plural(x.urges, 'urge'));
      on(day).note = words.join('. ');
    }
    return {
      version: 2,
      days,
      foods: (raw.meals ?? []).flatMap((m) => [m?.name, ...(Array.isArray(m?.ingredients) ? m.ingredients : [])]),
      lastBackup: null,
    };
  }

  // Used for saved data and backup files, old or new. Returns null if it isn't ours.
  function readState(raw) {
    if (raw?.version === 1 && Array.isArray(raw.entries)) raw = fromV1(raw);
    if (raw?.version !== 2 || !raw.days || typeof raw.days !== 'object' || Array.isArray(raw.days)) return null;
    const next = emptyState();
    let skipped = 0;
    for (const [day, d] of Object.entries(raw.days)) {
      const clean = cleanDay(d);
      if (isDay(day) && Object.keys(clean).length) next.days[day] = clean;
      else if (!isDay(day)) skipped++;
    }
    next.foods = foodList(raw.foods ?? []);
    if (typeof raw.lastBackup === 'string' && !Number.isNaN(Date.parse(raw.lastBackup))) {
      next.lastBackup = raw.lastBackup;
    }
    return { state: next, skipped };
  }

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(OLD_KEY);
    } catch {
      showBanner('This browser is blocking storage, so nothing you log will be kept. Turn off private browsing or allow site data.');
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
        ? `${plural(result.skipped, 'saved day')} couldn't be read. The original data was kept in this browser's storage.`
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
    const el = $('#saved');
    if (el) el.textContent = savedOk ? 'Saved' : 'Not saved';
    clearTimeout(autoTimer);
    autoTimer = setTimeout(backUp, 1500); // after the last tap, not on every one
  }

  let autoTimer = 0;
  const backUp = (options) => {
    clearTimeout(autoTimer);
    return auto?.run(state, today(), options);
  };

  function showBanner(text) {
    const el = $('#banner');
    el.textContent = text;
    el.hidden = false;
  }

  let state = load();
  let tab = 'today';
  let picked = null; // a past day being filled in; null means today
  let shownToday = today();
  let historyShown = HISTORY_PAGE;

  // Missing only if an old saved page loads with this newer file; everything else still works.
  const auto = typeof FolderBackup === 'undefined' ? null : FolderBackup;
  const autoStatus = () => auto?.status() ?? { on: false, problem: null };

  const viewing = () => picked ?? today();
  const rated = (d) => !!d && [...Object.keys(LEVERS), 'bristol'].some((k) => d[k] !== undefined);

  /* ---------- Daily check-in ---------- */

  const chips = (name, options, current, cls) =>
    `<div class="chips ${cls}">${Object.entries(options)
      .map(
        ([value, label]) =>
          `<label><input type="radio" name="${name}" value="${value}" ${
            String(current ?? '') === value ? 'checked data-on="1"' : ''
          }/><span>${label}</span></label>`
      )
      .join('')}</div>`;

  function hintFor(key, v) {
    if (key === 'bristol') {
      return v === undefined ? 'If you went more than once, pick the most typical.' : v === 0 ? BRISTOL[0] : `Type ${v}: ${BRISTOL[v].toLowerCase()}`;
    }
    const { levels } = LEVERS[key];
    return v === undefined ? `0: ${levels[0][1]} 3: ${levels[3][1]}` : levels[v][1];
  }

  const leverField = (key, d) => {
    const { label, levels } = LEVERS[key];
    return `<fieldset><legend>${label}</legend>${chips(
      key,
      Object.fromEntries(levels.map(([word], i) => [i, `<b>${i}</b>${word}`])),
      d[key],
      'four'
    )}<p class="hint level" id="hint-${key}" aria-live="polite">${esc(hintFor(key, d[key]))}</p></fieldset>`;
  };

  const bristolField = (d) =>
    `<fieldset><legend>Bristol level</legend><div class="chips four bristol">${BRISTOL.map(
      (text, i) =>
        `<label><input type="radio" name="bristol" value="${i}" aria-label="${
          i ? `Type ${i}, ${text.toLowerCase()}` : text
        }" ${d.bristol === i ? 'checked data-on="1"' : ''}/><span>${
          i
            ? `<svg viewBox="0 0 56 21" width="50" height="19" aria-hidden="true">${BRISTOL_ART[i]}</svg><b>${i}</b>`
            : "Didn't go"
        }</span></label>`
    ).join('')}</div><p class="hint level" id="hint-bristol" aria-live="polite">${esc(
      hintFor('bristol', d.bristol)
    )}</p></fieldset>`;

  // The last seven days, so a missed day is easy to spot and fill in.
  function weekStrip() {
    const end = today();
    return Array.from({ length: 7 }, (_, i) => shiftDay(end, i - 6))
      .map((day) => {
        const done = rated(state.days[day]);
        return `<button type="button" data-act="open" data-id="${day}" ${
          day === viewing() ? 'aria-current="date"' : ''
        } aria-label="${esc(say(day, { weekday: 'long', day: 'numeric', month: 'long' }))}, ${
          done ? 'filled in' : 'not filled in'
        }"><span>${esc(say(day, { weekday: 'short' }))}</span><b>${Number(day.slice(8))}</b><i class="${
          done ? 'done' : ''
        }"></i></button>`;
      })
      .join('');
  }

  function lastFoods(day) {
    const earlier = Object.keys(state.days)
      .filter((k) => k < day && state.days[k].ate)
      .sort();
    return earlier.length ? state.days[earlier.at(-1)].ate : null;
  }

  function suggestions(day, typed) {
    const chosen = new Set(state.days[day]?.ate ?? []);
    const counts = new Map(state.foods.map((f) => [f, 0]));
    for (const d of Object.values(state.days)) for (const f of d.ate ?? []) counts.set(f, (counts.get(f) ?? 0) + 1);
    return [...counts]
      .filter(([f]) => !chosen.has(f) && f.includes(typed))
      .sort((a, b) => b[0].startsWith(typed) - a[0].startsWith(typed) || b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, typed ? 6 : 12)
      .map(([f]) => f);
  }

  function foodChips(day, typed = '') {
    const ate = state.days[day]?.ate ?? [];
    const more = suggestions(day, typed);
    const last = ate.length || typed ? null : lastFoods(day);
    return `${
      ate.length
        ? `<ul class="ate">${ate
            .map(
              (f) =>
                `<li><button type="button" data-act="drop-food" data-id="${esc(f)}" aria-label="Remove ${esc(f)}">${esc(
                  f
                )}<span aria-hidden="true">×</span></button></li>`
            )
            .join('')}</ul>`
        : ''
    }${last ? '<button type="button" class="btn" data-act="same-food">Same as last time</button>' : ''}${
      more.length
        ? `<p class="hint">Tap to add</p><div class="suggest">${more
            .map((f) => `<button type="button" data-act="add-food" data-id="${esc(f)}">${esc(f)}</button>`)
            .join('')}</div>`
        : ''
    }`;
  }

  // Shown at the top of Today, so a stopped backup can't go unnoticed.
  function autoNotice() {
    const s = autoStatus();
    const say = {
      permission: ['Automatic backup needs your permission to carry on.', [['auto-allow', 'Allow']]],
      missing: [
        `The backup folder “${esc(s.folder)}” can’t be found, so backups have stopped.`,
        [['auto-retry', 'Try again'], ['auto-pick', 'Choose a folder']],
      ],
      failed: ['The last automatic backup didn’t work.', [['auto-retry', 'Try again'], ['auto-pick', 'Choose a folder']]],
      shrunk: [
        `This browser has ${plural(Object.keys(state.days).length, 'day')}, but your last backup had ${s.count}. Backups are paused so nothing good gets replaced.`,
        [['auto-fill', 'Get missing days back'], ['auto-force', 'Keep what’s here']],
      ],
    }[s.problem];
    if (!s.on || !say) return '';
    return `<div class="notice"><p>${say[0]}</p>${say[1]
      .map(([act, label]) => `<button type="button" class="btn" data-act="${act}">${label}</button>`)
      .join('')}</div>`;
  }

  function backupReminder() {
    const s = autoStatus();
    if ((s.on && !s.problem) || Object.keys(state.days).length < 7) return '';
    const age = state.lastBackup ? (Date.now() - Date.parse(state.lastBackup)) / 864e5 : Infinity;
    if (age < BACKUP_REMINDER_DAYS) return '';
    return `<p class="reminder">${
      state.lastBackup ? `Your last backup was ${Math.floor(age)} days ago.` : "You haven't made a backup yet."
    } <button type="button" class="link" data-act="download">Back up now</button></p>`;
  }

  function todayView() {
    const day = viewing();
    const isToday = day === today();
    const d = state.days[day] ?? {};
    return `
      <header><h1>${esc(say(day, { weekday: 'long', day: 'numeric', month: 'long' }))}</h1></header>
      <div id="notice" role="status">${autoNotice()}</div>
      <nav class="tray week" id="week" aria-label="Last seven days">${weekStrip()}</nav>
      <div id="day" data-day="${day}">
        <section aria-labelledby="h-feel">
          <h2 id="h-feel">${isToday ? 'How was today?' : 'How was this day?'}</h2>
          <div class="fields">${Object.keys(LEVERS)
            .map((k) => leverField(k, d))
            .join('')}${bristolField(d)}</div>
        </section>

        <section aria-labelledby="h-ate">
          <h2 id="h-ate"><label for="food">${
            isToday ? 'What did you eat yesterday?' : 'What did you eat the day before?'
          }</label></h2>
          <p class="hint">That’s ${esc(
            say(shiftDay(day, -1), { weekday: 'long', day: 'numeric', month: 'long' })
          )}. Add ingredients too, like milk, wheat or garlic, so a trigger can’t hide inside a dish.</p>
          <div class="add"><input type="text" id="food" maxlength="300" autocomplete="off" autocapitalize="none"
            enterkeyhint="done" placeholder="oats, milk, chicken curry"/>
            <button type="button" class="btn primary" data-act="type-food">Add</button></div>
          <div id="foods">${foodChips(day)}</div>
        </section>

        <section aria-labelledby="h-extra">
          <h2 id="h-extra">Optional</h2>
          <div class="fields">
            <fieldset><legend>Hours of sleep the night before</legend>${chips('sleep', SLEEP, d.sleep, 'six')}</fieldset>
            <fieldset><legend>Exercise</legend>${chips('exercise', EXERCISE, d.exercise, 'three')}</fieldset>
            <label class="field"><span>Note</span><textarea id="note" rows="2" maxlength="500"
              placeholder="Stress, illness, new medicine, or a food that hit you fast">${esc(d.note)}</textarea></label>
          </div>
        </section>
      </div>
      <p class="saves">Everything saves as you go. <strong id="saved" role="status"></strong></p>
      ${isToday ? '' : '<button type="button" class="btn" data-act="open">Back to today</button>'}
      ${backupReminder()}`;
  }

  // The day comes from the form itself, so a page left open past 4 am still
  // writes to the day it is showing.
  function saveForm() {
    const box = $('#day');
    if (!box) return;
    const { day } = box.dataset;
    const value = (name) => $(`input[name="${name}"]:checked`, box)?.value;
    const number = (name) => (value(name) === undefined ? undefined : Number(value(name)));
    const next = cleanDay({
      ...Object.fromEntries([...Object.keys(LEVERS), 'bristol'].map((k) => [k, number(k)])),
      ate: state.days[day]?.ate,
      sleep: value('sleep'),
      exercise: value('exercise'),
      note: $('#note').value,
    });
    setDay(day, next);
  }

  function setDay(day, next) {
    if (Object.keys(next).length) state.days[day] = next;
    else delete state.days[day];
    save();
    if ($('#week')) $('#week').innerHTML = weekStrip();
    navigator.storage?.persist?.().catch(() => {});
  }

  function setFoods(day, foods) {
    setDay(day, cleanDay({ ...state.days[day], ate: foods }));
    $('#foods').innerHTML = foodChips(day);
  }

  // Adds whatever is sitting in the food box, so nothing typed gets lost.
  function addTyped() {
    const input = $('#food');
    if (!input?.value.trim()) return;
    const { day } = $('#day').dataset;
    const typed = foodList(input.value);
    input.value = '';
    if (typed.length) setFoods(day, [...(state.days[day]?.ate ?? []), ...typed]);
  }

  /* ---------- History ---------- */

  const COLUMNS = [...Object.entries(LEVERS).map(([k, l]) => [k, l.short]), ['bristol', 'Bristol']];

  function cell(key, v) {
    if (v === undefined) return '<span class="cell empty"></span>';
    if (key !== 'bristol') return `<span class="cell" data-score="${v}">${v}</span>`;
    // Types 3 to 5 are the comfortable middle; the ends are marked.
    return `<span class="cell type ${v < 3 || v > 5 ? 'off' : ''}">${v || 'No'}</span>`;
  }

  function describe(day, d) {
    const parts = COLUMNS.filter(([k]) => d[k] !== undefined).map(([k]) =>
      k === 'bristol' ? hintFor(k, d[k]) : `${LEVERS[k].label} ${d[k]} out of 3`
    );
    if (d.ate) parts.push(`ate the day before: ${d.ate.join(', ')}`);
    return `${say(day, { weekday: 'long', day: 'numeric', month: 'long' })}. ${parts.join('. ') || 'Nothing filled in'}`;
  }

  function historyView() {
    const end = today();
    const first = Object.keys(state.days).sort()[0] ?? end;
    const rows = [];
    let day = end;
    while (day >= first && rows.length < historyShown) {
      const d = state.days[day] ?? {};
      const small = [
        d.ate && `<b>Ate the day before:</b> ${esc(d.ate.join(', '))}`,
        d.note && `<b>Note:</b> ${esc(d.note)}`,
      ].filter(Boolean);
      rows.push(`<li><button type="button" class="day" data-act="open" data-id="${day}" aria-label="${esc(describe(day, d))}">
        <span class="date"><strong>${esc(say(day, { weekday: 'short' }))}</strong>${esc(
          say(day, { day: 'numeric', month: 'short' })
        )}</span>${COLUMNS.map(([k]) => cell(k, d[k])).join('')}
        ${small.map((s) => `<span class="under">${s}</span>`).join('')}</button></li>`);
      day = shiftDay(day, -1);
    }
    return `
      <header><h1>History</h1></header>
      <p class="hint">0 is fine, 3 is worst. The food under each day is what you ate the day before it.</p>
      <div class="tray days">
        <div class="day head" aria-hidden="true"><span></span>${COLUMNS.map(([, l]) => `<span>${l}</span>`).join('')}</div>
        <ol>${rows.join('')}</ol>
      </div>
      ${day >= first ? '<button type="button" class="btn" data-act="older">Show older days</button>' : ''}
      <p class="hint">Tap a day to fill it in or change it.</p>`;
  }

  /* ---------- Backup ---------- */

  function autoSection() {
    if (!auto?.supported) {
      return '<p>Automatic backup works in Chrome or Edge on a computer. Here, download a backup by hand instead.</p>';
    }
    const s = auto.status();
    if (!s.on) {
      return `<p>Pick a folder once, and every change is saved there, scrambled with your passphrase. Pick one that Google Drive syncs, and a copy goes to your Drive too.</p>
        <button type="button" class="btn primary" data-act="auto-pick">Choose a folder</button>`;
    }
    const when = s.savedAt
      ? `Last saved ${esc(new Date(s.savedAt).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }))}.`
      : 'Nothing saved yet. It starts with your next change.';
    return `${autoNotice()}<p><strong>${s.problem ? 'Paused' : 'On'}</strong>, saving to the folder “${esc(s.folder)}”. ${when}</p>
      <button type="button" class="link" data-act="auto-off">Turn off</button>`;
  }

  function backupView() {
    return `
      <header><h1>Backup</h1></header>
      <p>Everything you log is stored only in this browser, on this device. If the browser’s data is cleared or the device is lost, a backup is the only way to get it back.</p>
      <section aria-labelledby="h-auto"><h2 id="h-auto">Automatic</h2><div id="auto" class="auto">${autoSection()}</div></section>
      <section class="stack" aria-labelledby="h-hand"><h2 id="h-hand">By hand</h2>
        <button type="button" class="btn" data-act="download">Download backup</button>
        <p class="hint">Not scrambled, so anyone who opens the file can read it. ${
          state.lastBackup
            ? `Last backup: ${esc(
                new Date(state.lastBackup).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })
              )}`
            : 'No backup yet.'
        }</p>
        <label class="btn file">Restore a backup<input type="file" id="restore" accept="application/json,.json"/></label>
        <p class="hint">Works with both kinds of backup file, on any device.</p>
        <button type="button" class="btn" data-act="csv">Download spreadsheet</button>
        <p class="hint">Opens in Excel or Google Sheets, or to show a doctor.</p>
      </section>`;
  }

  const views = { today: todayView, history: historyView, backup: backupView };

  function render() {
    shownToday = today();
    $('#view').innerHTML = views[tab]();
    for (const b of document.querySelectorAll('[data-tab]')) {
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
  }

  function go(nextTab, day = null) {
    addTyped();
    tab = nextTab;
    picked = day && day !== today() ? day : null;
    historyShown = HISTORY_PAGE;
    render();
    scrollTo(0, 0);
  }

  let toastTimer = 0;
  function toast(text) {
    clearTimeout(toastTimer);
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('show');
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
      el.textContent = '';
    }, 6000);
  }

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
      save();
      render();
      toast('Backup downloaded');
    }
  }

  function csvText() {
    const field = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t]/.test(s)) s = `'${s}`; // stop spreadsheets running text as a formula
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Day', ...Object.values(LEVERS).map((l) => `${l.label} 0-3`), 'Bristol type (0 = none)',
      'Ate the day before', 'Sleep hours', 'Exercise', 'Note'];
    const rows = Object.keys(state.days).sort().map((day) => {
      const d = state.days[day];
      return [day, ...Object.keys(LEVERS).map((k) => d[k]), d.bristol, d.ate?.join(', '), SLEEP[d.sleep], EXERCISE[d.exercise], d.note];
    });
    return `\ufeff${[head, ...rows].map((r) => r.map(field).join(',')).join('\r\n')}`;
  }

  let pending = null;
  const sheet = $('#sheet');

  /* ---------- Automatic backup ---------- */

  function showAuto() {
    if ($('#notice')) $('#notice').innerHTML = autoNotice();
    if ($('#auto')) $('#auto').innerHTML = autoSection();
  }

  // Adds days and answers this browser doesn't have. Anything already here wins.
  function fillIn(backup) {
    const before = Object.keys(state.days).length;
    for (const [day, d] of Object.entries(backup.days)) state.days[day] = cleanDay({ ...d, ...state.days[day] });
    state.foods = foodList([...state.foods, ...backup.foods]);
    save();
    render();
    return Object.keys(state.days).length - before;
  }

  // 20 random characters without lookalikes such as 0 and o: too many to guess.
  function makePassphrase() {
    const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
    const out = [];
    while (out.length < 20) {
      const [n] = crypto.getRandomValues(new Uint8Array(1));
      if (n < 248) out.push(letters[n % 31]); // 248 = 8 x 31, so every letter is equally likely
    }
    return out.join('').match(/.{5}/g).join('-');
  }

  let onPassphrase = null;

  function askPassphrase({ title, text, isNew = false, submit, then }) {
    onPassphrase = then;
    sheet.innerHTML = `<form class="sheet-body" id="passphrase-form" novalidate>
      <h2 id="sheet-title">${esc(title)}</h2>
      ${text}
      <label class="field"><span>Passphrase</span><input type="text" name="passphrase" autofocus maxlength="200"
        autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"/></label>
      ${
        isNew
          ? `<button type="button" class="btn" data-act="make-passphrase">Make one for me</button>
        <label class="check"><input type="checkbox" name="kept"/><span>I’ve saved it somewhere other than this computer</span></label>`
          : ''
      }
      <p class="error" role="alert"></p>
      <button type="submit" class="btn primary">${esc(submit)}</button>
      <button type="button" class="btn" data-act="close">Cancel</button></form>`;
    if (!sheet.open) sheet.showModal();
    $('input', sheet).focus();
  }

  async function pickFolder() {
    let picked;
    try {
      picked = await auto.pick();
    } catch (err) {
      if (err.name !== 'AbortError') toast("That folder can't be used. Pick a different one, such as a folder inside Documents.");
      return;
    }
    const name = esc(picked.dir.name);
    const isNew = !picked.previous;
    askPassphrase({
      title: isNew ? 'Set a passphrase' : 'This folder has a backup',
      text: isNew
        ? '<p>Your history is scrambled with this before it’s saved. If you forget it, <strong>nobody can open the backup</strong>, so keep a copy on your phone, on paper or in a password manager.</p>'
        : `<p>Enter the passphrase for the backup in “${name}” to carry on with it. Any days missing here will be filled in.</p>`,
      isNew,
      submit: 'Turn on',
      async then(passphrase, form) {
        if (isNew && passphrase.length < 12) return 'Use at least 12 characters. Four random words work well.';
        if (isNew && !form.kept.checked) return 'Save the passphrase somewhere else first, then tick the box.';
        let found;
        try {
          found = await auto.turnOn(picked, passphrase);
        } catch {
          return isNew
            ? "Automatic backup couldn't be turned on in this browser."
            : 'That passphrase doesn’t open the backup in this folder. Check it, or choose an empty folder.';
        }
        const added = found ? fillIn(readState(found)?.state ?? emptyState()) : 0;
        await backUp({ force: true });
        showAuto();
        if (!autoStatus().problem) toast(added ? `Automatic backup is on. ${plural(added, 'day')} filled in.` : 'Automatic backup is on');
        return null;
      },
    });
  }

  async function restore(file) {
    let raw = null;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      /* not JSON */
    }
    if (auto?.canDecrypt && auto.isEncrypted(raw)) {
      askPassphrase({
        title: 'Open this backup',
        text: '<p>This file is scrambled. Enter the passphrase you set for automatic backup.</p>',
        submit: 'Open',
        async then(passphrase) {
          let data;
          try {
            ({ data } = await auto.unlock(raw, passphrase));
          } catch {
            return 'That passphrase doesn’t open this file.';
          }
          confirmRestore(readState(data));
          return 'stay';
        },
      });
      return;
    }
    let result = null;
    try {
      result = readState(raw);
    } catch {
      /* damaged */
    }
    confirmRestore(result);
  }

  function confirmRestore(result) {
    if (!result) {
      if (sheet.open) sheet.close();
      toast("That file isn't a backup from this tracker. Pick a food-tracker-backup file.");
      return;
    }
    pending = result.state;
    const n = (s) => plural(Object.keys(s.days).length, 'day');
    sheet.innerHTML = `<div class="sheet-body"><h2 id="sheet-title" tabindex="-1" autofocus>Restore this backup?</h2>
      <p>The backup has ${n(result.state)}. It will replace the ${n(state)} on this device. You can’t undo this.</p>
      ${result.skipped ? `<p>${plural(result.skipped, 'day')} in the file couldn’t be read and will be left out.</p>` : ''}
      <button type="button" class="btn primary" data-act="confirm-restore">Replace and restore</button>
      <button type="button" class="btn" data-act="close">Cancel</button></div>`;
    if (!sheet.open) sheet.showModal();
    $('h2', sheet).focus();
  }

  /* ---------- Events ---------- */

  const formDay = () => $('#day').dataset.day;
  const ateOn = (day) => state.days[day]?.ate ?? [];

  const actions = {
    open: (id) => go('today', id),
    older() {
      historyShown += HISTORY_PAGE;
      render();
    },
    'type-food'() {
      addTyped();
      $('#food').focus();
    },
    'add-food'(food) {
      $('#food').value = '';
      setFoods(formDay(), [...ateOn(formDay()), food]);
    },
    'drop-food': (food) => setFoods(formDay(), ateOn(formDay()).filter((f) => f !== food)),
    'same-food': () => setFoods(formDay(), lastFoods(formDay()) ?? []),
    download: downloadBackup,
    csv: () => giveFile(`food-tracker-${dateKey(new Date())}.csv`, 'text/csv', csvText()),
    close: () => sheet.close(),
    'confirm-restore'() {
      state = pending;
      pending = null;
      save();
      render();
      sheet.close();
      if (savedOk) toast('Backup restored');
      backUp({ force: true }); // replaced on purpose, so a smaller history is fine
    },
    'auto-pick': pickFolder,
    async 'auto-allow'() {
      if ((await auto.allow().catch(() => null)) === 'granted') backUp();
      else toast('Chrome didn’t allow it, so automatic backup is still paused.');
    },
    'auto-retry': () => backUp(),
    'auto-force': () => backUp({ force: true }),
    async 'auto-fill'() {
      try {
        const result = readState(await auto.readNewest());
        const added = fillIn(result.state);
        await backUp({ force: true });
        toast(`${plural(added, 'day')} filled in from your backup`);
      } catch {
        toast("The backup couldn't be read. Try again, or use Restore a backup with an older file.");
      }
    },
    async 'auto-off'() {
      await auto.turnOff();
      toast('Automatic backup is off. The files already saved are still in the folder.');
    },
    'make-passphrase'() {
      const input = $('input[name="passphrase"]', sheet);
      input.value = makePassphrase();
      input.select();
    },
  };

  document.addEventListener('click', (ev) => {
    const tabBtn = ev.target.closest('[data-tab]');
    if (tabBtn) return go(tabBtn.dataset.tab);
    const btn = ev.target.closest('[data-act]');
    if (btn) return actions[btn.dataset.act]?.(btn.dataset.id);
    // Tapping a chosen answer again clears it.
    const input = ev.target;
    if (!input.matches?.('input[type="radio"]')) return;
    const wasOn = input.dataset.on === '1';
    for (const other of document.getElementsByName(input.name)) delete other.dataset.on;
    if (wasOn) {
      input.checked = false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      input.dataset.on = '1';
    }
  });

  // Keeps the food box focused while tapping a suggestion, so half-typed text
  // isn't added alongside it.
  document.addEventListener('mousedown', (ev) => {
    if (ev.target.closest('#foods button')) ev.preventDefault();
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.id === 'restore') {
      if (el.files[0]) restore(el.files[0]);
      el.value = '';
    } else if (el.type === 'radio') {
      const hint = $(`#hint-${el.name}`);
      if (hint) hint.textContent = hintFor(el.name, el.checked ? Number(el.value) : undefined);
      saveForm();
    }
  });

  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'note') saveForm();
    if (ev.target.id !== 'food') return;
    if (/[,;]\s*$/.test(ev.target.value)) addTyped();
    else $('#foods').innerHTML = foodChips(formDay(), tidy(ev.target.value.split(/[,;]/).at(-1), 60).toLowerCase());
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.target.id === 'food' && ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      addTyped();
    }
  });

  // Waits a moment, because adding food moves the page and could make the tap
  // that left the box miss its target.
  document.addEventListener('focusout', (ev) => {
    if (ev.target.id !== 'food') return;
    setTimeout(() => {
      if (document.activeElement?.id !== 'food') addTyped();
    }, 250);
  });

  sheet.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.target;
    const button = $('button[type="submit"]', form);
    if (button.disabled) return;
    button.disabled = true; // making the key takes a moment on purpose
    $('.error', form).textContent = '';
    const result = await onPassphrase(form.passphrase.value.trim(), form);
    button.disabled = false;
    if (result === null) sheet.close();
    else if (result !== 'stay') $('.error', form).textContent = result;
  });

  // Another tab saved something: pick it up so this one can't overwrite it.
  addEventListener('storage', (ev) => {
    if (ev.key !== STORAGE_KEY) return;
    state = load();
    render();
  });

  // Leaving: keep anything half-typed. Coming back on a new day: show the new day.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      addTyped();
      backUp();
    } else if (today() !== shownToday) render();
  });

  render();
  // Also catches up on anything logged just before the page was last closed.
  auto?.start(showAuto).then(() => backUp());

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
