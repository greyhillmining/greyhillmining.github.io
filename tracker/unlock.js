/* Greyhill Tracker (website copy): "Open company data".
 * The company's data is published only as company-data.enc, locked with AES-256-GCM using a key made
 * from the company password (PBKDF2-SHA-256). Entering the password downloads, unlocks and loads it
 * into this browser's own database. Without the password the file is unreadable. */
(function () {
  'use strict';
  var L = window.GHLocal; if (!L || !window.crypto || !crypto.subtle) return;
  var FLAG = 'gh.companyData';
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function el(tag, a, kids) { var e = document.createElement(tag); Object.keys(a || {}).forEach(function (k) { if (k === 'text') e.textContent = a[k]; else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), a[k]); else e.setAttribute(k, a[k]); }); (kids || []).forEach(function (c) { if (c) e.appendChild(c); }); return e; }
  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function unlock(pass) {
    return fetch('company-data.enc', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('No company data has been published yet.'); return r.json(); }).then(function (box) {
      return crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']).then(function (base) {
        return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(box.salt), iterations: box.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      }).then(function (key) {
        return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(box.iv) }, key, b64(box.ct)).catch(function () { throw new Error('That password is not right.'); });
      }).then(function (buf) {
        var data = JSON.parse(new TextDecoder().decode(buf));
        return L.importJson(data).then(function (n) { ls(FLAG, box.at || new Date().toISOString()); return { n: n, at: box.at }; });
      });
    });
  }
  var css = el('style', { text:
    '#ghOpenBtn{display:inline-flex;align-items:center;gap:6px;border:1px solid #29a9b2;background:#29a9b2;color:#fff;border-radius:999px;padding:5px 12px;font:600 12px Montserrat,system-ui,sans-serif;cursor:pointer;margin-left:8px}' +
    '#ghOpenBtn.done{background:transparent;color:#fff;border-color:rgba(255,255,255,.35)}' +
    '#ghOpenDlg{border:0;border-radius:14px;padding:0;max-width:420px;width:calc(100% - 32px);box-shadow:0 20px 60px rgba(0,0,0,.4);font-family:Montserrat,system-ui,sans-serif}' +
    '#ghOpenDlg::backdrop{background:rgba(0,0,0,.55)}#ghOpenDlg .hd{background:#000;color:#fff;padding:18px 20px;border-top:4px solid #29a9b2}#ghOpenDlg .hd b{display:block;font-size:17px}#ghOpenDlg .hd span{font-size:12.5px;color:#a3abad}' +
    '#ghOpenDlg .bd{padding:18px 20px;display:grid;gap:10px}#ghOpenDlg input{font:inherit;font-size:16px;padding:10px 12px;border:1px solid #ccd;border-radius:8px;width:100%;box-sizing:border-box}' +
    '#ghOpenDlg .row{display:flex;gap:8px;justify-content:flex-end}#ghOpenDlg button{font:inherit;font-weight:600;border-radius:8px;padding:9px 16px;border:1px solid #ccd;background:#fff;cursor:pointer}#ghOpenDlg button.pri{background:#17808a;color:#fff;border-color:#17808a}' +
    '#ghOpenDlg .msg{font-size:13px;min-height:18px}#ghOpenDlg .msg.err{color:#b3261e}#ghOpenDlg small{color:#5b6366;font-size:12px;line-height:1.45}' +
    '#ghOpenHint{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:50;background:#000;color:#fff;border:1px solid #29a9b2;border-radius:12px;padding:12px 14px;display:flex;gap:12px;align-items:center;max-width:calc(100% - 32px);box-shadow:0 10px 30px rgba(0,0,0,.35);font:13px Montserrat,system-ui,sans-serif}' +
    '#ghOpenHint button{font:inherit;font-weight:700;border:0;border-radius:8px;padding:8px 12px;background:#29a9b2;color:#fff;cursor:pointer;white-space:nowrap}#ghOpenHint .x{background:transparent;color:#a3abad;padding:4px 6px}' });
  document.head.appendChild(css);
  var dlg = null;
  function open() {
    if (!dlg) {
      var inp = el('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Company password', 'aria-label': 'Company password' });
      var msg = el('div', { class: 'msg', role: 'status' });
      var go = function () {
        if (!inp.value) { msg.className = 'msg err'; msg.textContent = 'Type the company password.'; return; }
        msg.className = 'msg'; msg.textContent = 'Opening… this takes a few seconds.';
        unlock(inp.value).then(function (r) { msg.textContent = 'Loaded ' + r.n + ' records. Opening the Tracker…'; setTimeout(function () { location.reload(); }, 700); })
          .catch(function (e) { msg.className = 'msg err'; msg.textContent = e.message || 'Could not open the data.'; });
      };
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
      dlg = el('dialog', { id: 'ghOpenDlg', 'aria-label': 'Open company data' }, [
        el('div', { class: 'hd' }, [el('b', { text: 'Open company data' }), el('span', { text: 'Load the company figures into this browser.' })]),
        el('div', { class: 'bd' }, [inp, msg,
          el('small', { text: 'The data is locked with the company password. Ask your administrator for it. Once opened, the data is kept in this browser so it also works offline.' }),
          el('div', { class: 'row' }, [el('button', { type: 'button', text: 'Cancel', onclick: function () { dlg.close(); } }), el('button', { type: 'button', class: 'pri', text: 'Open', onclick: go })])])]);
      document.body.appendChild(dlg);
    }
    dlg.showModal(); setTimeout(function () { var i = dlg.querySelector('input'); if (i) i.focus(); }, 30);
  }
  function mount() {
    var have = !!ls(FLAG);
    var btn = el('button', { id: 'ghOpenBtn', type: 'button', class: have ? 'done' : '', title: have ? 'Load the latest company data again' : 'Load the company data with the company password', onclick: open }, [el('span', { text: have ? '↻ Refresh company data' : '🔒 Open company data' })]);
    (document.querySelector('.bar > .wrap') || document.body).appendChild(btn);
    if (!have) {
      var hint = el('div', { id: 'ghOpenHint', role: 'region', 'aria-label': 'Company data' }, [
        el('span', { text: 'Greyhill staff: open the company data with the company password.' }),
        el('button', { type: 'button', text: 'Open company data', onclick: open }),
        el('button', { type: 'button', class: 'x', 'aria-label': 'Hide', text: '✕', onclick: function () { hint.remove(); } })]);
      document.body.appendChild(hint);
    }
  }
  /* Only offer the button when a locked data file is published. */
  function start() { fetch('company-data.enc', { method: 'HEAD', cache: 'no-store' }).then(function (r) { if (r.ok) mount(); }).catch(function () {}); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.GHUnlock = { open: open };
})();
