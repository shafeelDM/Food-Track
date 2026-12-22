'use strict';

// Automatic encrypted backup to a folder the user picks (Chrome and Edge on a
// computer). This file only encrypts, saves and reads; app.js does the screens.
//
// Each day gets one file. The passphrase is never stored: the browser keeps a
// locked key made from it, which can encrypt and decrypt but can't be copied out.
const FolderBackup = (() => {
  const ITERATIONS = 600000; // slows down anyone guessing passphrases
  const KEEP = 30; // daily files to keep
  const FILE = /^food-tracker-encrypted-\d{4}-\d{2}-\d{2}\.json$/;
  const LOCK = 'food-tracker-backup';

  const canDecrypt = !!globalThis.crypto?.subtle;
  const supported = canDecrypt && 'showDirectoryPicker' in window && 'indexedDB' in window && 'locks' in navigator;

  let config = null; // { dir, key, salt, iterations, savedAt, count, digest }
  let problem = null; // null, 'permission', 'missing', 'shrunk' or 'failed'
  let onChange = () => {};

  /* ---------- Where the folder and key are remembered ---------- */

  let opening = null;
  const database = () =>
    (opening ??= new Promise((resolve, reject) => {
      const req = indexedDB.open('food-tracker-backup', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));

  async function stored(mode, work) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', mode);
      const req = work(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  const readConfig = () => stored('readonly', (s) => s.get('config'));
  const writeConfig = (value) => stored('readwrite', (s) => s.put(value, 'config'));

  /* ---------- Encryption: AES-256-GCM, key from the passphrase via PBKDF2 ---------- */

  const toText = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  async function makeKey(passphrase, salt, iterations) {
    const typed = new TextEncoder().encode(passphrase.normalize('NFKC').trim());
    const base = await crypto.subtle.importKey('raw', typed, 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function lock(data, { key, salt, iterations }) {
    const iv = crypto.getRandomValues(new Uint8Array(12)); // must be new every time
    const plain = new TextEncoder().encode(JSON.stringify(data));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    return JSON.stringify({
      app: 'food-tracker',
      encrypted: 1,
      kdf: 'PBKDF2-SHA256',
      cipher: 'AES-256-GCM',
      iterations,
      salt: toText(salt),
      iv: toText(iv),
      data: toText(sealed),
    });
  }

  const isEncrypted = (raw) =>
    raw?.app === 'food-tracker' &&
    raw.encrypted === 1 &&
    Number.isInteger(raw.iterations) &&
    raw.iterations >= 100000 &&
    raw.iterations <= 10000000 &&
    [raw.salt, raw.iv, raw.data].every((v) => typeof v === 'string');

  // Fails if the passphrase is wrong or the file was changed in any way.
  async function unlockWith(raw, key) {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toBytes(raw.iv) }, key, toBytes(raw.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  async function unlock(raw, passphrase) {
    const salt = toBytes(raw.salt);
    const key = await makeKey(passphrase, salt, raw.iterations);
    return { data: await unlockWith(raw, key), key, salt, iterations: raw.iterations };
  }

  async function digestOf(data) {
    const bytes = new TextEncoder().encode(JSON.stringify([data.days, data.foods]));
    return toText(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }

  /* ---------- The folder ---------- */

  async function backupFiles(dir) {
    const names = [];
    for await (const [name, handle] of dir.entries()) if (handle.kind === 'file' && FILE.test(name)) names.push(name);
    return names.sort().reverse(); // newest first
  }

  // The newest file that is one of ours and isn't damaged.
  async function newest(dir) {
    for (const name of await backupFiles(dir)) {
      try {
        const raw = JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text());
        if (isEncrypted(raw)) return raw;
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
      }
    }
    return null;
  }

  const reasonFor = (err) =>
    err?.name === 'NotFoundError' ? 'missing' : err?.name === 'NotAllowedError' ? 'permission' : 'failed';

  function report(next) {
    problem = next;
    onChange();
  }

  async function write(data, day, force) {
    config = (await readConfig()) ?? null; // another tab may have turned this off
    if (!config) return report(null);
    if ((await config.dir.queryPermission({ mode: 'readwrite' })) !== 'granted') return report('permission');

    const count = Object.keys(data.days).length;
    // A sudden drop means this browser lost its history. Saving now would
    // replace a good backup with a worse one, so stop and ask.
    if (!force && (count < config.count - 3 || (count === 0 && config.count > 0))) return report('shrunk');
    const digest = await digestOf(data);
    if (count === 0 || (digest === config.digest && !problem)) return report(null);

    const text = await lock(data, config);
    const handle = await config.dir.getFileHandle(`food-tracker-encrypted-${day}.json`, { create: true });
    const out = await handle.createWritable(); // writes to the side, then swaps in, so a crash can't leave half a file
    await out.write(text);
    await out.close();
    if ((await (await handle.getFile()).text()) !== text) throw new Error('The saved file does not match');

    config = { ...config, savedAt: Date.now(), count, digest };
    await writeConfig(config);
    for (const old of (await backupFiles(config.dir)).slice(KEEP)) await config.dir.removeEntry(old).catch(() => {});
    report(null);
  }

  let queue = Promise.resolve();
  function run(data, day, { force = false } = {}) {
    if (!supported || !config) return Promise.resolve();
    const copy = structuredClone(data);
    queue = queue
      .then(() => navigator.locks.request(LOCK, () => write(copy, day, force)))
      .catch((err) => report(reasonFor(err)));
    return queue;
  }

  return {
    supported,
    canDecrypt,
    isEncrypted,
    unlock,

    status: () => ({
      on: !!config,
      folder: config?.dir.name ?? '',
      savedAt: config?.savedAt ?? null,
      count: config?.count ?? 0,
      problem,
    }),

    async start(listener) {
      onChange = listener;
      if (!supported) return;
      config = (await readConfig().catch(() => null)) ?? null;
      onChange();
    },

    // Opens the folder picker, so it has to be called straight from a click.
    async pick() {
      const dir = await window.showDirectoryPicker({ id: 'food-tracker', mode: 'readwrite', startIn: 'documents' });
      return { dir, previous: await newest(dir) };
    },

    // With a previous backup, the passphrase has to match it, and its data is
    // returned so missing days can be filled in.
    async turnOn({ dir, previous }, passphrase) {
      let made;
      if (previous) {
        made = await unlock(previous, passphrase);
      } else {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        made = { key: await makeKey(passphrase, salt, ITERATIONS), salt, iterations: ITERATIONS, data: null };
      }
      config = { dir, key: made.key, salt: made.salt, iterations: made.iterations, savedAt: null, count: 0, digest: null };
      await writeConfig(config);
      problem = null;
      return made.data;
    },

    async turnOff() {
      await stored('readwrite', (s) => s.delete('config'));
      config = null;
      report(null);
    },

    // Also has to be called straight from a click.
    allow: () => config.dir.requestPermission({ mode: 'readwrite' }),

    async readNewest() {
      const raw = await newest(config.dir);
      return raw && unlockWith(raw, config.key);
    },

    run,
  };
})();
