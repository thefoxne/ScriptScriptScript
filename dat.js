// ==UserScript==
// @name         Discord - Danbooru Artist
// @namespace    discord-artist-Tags
// @version      2.6.0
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
// @connect      danbooru.donmai.us
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';
  const BASE = 'https://danbooru.donmai.us';
  const TTL = 7 * 24 * 3600 * 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const cache = GM_getValue('cache', {});
  const inv = GM_getValue('inv', { t: 0, codes: {} });
  const resolved = GM_getValue('resolved', {});
  const queue = new Set();
  let lastError = '';
  let working = false;

  const getJSON = (params) => new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      url: `${BASE}/artists.json?${new URLSearchParams(params)}`, method: 'GET', timeout: 30000,
      fetch: true,
      cookiePartition: { topLevelSite: 'https://donmai.us' },
      onload: (r) => {
        if (r.status !== 200) return reject(new Error(`HTTP ${r.status} ${r.responseText.slice(0, 200)}`));
        try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(e); }
      },
      onerror: () => reject(new Error('Network error')),
      ontimeout: () => reject(new Error('Request timed out')),
    });
  });

  const failed = new Map();
  let batchOK = true;
  let saveTimer = null;

  function lookup(id) {
    const hit = cache[id];
    if ((!hit || Date.now() - hit.t > TTL) && !(Date.now() - failed.get(id) < 30000)) {
      queue.add(id);
      work();
    }
    return hit?.a;
  }

  function store(id, rows) {
    cache[id] = { t: Date.now(), a: rows.filter((r) => !r.is_deleted).map((r) => [r.id, r.name]) };
    saveTimer ||= setTimeout(() => { saveTimer = null; GM_setValue('cache', cache); }, 1000);
  }

  function fail(ids, e) {
    lastError = String(e.message || e);
    console.warn('[Danbooru]', ids.join(','), lastError);
    ids.forEach((id) => failed.set(id, Date.now()));
  }

  async function work() {
    if (working) return;
    working = true;
    await sleep(100);
    while (queue.size) {
      const ids = [...queue].slice(0, batchOK ? 40 : 3);
      if (batchOK) {
        try {
          const rows = await getJSON({ 'search[url_matches]': `/(${ids.join('|')})/`,
            only: 'id,name,is_deleted,urls[url]', limit: '1000' });
          ids.forEach((id) => store(id, rows.filter((r) => r.urls.some((u) => u.url.includes(id)))));
        } catch (e) {
          batchOK = false;
          console.warn('[Danbooru] batch lookup failed:', e.message);
          continue;
        }
      } else {
        await Promise.all(ids.map((id) =>
          getJSON({ 'search[url_matches]': id, only: 'id,name,is_deleted' })
            .then((rows) => store(id, rows), (e) => fail([id], e))));
      }
      ids.forEach((id) => queue.delete(id));
      scan();
      if (queue.size) await sleep(batchOK ? 500 : 1000);
    }
    working = false;
  }

  async function loadInvites() {
    if (Date.now() - inv.t < TTL) return;
    const codes = {};
    for (let page = 1; page <= 100; page++) {
      const rows = await getJSON({ 'search[url_matches]': 'discord.gg', only: 'id,name,is_deleted,urls[url]', limit: '200', page });
      if (!rows.length) break;
      for (const r of rows) {
        if (r.is_deleted) continue;
        for (const { url } of r.urls || []) {
          const code = url.match(/discord\.gg\/([\w-]+)/i)?.[1];
          if (code) (codes[code] ||= []).push([r.id, r.name]);
        }
      }
      await sleep(1500);
    }
    Object.assign(inv, { t: Date.now(), codes });
    GM_setValue('inv', inv);
  }

  async function resolveInvites() {
    for (const code of Object.keys(inv.codes)) {
      if (code in resolved) continue;
      const r = await fetch(`/api/v9/invites/${encodeURIComponent(code)}`, { credentials: 'omit' });
      if (r.status === 429) {
        const body = await r.json().catch(() => ({}));
        await sleep((body.retry_after || 60) * 1000);
        continue;
      }
      if (r.ok) resolved[code] = (await r.json()).guild?.id || '';
      else if (r.status === 404) resolved[code] = '';
      GM_setValue('resolved', resolved);
      await sleep(4000);
    }
  }

  function guildArtists(id) {
    const list = [...(lookup(id) || [])];
    for (const [code, artists] of Object.entries(inv.codes)) {
      if (resolved[code] !== id) continue;
      for (const a of artists) if (!list.some((x) => x[0] === a[0])) list.push(a);
    }
    return list;
  }

  function fromFiber(el, pick) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key && el[key];
    for (let i = 0; f && i < 60; i++, f = f.return) {
      const id = f.memoizedProps && pick(f.memoizedProps);
      if (id) return id;
    }
    return null;
  }
  const userId = (p) => p.user?.id || p.author?.id || p.message?.author?.id;
  const replyId = (p) => p.referencedMessage?.message?.author?.id;

  GM_addStyle(`
    .dbr-artist { margin-left: .25em; font: inherit; color: #7dd3fc; -webkit-text-fill-color: #7dd3fc; cursor: pointer; white-space: nowrap; }
    .dbr-artist:hover { text-decoration: underline; }
  `);

  function setBadge(el, artists) {
    let badge = el.querySelector(':scope > .dbr-artist');
    if (!artists?.length) return badge?.remove();
    const sig = artists.map((a) => a[0]).join(',');
    if (badge?.dataset.sig === sig) return;
    badge?.remove();
    const nameEl = el.id?.startsWith('message-username-') ? el.firstElementChild : null;
    badge = document.createElement('span');
    badge.className = 'dbr-artist';
    badge.dataset.sig = sig;
    badge.textContent = `(${artists.slice(0, 3).map((a) => a[1].replace(/_/g, ' ')).join(', ')}${artists.length > 3 ? ', …' : ''})`;
    badge.title = 'Open Danbooru page';
    badge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.open(`${BASE}/artists/${artists[0][0]}`, '_blank', 'noopener');
    });
    if (nameEl) {
      nameEl.after(badge);
    } else el.append(badge);
  }

  const USER_SELECTORS = [
    '[id^="message-username-"]',
    '[class*="repliedMessage"] [class*="username"]',
    '[class*="members"] [class*="name"] > [class*="username"]',
    '[class*="members"] [class*="name"] > [class*="name"]',
    '[class*="privateChannels"] [class*="name"] > [class*="overflow"]',
    '[class*="voiceUser"] [class*="username"]',
  ].join(',');
  const GUILD_SELECTORS = [
    '[class*="sidebarList"] header h2',
    'nav header h2',
    'nav [class*="header"] h2',
    'nav [class*="header"] h1',
  ];

  function bigName(box) {
    let best = null, size = 17.9;
    for (const el of box.querySelectorAll('h1, h2, div, span')) {
      if (el.classList.contains('dbr-artist')) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs > size) { best = el; size = fs; }
    }
    return best;
  }

  function scanProfiles(doc) {
    for (const img of doc.querySelectorAll('img[src*="/avatars/"]')) {
      if (img.width < 60 && img.getBoundingClientRect().width < 60) continue;
      const id = img.src.match(/(?:avatars|users)\/(\d{15,21})\//)?.[1];
      if (!id) continue;
      let box = img.parentElement, name = null;
      for (let i = 0; box && i < 9 && !name; i++, box = box.parentElement) name = bigName(box);
      if (name) setBadge(name, lookup(id));
    }
  }

  function scan() {
    const doc = unsafeWindow.document;
    for (const el of doc.querySelectorAll(USER_SELECTORS)) {
      if (!el.id?.startsWith('message-username-') && el.querySelector('[class*="username"]')) {
        el.querySelector(':scope > .dbr-artist')?.remove();
        continue;
      }
      const isReply = el.closest('[class*="repliedMessage"]');
      let id = fromFiber(el, isReply ? replyId : userId);
      if (!id && el.id?.startsWith('message-username-')) {
        const src = el.closest('li')?.querySelector('img[class*="avatar"]:not([class*="reply" i])')?.src || '';
        id = src.match(/(?:\/avatars\/|\/users\/)(\d{15,21})\//)?.[1];
      }
      setBadge(el, id && lookup(id));
    }
    scanProfiles(doc);
    const guildId = location.pathname.match(/^\/channels\/(\d+)/)?.[1];
    const header = GUILD_SELECTORS.map((s) => doc.querySelector(s)).find(Boolean);
    if (header) setBadge(header, guildId && guildArtists(guildId));
  }

  let timer = null;
  new MutationObserver(() => {
    timer ||= setTimeout(() => { timer = null; scan(); }, 100);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  GM_registerMenuCommand('Refresh all lookups', () => {
    for (const k of Object.keys(cache)) delete cache[k];
    GM_setValue('cache', cache);
    scan();
  });
  GM_registerMenuCommand('Diagnostics', () => {
    const els = [...unsafeWindow.document.querySelectorAll('[id^="message-username-"]')];
    const ids = els.map((el) => fromFiber(el, userId)).filter(Boolean);
    alert([
      'IDs looked up: ' + Object.keys(cache).length + ', pending: ' + queue.size,
      'Last error: ' + (lastError || 'none'),
      'Names in chat: ' + els.length + ', IDs read: ' + ids.length,
      'IDs found on Danbooru: ' + ([...new Set(ids)].filter((i) => cache[i]?.a.length).join(', ') || 'none'),
    ].join('\n'));
  });
  scan();
  loadInvites().then(resolveInvites).catch((e) => console.warn('[Danbooru] invite links:', e.message));
})();
