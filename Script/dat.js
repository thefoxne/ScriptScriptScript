// ==UserScript==
// @name         Discord - Danbooru Artist Names
// @namespace    discord-danbooru-artist-en
// @version      4.3.0
// @description  Shows Danbooru artist names next to Discord usernames and server names
// @match        https://discord.com/*
// @match        https://ptb.discord.com/*
// @match        https://canary.discord.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @grant        unsafeWindow
// @grant        GM_info
// @connect      danbooru.donmai.us
// @connect      raw.githubusercontent.com
// @updateURL    https://raw.githubusercontent.com/thefoxne/ScriptScriptScript/main/Script/dat.js
// @downloadURL  https://raw.githubusercontent.com/thefoxne/ScriptScriptScript/main/Script/dat.js
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';
  const BASE = 'https://danbooru.donmai.us';
  const TTL = 7 * 864e5;
  const page = unsafeWindow;
  const UPDATE_URL = 'https://raw.githubusercontent.com/thefoxne/ScriptScriptScript/main/Script/dat.js';
  const SESSION = Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const cache = GM_getValue('cache', {});
  const inv = GM_getValue('inv', { t: 0, codes: {} });
  const resolved = GM_getValue('resolved', {});
  const guilds = {};
  const queue = new Set();
  const failed = new Map();
  let working = false, batchOK = true, saveTimer = 0, scanTimer = 0, header = null, lastError = '';

  const query = (q, extra) => new Promise((resolve, reject) => {
    const params = { 'search[url_matches]': q, only: 'id,name,is_deleted,urls[url]', limit: 1000, ...extra };
    GM_xmlhttpRequest({
      url: `${BASE}/artists.json?${new URLSearchParams(params)}`,
      timeout: 30000,
      fetch: true,
      cookiePartition: { topLevelSite: 'https://donmai.us' },
      onload: (r) => {
        if (r.status !== 200) return reject(new Error(`HTTP ${r.status} ${r.responseText.slice(0, 200)}`));
        try { resolve(JSON.parse(r.responseText).filter((a) => !a.is_deleted)); } catch (e) { reject(e); }
      },
      onerror: () => reject(new Error('Network error')),
      ontimeout: () => reject(new Error('Request timed out')),
    });
  });

  const pairs = (rows, id) => rows.filter((a) => a.urls.some((u) => u.url.includes(id))).map((a) => [a.id, a.name]);

  function report(e) {
    lastError = String(e.message || e);
    console.warn('[Danbooru]', lastError);
  }

  function store(ids, rows) {
    for (const id of ids) cache[id] = { t: Date.now(), s: SESSION, a: pairs(rows, id) };
    saveTimer ||= setTimeout(() => { saveTimer = 0; GM_setValue('cache', cache); }, 1000);
  }

  function lookup(id) {
    const hit = cache[id];
    if ((!hit || Date.now() - hit.t > TTL || (!hit.a.length && hit.s !== SESSION)) && !(Date.now() - failed.get(id) < 30000)) {
      queue.add(id);
      work();
    }
    return hit?.a;
  }

  async function work() {
    if (working) return;
    working = true;
    await sleep(100);
    while (queue.size) {
      const ids = [...queue].slice(0, batchOK ? 40 : 3);
      if (batchOK) {
        try {
          store(ids, await query(`/(${ids.join('|')})/`));
        } catch (e) {
          batchOK = false;
          report(e);
          continue;
        }
      } else {
        await Promise.all(ids.map((id) => query(id).then((rows) => store([id], rows), (e) => {
          failed.set(id, Date.now());
          report(e);
        })));
      }
      ids.forEach((id) => queue.delete(id));
      schedule();
      if (queue.size) await sleep(batchOK ? 500 : 1000);
    }
    working = false;
  }

  function guildArtists(id) {
    if (!guilds[id]) {
      guilds[id] = [];
      query(id).then(
        (rows) => { guilds[id] = pairs(rows, id); schedule(); },
        (e) => { report(e); setTimeout(() => { delete guilds[id]; schedule(); }, 30000); },
      );
    }
    const all = new Map(guilds[id]);
    for (const code in inv.codes) {
      if (resolved[code] === id) for (const [a, name] of inv.codes[code]) all.set(a, name);
    }
    return [...all];
  }

  async function syncInvites() {
    if (Date.now() - inv.t > TTL) {
      const codes = {};
      for (let n = 1; n <= 100; n++) {
        const rows = await query('discord.gg', { limit: 200, page: n });
        if (!rows.length) break;
        for (const a of rows) {
          for (const { url } of a.urls) {
            const code = url.match(/discord\.gg\/([\w-]+)/i)?.[1];
            if (code) (codes[code] ||= []).push([a.id, a.name]);
          }
        }
        await sleep(1500);
      }
      GM_setValue('inv', Object.assign(inv, { t: Date.now(), codes }));
    }
    for (const code of Object.keys(inv.codes).filter((c) => !(c in resolved))) {
      const r = await fetch(`/api/v9/invites/${encodeURIComponent(code)}`, { credentials: 'omit' });
      if (r.status === 429) {
        await sleep(((await r.json().catch(() => ({}))).retry_after || 60) * 1000);
        continue;
      }
      if (r.ok) resolved[code] = (await r.json()).guild?.id || '';
      else if (r.status === 404) resolved[code] = '';
      GM_setValue('resolved', resolved);
      await sleep(4000);
    }
  }

  function fromFiber(el, pick) {
    let f = el[Object.keys(el).find((k) => k.startsWith('__reactFiber$'))];
    for (let i = 0; f && i < 60; i++, f = f.return) {
      const value = f.memoizedProps && pick(f.memoizedProps);
      if (value) return value;
    }
    return null;
  }
  const userId = (p) => p.user?.id || p.author?.id || p.message?.author?.id;
  const replyId = (p) => p.referencedMessage?.message?.author?.id;
  const avatarId = (src) => src?.match(/(?:avatars|users)\/(\d{15,21})\//)?.[1];

  function setBadge(el, artists) {
    let badge = el.querySelector(':scope > .dbr-artist');
    if (!artists?.length) return badge?.remove();
    const sig = artists.map((a) => a[0]).join();
    if (badge?.dataset.sig === sig) return;
    badge?.remove();
    badge = page.document.createElement('span');
    badge.className = 'dbr-artist';
    badge.dataset.sig = sig;
    badge.textContent = `(${artists.slice(0, 3).map((a) => a[1].replace(/_/g, ' ')).join(', ')}${artists.length > 3 ? ', …' : ''})`;
    badge.title = 'Open Danbooru page';
    badge.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      page.open(`${BASE}/artists/${artists[0][0]}`, '_blank', 'noopener');
    };
    if (el.id?.startsWith('message-username-') && el.firstElementChild) el.firstElementChild.after(badge);
    else el.append(badge);
  }

  const USERS = [
    '[id^="message-username-"]',
    '[class*="repliedMessage"] [class*="username"]',
    '[class*="members"] [class*="name"] > [class*="username"]',
    '[class*="members"] [class*="name"] > [class*="name"]',
    '[class*="privateChannels"] [class*="name"] > [class*="overflow"]',
    '[class*="voiceUser"] [class*="username"]',
  ].join();

  function scanUsers(doc) {
    for (const el of doc.querySelectorAll(USERS)) {
      const message = el.id?.startsWith('message-username-');
      if (!message && el.querySelector('[class*="username"]')) {
        setBadge(el, null);
        continue;
      }
      let id = fromFiber(el, el.closest('[class*="repliedMessage"]') ? replyId : userId);
      if (!id && message) id = avatarId(el.closest('li')?.querySelector('img[class*="avatar"]:not([class*="reply" i])')?.src);
      setBadge(el, id && lookup(id));
    }
  }

  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();

  function bigName(box) {
    let best = null, size = 17.9;
    for (const el of box.querySelectorAll('h1, h2, div, span')) {
      if (el.classList.contains('dbr-artist') || !ownText(el)) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs > size) { best = el; size = fs; }
    }
    return best;
  }

  function scanProfiles(doc) {
    for (const img of doc.querySelectorAll('img[src*="/avatars/"]')) {
      if (img.width < 60) continue;
      const id = avatarId(img.src);
      if (!id) continue;
      let box = img.parentElement, name = null;
      for (let i = 0; box && i < 9 && !name; i++, box = box.parentElement) name = bigName(box);
      if (name) setBadge(name, lookup(id));
    }
  }

  const currentGuild = () => location.pathname.match(/^\/channels\/(\d+)/)?.[1];

  function inSidebar(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.left > 50 && r.left < 200 && r.top > 30 && r.top < 110;
  }

  function findHeader(doc, guildId) {
    const names = new Set(document.title.split(/ \| | - /).map((t) => t.trim())
      .filter((t) => t && !t.startsWith('#') && !t.endsWith('Discord')));
    for (const el of doc.querySelectorAll('[data-list-item-id^="channels___"]')) {
      const name = fromFiber(el, (p) => p.guild?.id === guildId && p.guild.name);
      if (name) { names.add(name.trim()); break; }
    }
    if (header?.isConnected && names.has(ownText(header)) && inSidebar(header)) return header;
    const walker = doc.createTreeWalker(doc.body, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (names.has(n.textContent.trim()) && inSidebar(n.parentElement)) return n.parentElement;
    }
    return null;
  }

  function scanGuild(doc) {
    const guildId = currentGuild();
    const artists = guildId ? guildArtists(guildId) : [];
    const found = artists.length ? findHeader(doc, guildId) : null;
    header = found;
    placeGuildBadge(doc, artists);
  }

  function placeGuildBadge(doc, artists) {
    let host = doc.querySelector('.dbr-guild');
    if (!header) return host?.remove();
    let box = header.closest('[role="button"]');
    if (!box) {
      box = header;
      while (box.parentElement && !box.querySelector('svg')) box = box.parentElement;
    }
    if (box.nextElementSibling !== host || !host) {
      host?.remove();
      host = doc.createElement('span');
      host.className = 'dbr-guild';
      box.after(host);
    }
    const { fontSize, fontWeight } = getComputedStyle(header);
    Object.assign(host.style, { fontSize, fontWeight });
    setBadge(host, artists);
  }

  function scan() {
    scanTimer = 0;
    const doc = page.document;
    scanUsers(doc);
    scanProfiles(doc);
    scanGuild(doc);
  }

  function schedule() {
    scanTimer ||= setTimeout(scan, 150);
  }

  GM_addStyle(`
    .dbr-artist { margin-left: .25em; font: inherit; color: #7dd3fc; -webkit-text-fill-color: #7dd3fc; cursor: pointer; white-space: nowrap; }
    .dbr-guild { align-self: center; margin-right: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dbr-artist:hover { text-decoration: underline; }
  `);

  const newer = (a, b) => {
    const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }
    return false;
  };

  function checkUpdate(manual) {
    GM_xmlhttpRequest({
      url: `${UPDATE_URL}?t=${Date.now()}`,
      timeout: 15000,
      onload: (r) => {
        const latest = r.responseText.match(/@version\s+([\d.]+)/)?.[1];
        const current = GM_info.script.version;
        if (r.status !== 200 || !latest) return manual && alert('Could not check for updates.');
        GM_setValue('lastCheck', Date.now());
        if (!newer(latest, current)) return manual && alert('You are on the latest version (' + current + ').');
        const text = 'New version available ' + latest + '. You are using ' + current;
        if (UPDATE_URL.endsWith('.user.js') && confirm(text + '. Open the install page?')) page.open(UPDATE_URL, '_blank');
        else if (!UPDATE_URL.endsWith('.user.js')) alert(text + '. Tampermonkey will update it automatically, or use Dashboard → Utilities to update now.');
      },
      onerror: () => manual && alert('Could not check for updates.'),
      ontimeout: () => manual && alert('Could not check for updates.'),
    });
  }

  GM_registerMenuCommand('Check for updates', () => checkUpdate(true));
  if (Date.now() - GM_getValue('lastCheck', 0) > 864e5) checkUpdate(false);

  GM_registerMenuCommand('Refresh all lookups', () => {
    for (const map of [cache, guilds]) for (const key in map) delete map[key];
    GM_setValue('cache', cache);
    batchOK = true;
    schedule();
  });

  GM_registerMenuCommand('Diagnostics', () => alert([
    'IDs looked up: ' + Object.keys(cache).length + ', pending: ' + queue.size,
    'Server: ' + currentGuild() + ', artists: ' + (guilds[currentGuild()]?.length ?? 0),
    'Server name element: ' + (header ? 'found' : 'not found'),
    'Last error: ' + (lastError || 'none'),
  ].join('\n')));

  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  schedule();
  syncInvites().catch(report);
})();
