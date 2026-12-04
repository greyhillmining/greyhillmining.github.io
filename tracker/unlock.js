/* Greyhill Tracker (website copy): login page.
 * The company's data is published only as company-data.enc. The data is locked (AES-256-GCM) with a random
 * data key, and that key is locked again once per person with a key made from their own password
 * (PBKDF2-SHA-256). Signing in with a username and password unlocks it and loads it into this browser.
 * Signing out wipes this browser's copy. Without a valid login the file is unreadable. */
(function () {
  'use strict';
  var L = window.GHLocal; if (!L || !window.crypto || !crypto.subtle) return;
  var K = { user: 'gh.userName', role: 'gh.role', login: 'gh.login', at: 'gh.companyData' };
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } }
  function el(tag, a, kids) { var e = document.createElement(tag); Object.keys(a || {}).forEach(function (k) { if (k === 'text') e.textContent = a[k]; else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), a[k]); else e.setAttribute(k, a[k]); }); (kids || []).forEach(function (c) { if (c) e.appendChild(c); }); return e; }
  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
  var enc = new TextEncoder();
  function pwKey(pass, salt, iter) {
    return crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']).then(function (base) {
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    });
  }
  var BAD = 'The username or password is not right.';
  /* Start downloading the locked file as soon as the login page shows, so it is ready when the person presses Sign in. */
  var pre = null;
  function getBox() {
    if (!pre) pre = fetch('company-data.enc', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('The company data is not available right now.'); return r.json(); });
    pre.catch(function () { pre = null; });
    return pre;
  }
  function signIn(name, pass, step, connectOnly) {
    var uname = name.trim().toLowerCase(), box, acct; step = step || function () {};
    step('Checking your login…');
    return getBox().then(function (b) {
      box = b; return crypto.subtle.digest('SHA-256', enc.encode(uname));
    }).then(function (h) {
      acct = box.users && box.users[hex(h)]; if (!acct) throw new Error(BAD);
      return pwKey(pass, b64(acct.salt), box.iter);
    }).then(function (k) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(acct.iv) }, k, b64(acct.wk)).catch(function () { throw new Error(BAD); });
    }).then(function (raw) {
      step('Opening the company data…');
      return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    }).then(function (dk) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(box.iv) }, dk, b64(box.ct));
    }).then(function (buf) {
      var data = JSON.parse(new TextDecoder().decode(buf));
      var role = acct.role || 'staff', who = acct.name || name.trim();
      ls(K.role, role); ls(K.user, who); step('Loading into this browser…');
      /* Live shared data: the sync key travels inside the locked file, so only signed-in people get it. */
      var sy = data.sync; if (sy && sy.url && sy.key && sy.token) { ls('gh.sbUrl', sy.url); ls('gh.sbKey', sy.key); ls('gh.org', sy.org || 'greyhill'); ls('gh.sbToken', sy.token); }
      delete data.sync;
      /* Already signed in from before live sharing: only switch sharing on, keep everything on this device (it uploads next). */
      if (connectOnly) { if (!sy || !sy.token) throw new Error('Shared data is not switched on for this company yet.'); return { n: 0, name: acct.name || name.trim() }; }
      /* Stamp the file's own date, so any newer change already shared by other devices wins over it. */
      return L.importJson(data, sy ? { updatedAt: box.at || '2000-01-01T00:00:00Z' } : undefined).then(function (n) {
        return window.claude.use('user').then(function (u) { return u.id(); }).then(function (id) {
          var docs = {}; docs['erp_roles/' + id] = { role: role, name: who, by: 'login' };
          return L.importJson({ docs: docs });
        }).then(function () {
          ls(K.login, JSON.stringify({ u: uname, name: who, role: role, at: new Date().toISOString() }));
          ls(K.at, box.at || new Date().toISOString());
          return { n: n, name: who };
        });
      });
    });
  }
  function signOut() {
    [K.user, K.role, K.login, K.at, 'gh.sbUrl', 'gh.sbKey', 'gh.sbToken', 'gh.org', 'gh.sbAuth', 'gh.lastSync', 'gh.packs'].forEach(function (k) { ls(k, null); });
    var done = function () { location.reload(); };
    try { var rq = indexedDB.deleteDatabase('greyhill-tracker'); rq.onsuccess = rq.onerror = rq.onblocked = done; setTimeout(done, 1500); } catch (e) { done(); }
  }
  function session() { try { return JSON.parse(ls(K.login) || 'null'); } catch (e) { return null; } }

  var css = el('style', { text:
    'html.gh-locked body>*:not(#ghLogin):not(#ghInstallDlg):not(dialog){display:none!important}' +
    '#ghLogin{position:fixed;inset:0;z-index:9999;display:grid;grid-template-columns:1.15fr 1fr;background:#0b0d0e;font-family:Montserrat,system-ui,sans-serif;color:#fff}' +
    '#ghLogin .ph{background:#111 center/cover no-repeat;position:relative}#ghLogin .ph:after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.15),rgba(0,0,0,.75))}' +
    '#ghLogin .ph .cap{position:absolute;left:36px;right:36px;bottom:36px;z-index:1}#ghLogin .ph .cap b{display:block;font-size:30px;letter-spacing:.06em}#ghLogin .ph .cap span{color:#c9d1d3;font-size:14px}' +
    '#ghLogin .pn{display:flex;align-items:center;justify-content:center;padding:32px 20px;background:#0b0d0e;border-left:4px solid #29a9b2}' +
    '#ghLogin form{width:100%;max-width:360px;display:grid;gap:14px}' +
    '#ghLogin .brand{font-weight:800;letter-spacing:.22em;font-size:15px}#ghLogin .brand small{display:block;font-weight:600;letter-spacing:.5em;font-size:9px;color:#a3abad;margin-top:2px}' +
    '#ghLogin h1{font-size:24px;margin:18px 0 0}#ghLogin p.sub{margin:0;color:#a3abad;font-size:13.5px}' +
    '#ghLogin label{display:grid;gap:6px;font-size:12.5px;font-weight:600;color:#c9d1d3}' +
    '#ghLogin input{font:inherit;font-size:16px;padding:12px 13px;border:1px solid #2d3436;border-radius:10px;background:#151a1c;color:#fff;width:100%;box-sizing:border-box}#ghLogin input:focus{outline:2px solid #29a9b2;border-color:#29a9b2}' +
    '#ghLogin .pw{position:relative}#ghLogin .pw button{position:absolute;right:6px;top:50%;transform:translateY(-50%);background:transparent;border:0;color:#a3abad;font:inherit;font-size:12px;cursor:pointer;padding:6px}' +
    '#ghLogin .go{font:inherit;font-weight:700;font-size:15px;border:0;border-radius:10px;padding:13px;background:#29a9b2;color:#fff;cursor:pointer}#ghLogin .go[disabled]{opacity:.6;cursor:wait}' +
    '#ghLogin .msg{font-size:13px;min-height:18px;color:#a3abad}#ghLogin .msg.err{color:#ff8a80}#ghLogin .foot{font-size:11.5px;color:#6f787b;line-height:1.5}' +
    '@media (max-width:760px){#ghLogin{grid-template-columns:1fr;grid-template-rows:180px 1fr}#ghLogin .pn{border-left:0;border-top:4px solid #29a9b2;align-items:flex-start}#ghLogin .ph .cap{left:16px;bottom:16px}#ghLogin .ph .cap b{font-size:20px}}' +
    '#ghUserChip{display:inline-flex;align-items:center;gap:8px;margin-left:8px;font:600 12px Montserrat,system-ui,sans-serif;color:#fff}' +
    '#ghUserChip button{font:inherit;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;border-radius:999px;padding:5px 12px;cursor:pointer}#ghUserChip button.warn{background:#b3261e;border-color:#b3261e}' });
  document.head.appendChild(css);

  function loginPage() {
    document.documentElement.classList.add('gh-locked');
    var img = (window.GHIMG && (window.GHIMG.h_bags || window.GHIMG.h_plant)) || '';
    var u = el('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: '' });
    var p = el('input', { type: 'password', autocomplete: 'current-password', required: '' });
    var eye = el('button', { type: 'button', text: 'Show', 'aria-label': 'Show password', onclick: function () { var s = p.type === 'password'; p.type = s ? 'text' : 'password'; eye.textContent = s ? 'Hide' : 'Show'; } });
    var msg = el('div', { class: 'msg', role: 'status', 'aria-live': 'polite' });
    var go = el('button', { type: 'submit', class: 'go', text: 'Sign in' });
    var f = el('form', { novalidate: '' }, [
      el('div', { class: 'brand', text: 'GREYHILL MINING' }, [el('small', { text: 'LIMITED' })]),
      el('h1', { text: 'Sign in to the Tracker' }),
      el('p', { class: 'sub', text: 'Use the username and password your administrator gave you.' }),
      el('label', {}, [document.createTextNode('Username'), u]),
      el('label', {}, [document.createTextNode('Password'), el('div', { class: 'pw' }, [p, eye])]),
      go, msg,
      (window.GHInstall && !window.GHInstall.standalone) ? el('button', { type: 'button', id: 'ghInstallLogin', text: '⬇ Install as an app on this device', style: 'font:inherit;font-weight:600;font-size:13.5px;border:1px solid #29a9b2;border-radius:10px;padding:11px;background:transparent;color:#29a9b2;cursor:pointer', onclick: function () { window.GHInstall.install(); } }) : null,
      el('div', { class: 'foot', text: 'Company data is locked and opens only with a valid login. Signing out removes it from this browser. On a shared computer, always sign out when you finish.' })]);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!u.value.trim() || !p.value) { msg.className = 'msg err'; msg.textContent = 'Type your username and password.'; return; }
      go.disabled = true; msg.className = 'msg'; go.textContent = 'Signing in…';
      signIn(u.value, p.value, function (t) { msg.textContent = t; }).then(function (r) { msg.textContent = 'Welcome, ' + r.name + '. Opening the Tracker…'; location.reload(); })
        .catch(function (err) { go.disabled = false; go.textContent = 'Sign in'; msg.className = 'msg err'; msg.textContent = (err && err.message) || 'Could not sign in.'; p.select(); });
    });
    var ph = el('div', { class: 'ph' }, [el('div', { class: 'cap' }, [el('b', { text: 'GREYHILL TRACKER' }), el('span', { text: 'Plant, stock, sales and operations in one place.' })])]);
    if (img) ph.style.backgroundImage = 'url("' + img + '")';
    document.body.appendChild(el('div', { id: 'ghLogin', role: 'main' }, [ph, el('div', { class: 'pn' }, [f])]));
    setTimeout(function () { u.focus(); }, 30);
    getBox().catch(function () {});
  }
  function chip(s) {
    var out = el('button', { type: 'button', text: 'Sign out', title: 'Sign out and remove the company data from this browser' });
    var armed = 0;
    out.addEventListener('click', function () {
      if (!armed) { armed = 1; out.textContent = 'Click again to sign out'; out.className = 'warn'; setTimeout(function () { armed = 0; out.textContent = 'Sign out'; out.className = ''; }, 4000); return; }
      out.disabled = true; out.textContent = 'Signing out…'; signOut();
    });
    var c = el('span', { id: 'ghUserChip' }, [el('span', { text: '👤 ' + (s.name || s.u) }), out]);
    (document.querySelector('.bar > .wrap') || document.body).appendChild(c);
  }
  /* Lock the page straight away so nothing shows before the check; then show the login page only when locked data is published. */
  if (!session()) document.documentElement.classList.add('gh-locked');
  /* Devices signed in before live sharing: ask for the password once to connect, without wiping this device's entries. */
  function connectBar(s) {
    var p = el('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Your password', 'aria-label': 'Password', style: 'font:inherit;font-size:15px;padding:8px 10px;border-radius:8px;border:1px solid #2d3436;background:#151a1c;color:#fff;min-width:0;flex:1' });
    var msg = el('span', { style: 'font-size:12.5px;color:#a3abad;flex-basis:100%' , text: 'Your entries on this device stay and are uploaded for everyone.' });
    var go = el('button', { type: 'button', text: 'Turn on shared data', style: 'font:inherit;font-weight:700;border:0;border-radius:8px;padding:9px 14px;background:#29a9b2;color:#fff;cursor:pointer' });
    var run = function () {
      if (!p.value) { msg.textContent = 'Type your password.'; msg.style.color = '#ff8a80'; return; }
      go.disabled = true; go.textContent = 'Connecting…';
      signIn(s.u || 'admin', p.value, function () {}, true).then(function () { msg.style.color = '#a3abad'; msg.textContent = 'Connected. Uploading your entries…'; location.reload(); })
        .catch(function (e) { go.disabled = false; go.textContent = 'Turn on shared data'; msg.style.color = '#ff8a80'; msg.textContent = (e && e.message) || 'Could not connect.'; });
    };
    p.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); }); go.addEventListener('click', run);
    document.body.appendChild(el('div', { id: 'ghConnect', role: 'region', 'aria-label': 'Turn on shared data', style: 'position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:60;width:min(560px,calc(100% - 32px));background:#0b0d0e;color:#fff;border:1px solid #29a9b2;border-radius:14px;padding:14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;box-shadow:0 10px 30px rgba(0,0,0,.4);font-family:Montserrat,system-ui,sans-serif' }, [
      el('b', { text: 'Share this device\'s data with all devices', style: 'flex-basis:100%;font-size:14px' }), p, go, msg]));
  }
  /* Data packs: company data prepared outside the Tracker (e.g. maintenance sheets sent to Claude).
     packs.json is locked with the company sync key, so only signed-in devices can read it. Each pack is
     added once per device, only for documents this device does not have yet, stamped with the pack date,
     so anything already changed or deleted on any device wins over it. */
  function applyPacks() {
    var tok = ls('gh.sbToken'); if (!tok || !L.has) return Promise.resolve(0);
    var done = []; try { done = JSON.parse(ls('gh.packs') || '[]'); } catch (e) {}
    return fetch('packs.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : []; }).then(function (list) {
      list = (list || []).filter(function (p) { return p && p.id && done.indexOf(p.id) < 0; }); if (!list.length) return 0;
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode('ghpack|' + tok)).then(function (raw) {
        return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
      }).then(function (k) {
        var n = 0;
        return list.reduce(function (pr, p) {
          return pr.then(function () { return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(p.iv) }, k, b64(p.ct)); }).then(function (buf) {
            var docs = JSON.parse(new TextDecoder().decode(buf)), paths = Object.keys(docs), add = {};
            return Promise.all(paths.map(function (path) { return L.has(path).then(function (h) { if (!h) add[path] = docs[path]; }); })).then(function () {
              n += Object.keys(add).length; return L.importJson({ docs: add }, { updatedAt: p.at });
            }).then(function () { done.push(p.id); ls('gh.packs', JSON.stringify(done)); });
          }).catch(function () {});
        }, Promise.resolve()).then(function () { return n; });
      });
    }).catch(function () { return 0; });
  }
  function start() {
    var s = session();
    fetch('company-data.enc', { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      if (!r.ok) { document.documentElement.classList.remove('gh-locked'); return; }
      if (s) { chip(s); if (!ls('gh.sbToken')) connectBar(s); else applyPacks(); } else loginPage();
    }).catch(function () { if (s) chip(s); else document.documentElement.classList.remove('gh-locked'); });
  }
  /* When a new version of the Tracker has just been installed, reload once so it is used straight away. */
  try { if (navigator.serviceWorker && navigator.serviceWorker.controller) { var rl = false; navigator.serviceWorker.addEventListener('controllerchange', function () { if (rl) return; rl = true; location.reload(); }); } } catch (e) {}
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.GHUnlock = { signOut: signOut, session: session };
})();
