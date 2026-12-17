/* Greyhill Tracker desktop: backup and sync to Supabase.
 *
 * Works with local-db.js. Every change made on this computer is marked "dirty".
 * Sync = 1) pull rows changed on the server since the last pull (newer copy wins),
 *        2) push this computer's dirty rows, 3) mark them clean.
 * Runs on the Sync button, when the computer comes back online, and every 5 minutes.
 * Offline, nothing is lost: changes wait in IndexedDB until the next sync.
 *
 * Setup (once): create a Supabase project, run supabase-setup.sql, then open
 * Sync in the app and enter the project URL, the anon (public) key, and the email
 * and password of a user you created in Supabase > Authentication.
 */
(function () {
  'use strict';
  var L = window.GHLocal; if (!L) return;
  var SUPABASE_JS = 'lib/supabase-js-2.45.4.min.js';   // stored with the app
  var TABLE = 'tracker_docs', PAGE = 500, BATCH = 100, EVERY_MS = 5 * 60 * 1000;
  var sb = null, busy = false, state = { text: 'Not backed up yet', kind: 'idle' };

  function ls(k, v) { try { if (arguments.length > 1) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } return localStorage.getItem(k); } catch (e) { return null; } }
  function cfg() { return { url: ls('gh.sbUrl') || '', key: ls('gh.sbKey') || '', org: ls('gh.org') || 'greyhill', token: ls('gh.sbToken') || '' }; }
  /* Live mode (website login): the company sync key comes from the locked data file; no Supabase sign-in needed.
     Only two database functions are open, and they refuse anyone without that key. */
  function live() { var c = cfg(); return !!(c.url && c.key && c.token); }
  function rpc(fn, args) {
    var c = cfg();
    return fetch(c.url + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ p_org: c.org, p_key: c.token }, args)) })
      .then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} if (!r.ok) throw new Error((j && j.message) || ('Server error ' + r.status)); return j; }); });
  }
  var liveApi = {
    pull: function (after) { return rpc('gh_pull', { p_after: after, p_limit: PAGE }).then(function (rows) { return { data: rows || [] }; }); },
    push: function (rows) { return rpc('gh_push', { p_rows: rows }).then(function () { return {}; }); }
  };
  function loadScript(src) {
    return new Promise(function (res, rej) { if (window.supabase) return res(); var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Could not load Supabase. Are you online?')); }; document.head.appendChild(s); });
  }
  function client() {
    var c = cfg(); if (!c.url || !c.key) return Promise.resolve(null);
    if (sb) return Promise.resolve(sb);
    return loadScript(SUPABASE_JS).then(function () {
      sb = window.supabase.createClient(c.url, c.key, { auth: { persistSession: true, storageKey: 'gh.sbAuth' } });
      return sb;
    });
  }
  function setState(text, kind) { state = { text: text, kind: kind || 'idle' }; paint(); }
  function timeStr(iso) { try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return iso; } }

  /* ---------- the sync itself ---------- */
  var running = null;
  function syncNow(manual) {
    if (busy && running) return (running = running.then(function () { return syncOnce(manual); }));   // run again right after the current one
    return (running = syncOnce(manual));
  }
  function syncOnce(manual) {
    if (busy) return Promise.resolve();
    if (!navigator.onLine) { setState('Offline. ' + L.dirty().length + ' changes saved on this computer', 'warn'); return Promise.resolve(); }
    busy = true; setState('Syncing…', 'busy');
    var c = cfg(), pulled = 0, pushed = 0;
    return L.ready.then(function () { return live() ? liveApi : client(); }).then(function (s) {
      if (!s) throw Object.assign(new Error('Backup is not set up'), { quiet: !manual });
      return (s === liveApi ? Promise.resolve({ data: { session: true } }) : s.auth.getSession()).then(function (r) {
        if (!r.data.session) throw Object.assign(new Error('Sign in to back up'), { quiet: !manual });
        return L.meta('lastPull');
      }).then(function (since) {
        /* 1) pull, page by page, ordered by the server's own clock (synced_at) */
        var maxSeen = since || '1970-01-01T00:00:00Z';
        function page(after) {
          return (s === liveApi ? s.pull(after) : s.from(TABLE).select('path,data,deleted,updated_at,synced_at').eq('org', c.org)
            .gt('synced_at', after).order('synced_at', { ascending: true }).limit(PAGE))
            .then(function (r) {
              if (r.error) throw r.error;
              var rows = r.data || [];
              return rows.reduce(function (p, row) {
                return p.then(function () {
                  return L.applyRemote({ path: row.path, data: row.data, deleted: row.deleted, updatedAt: row.updated_at })
                    .then(function (ok) { if (ok) pulled++; });
                });
              }, Promise.resolve()).then(function () {
                if (rows.length) maxSeen = rows[rows.length - 1].synced_at;
                return rows.length === PAGE ? page(maxSeen) : null;
              });
            });
        }
        return page(maxSeen).then(function () { return L.meta('lastPull', maxSeen); });
      }).then(function () {
        /* 2) push this computer's changes, in batches */
        var dirty = L.dirty(), stamp = new Date().toISOString();
        var batches = []; for (var i = 0; i < dirty.length; i += BATCH) batches.push(dirty.slice(i, i + BATCH));
        return batches.reduce(function (p, b) {
          return p.then(function () {
            var rows = b.map(function (r) { return { org: c.org, path: r.path, coll: r.coll, data: r.data, deleted: !!r.deleted, updated_at: r.updatedAt }; });
            return (s === liveApi ? s.push(rows) : s.from(TABLE).upsert(rows, { onConflict: 'org,path' })).then(function (res) {
              if (res.error) throw res.error;
              pushed += rows.length;
              return L.markClean(b.map(function (r) { return r.path; }), stamp);   // 3) mark clean
            });
          });
        }, Promise.resolve());
      });
    }).then(function () {
      var at = new Date().toISOString(); ls('gh.lastSync', at);
      setState((live() ? 'Shared with all devices · last checked ' : 'Backed up ') + timeStr(at) + (pulled || pushed ? ' (' + pushed + ' sent, ' + pulled + ' received)' : ''), 'ok');
    }).catch(function (e) {
      var n = L.dirty().length;
      if (e && e.quiet) setState(n ? n + ' changes only on this computer' : (e.message || 'Not backed up'), n ? 'warn' : 'idle');
      else setState('Backup failed: ' + ((e && e.message) || e), 'err');
    }).then(function () { busy = false; });
  }

  /* ---------- small UI: a button in the header and a dialog ---------- */
  var css = '' +
    '#ghSyncBtn{display:inline-flex;align-items:center;gap:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;border-radius:999px;padding:5px 12px;font:600 12px Montserrat,system-ui,sans-serif;cursor:pointer;white-space:nowrap}' +
    '#ghSyncBtn i{width:8px;height:8px;border-radius:50%;background:#9aa0a6;display:inline-block}' +
    '#ghSyncBtn[data-k=ok] i{background:#29a9b2}#ghSyncBtn[data-k=warn] i{background:#e0a020}#ghSyncBtn[data-k=err] i{background:#d9534f}#ghSyncBtn[data-k=busy] i{background:#fff;animation:ghp 1s infinite}' +
    '@keyframes ghp{50%{opacity:.2}}' +
    '#ghSyncDlg{border:none;border-radius:12px;padding:0;max-width:440px;width:calc(100% - 32px);max-height:calc(100vh - 32px);overflow:auto;font:14px Montserrat,system-ui,sans-serif;color:#111}' +
    '#ghSyncDlg::backdrop{background:rgba(0,0,0,.45)}#ghSyncDlg .hd{background:#000;color:#fff;padding:14px 18px;font-weight:700}' +
    '#ghSyncDlg .bd{padding:16px 18px;display:grid;gap:10px}#ghSyncDlg label{display:grid;gap:4px;font-size:12px;font-weight:600;color:#444}' +
    '#ghSyncDlg input{font:14px system-ui,sans-serif;padding:8px 10px;border:1px solid #ccc;border-radius:8px}' +
    '#ghSyncDlg .row{display:flex;gap:8px;flex-wrap:wrap}#ghSyncDlg button{font:600 13px Montserrat,system-ui,sans-serif;padding:8px 14px;border-radius:8px;border:1px solid #29a9b2;background:#fff;color:#1d7d84;cursor:pointer}' +
    '#ghSyncDlg button.pri{background:#29a9b2;color:#fff}#ghSyncDlg .st{font-size:13px;padding:8px 10px;border-radius:8px;background:#f1f3f4}#ghSyncDlg h4{margin:6px 0 0;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#666}' +
    '#ghSyncDlg small{color:#666}';
  var btn, dlg;
  function paint() {
    if (btn) { btn.dataset.k = state.kind; btn.lastChild.textContent = live() && (state.kind === 'busy' || state.kind === 'ok') ? 'Live · shared' : state.kind === 'busy' ? 'Syncing…' : state.kind === 'ok' ? 'Backed up' : state.kind === 'err' ? 'Backup failed' : state.kind === 'warn' ? 'Not backed up' : 'Backup'; btn.title = state.text; }
    var st = document.getElementById('ghSyncSt'); if (st) st.textContent = state.text;
  }
  function el(tag, attrs, kids) { var e = document.createElement(tag); Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]); else e.setAttribute(k, attrs[k]); }); (kids || []).forEach(function (c) { if (c) e.appendChild(c); }); return e; }
  function field(label, id, type, val, ph) { return el('label', { text: label }, [el('input', { id: id, type: type || 'text', value: val || '', placeholder: ph || '', autocomplete: 'off' })]); }
  function v(id) { return (document.getElementById(id) || {}).value || ''; }

  function openDialog() {
    if (!dlg) {
      var c = cfg();
      dlg = el('dialog', { id: 'ghSyncDlg' }, [
        el('div', { class: 'hd', text: 'Backup and sync' }),
        el('div', { class: 'bd' }, [
          el('div', { class: 'st', id: 'ghSyncSt', text: state.text }),
          el('small', { text: 'Your data is always saved on this computer first, so the app works offline. Backup copies it to your Supabase project, and other computers signed in to the same project receive it.' }),
          field('Your name (shown in the audit log)', 'ghName', 'text', ls('gh.userName') || '', 'e.g. Abdullah'),
          el('h4', { text: 'Supabase project' }),
          field('Project URL', 'ghUrl', 'url', c.url, 'https://xxxx.supabase.co'),
          field('Anon public key', 'ghKey', 'text', c.key, 'eyJhbGci…'),
          field('Company code (same on every computer)', 'ghOrg', 'text', c.org, 'greyhill'),
          el('h4', { text: 'Sign in' }),
          field('Email', 'ghEmail', 'email', '', ''),
          field('Password', 'ghPass', 'password', '', ''),
          el('div', { class: 'row' }, [
            el('button', { class: 'pri', text: 'Save and sign in', onclick: signIn }),
            el('button', { text: 'Sync now', onclick: function () { syncNow(true); } }),
            el('button', { text: 'Sign out', onclick: signOut })
          ]),
          el('h4', { text: 'Backup file' }),
          el('div', { class: 'row' }, [
            el('button', { text: 'Download backup (.json)', onclick: downloadBackup }),
            el('button', { text: 'Restore from file…', onclick: function () { document.getElementById('ghFile').click(); } }),
            el('input', { id: 'ghFile', type: 'file', accept: '.json,application/json', style: 'display:none', onchange: restore })
          ]),
          el('div', { class: 'row', style: 'justify-content:flex-end' }, [el('button', { text: 'Close', onclick: function () { dlg.close(); } })])
        ])
      ]);
      document.body.appendChild(dlg);
    }
    paint(); dlg.showModal();
  }
  function signIn() {
    ls('gh.userName', v('ghName').trim() || null);
    var url = v('ghUrl').trim().replace(/\/+$/, ''), key = v('ghKey').trim();
    if (url !== cfg().url || key !== cfg().key) sb = null;
    ls('gh.sbUrl', url || null); ls('gh.sbKey', key || null); ls('gh.org', v('ghOrg').trim() || 'greyhill');
    if (!url || !key) { setState('Enter the project URL and key.', 'err'); return; }
    var email = v('ghEmail').trim(), pass = v('ghPass');
    client().then(function (s) {
      if (!email) return syncNow(true);
      setState('Signing in…', 'busy');
      return s.auth.signInWithPassword({ email: email, password: pass }).then(function (r) {
        if (r.error) throw r.error;
        document.getElementById('ghPass').value = '';
        busy = false; return syncNow(true);
      });
    }).catch(function (e) { busy = false; setState('Sign in failed: ' + (e.message || e), 'err'); });
  }
  function signOut() { client().then(function (s) { return s && s.auth.signOut(); }).then(function () { setState('Signed out. Data stays on this computer.', 'idle'); }); }
  function downloadBackup() {
    var blob = new Blob([JSON.stringify(L.exportJson())], { type: 'application/json' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'greyhill-tracker-backup-' + new Date().toISOString().slice(0, 10) + '.json'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function restore(e) {
    var f = e.target.files[0]; if (!f) return;
    f.text().then(function (t) { return L.importJson(JSON.parse(t)); })
      .then(function (n) { setState('Restored ' + n + ' records from ' + f.name + '.', 'ok'); e.target.value = ''; })
      .catch(function (x) { setState('That file could not be restored: ' + x.message, 'err'); });
  }

  function mount() {
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    btn = el('button', { id: 'ghSyncBtn', type: 'button', onclick: openDialog }, [el('i'), el('span', { text: 'Backup' })]);
    var host = document.querySelector('.bar > .wrap') || document.body;
    host.appendChild(btn);
    var last = ls('gh.lastSync'); if (last) setState('Last backup ' + new Date(last).toLocaleString(), 'idle'); else paint();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.addEventListener('online', function () { syncNow(false); });
  window.addEventListener('offline', function () { setState('Offline. Changes are saved on this computer.', 'warn'); });
  L.ready.then(function () {
    setTimeout(function () { syncNow(false); }, live() ? 300 : 3000);
    setInterval(function () { syncNow(false); }, live() ? 10000 : EVERY_MS);   // live: check for other devices' changes every 10 s
  });
  /* Live: send this device's changes a moment after they are made. */
  var dt = null;
  window.addEventListener('ghdb:change', function () { if (!live() || !L.dirty().length) return; clearTimeout(dt); dt = setTimeout(function () { syncNow(false); }, 1200); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && live()) syncNow(false); });
  window.GHSync = { syncNow: syncNow, openDialog: openDialog, live: live, fileRpc: function (fn, args) { return live() ? rpc(fn, args) : Promise.reject(new Error('Not connected to the shared data')); } };
})();
