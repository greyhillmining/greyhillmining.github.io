/* Greyhill Tracker desktop: local database (IndexedDB).
 *
 * The Tracker code asks for its services with claude.use('db' | 'user' | 'downloads' | ...).
 * Outside claude.ai there is no such runtime, so this file provides the same calls,
 * backed by IndexedDB in the browser. The rest of the Tracker runs unchanged.
 *
 * Data model: one IndexedDB store "docs", one record per document:
 *   { path: "sales/abc123", coll: "sales", id: "abc123", data: {...},
 *     updatedAt: "2026-12-03T10:00:00.000Z", deleted: false, dirty: true }
 * dirty = changed on this computer and not yet backed up (sync.js clears it).
 * Deleted documents are kept as tombstones (deleted: true) so a delete also syncs.
 */
(function () {
  'use strict';
  var DB_NAME = 'greyhill-tracker', DB_VER = 1;
  var mem = new Map();          // path -> record (whole database held in memory for speed)
  var listeners = [];           // { kind: 'coll'|'doc', path, fn, q }
  var idb = null, ready;

  function openIdb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains('docs')) {
          var s = d.createObjectStore('docs', { keyPath: 'path' });
          s.createIndex('coll', 'coll'); s.createIndex('dirty', 'dirtyKey');
        }
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function tx(store, mode, fn) {
    return new Promise(function (res, rej) {
      var t = idb.transaction(store, mode), out;
      t.oncomplete = function () { res(out); };
      t.onerror = t.onabort = function () { rej(t.error); };
      out = fn(t.objectStore(store));
    });
  }
  ready = openIdb().then(function (d) {
    idb = d;
    return tx('docs', 'readonly', function (s) {
      var rq = s.getAll(); rq.onsuccess = function () { rq.result.forEach(function (r) { mem.set(r.path, r); }); };
    });
  });

  /* ---------- helpers ---------- */
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function split(path) {
    var s = String(path).replace(/^\/+|\/+$/g, '').split('/');
    return { coll: s.slice(0, -1).join('/'), id: s[s.length - 1] };
  }
  function newId() {
    var a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', o = '';
    var b = crypto.getRandomValues(new Uint8Array(20));
    for (var i = 0; i < 20; i++) o += a[b[i] % 62];
    return o;
  }
  function err(code, message) { var e = new Error(message); e.code = code; return e; }
  function live(path) { var r = mem.get(path); return r && !r.deleted ? r : null; }

  function docSnap(path) {
    var r = live(path), p = split(path);
    return { id: p.id, ref: { id: p.id, path: path }, exists: !!r, data: function () { return r ? clone(r.data) : undefined; },
             metadata: { fromCache: false, hasPendingWrites: !!(r && r.dirty) } };
  }
  function getField(o, f) { return String(f).split('.').reduce(function (a, k) { return a == null ? undefined : a[k]; }, o); }
  function cmp(a, b) { if (a === b) return 0; if (a === undefined || a === null) return -1; if (b === undefined || b === null) return 1; return a < b ? -1 : 1; }
  var OPS = {
    '==': function (a, b) { return a === b; }, '!=': function (a, b) { return a !== b; },
    '<': function (a, b) { return a < b; }, '<=': function (a, b) { return a <= b; },
    '>': function (a, b) { return a > b; }, '>=': function (a, b) { return a >= b; },
    'in': function (a, b) { return (b || []).indexOf(a) >= 0; },
    'array-contains': function (a, b) { return Array.isArray(a) && a.indexOf(b) >= 0; }
  };
  function runQuery(coll, q) {
    var rows = [];
    mem.forEach(function (r) { if (r.coll === coll && !r.deleted) rows.push(r); });
    (q.where || []).forEach(function (w) { var f = OPS[w[1]] || OPS['==']; rows = rows.filter(function (r) { return f(getField(r.data, w[0]), w[2]); }); });
    if (q.order && q.order.length) rows.sort(function (x, y) {
      for (var i = 0; i < q.order.length; i++) { var o = q.order[i], c = cmp(getField(x.data, o[0]), getField(y.data, o[0])); if (c) return o[1] === 'desc' ? -c : c; }
      return 0;
    });
    if (q.limit != null) rows = rows.slice(0, q.limit);
    var docs = rows.map(function (r) { return docSnap(r.path); });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false },
             forEach: function (fn) { docs.forEach(fn); } };
  }

  /* Change notification, batched per tick so a 500-row upload fires once. */
  var pending = new Set(), scheduled = false;
  function changed(path) {
    pending.add(path);
    if (scheduled) return; scheduled = true;
    setTimeout(function () {
      scheduled = false; var paths = Array.from(pending); pending.clear();
      var colls = new Set(paths.map(function (p) { return split(p).coll; }));
      listeners.slice().forEach(function (l) {
        try {
          if (l.kind === 'coll' && colls.has(l.path)) l.fn(runQuery(l.path, l.q));
          if (l.kind === 'doc' && paths.indexOf(l.path) >= 0) l.fn(docSnap(l.path));
        } catch (e) { console.error(e); }
      });
      window.dispatchEvent(new CustomEvent('ghdb:change', { detail: { paths: paths } }));
    }, 0);
  }

  /* All local writes go through here. remote=true when sync.js applies a backup row. */
  function put(path, data, opt) {
    opt = opt || {};
    var p = split(path);
    var rec = { path: path, coll: p.coll, id: p.id, data: data == null ? null : clone(data),
                deleted: !!opt.deleted, updatedAt: opt.updatedAt || new Date().toISOString(), dirty: !opt.remote };
    rec.dirtyKey = rec.dirty ? 1 : 0;
    mem.set(path, rec);
    changed(path);
    return ready.then(function () { return tx('docs', 'readwrite', function (s) { s.put(rec); }); });
  }

  /* ---------- Firestore-style API the Tracker already uses ---------- */
  function docRef(path) {
    path = String(path).replace(/^\/+|\/+$/g, '');
    if (path.split('/').length % 2) throw err('invalid_path', 'A document path needs an even number of parts: ' + path);
    var p = split(path);
    return {
      id: p.id, path: path,
      get: function () { return ready.then(function () { return docSnap(path); }); },
      set: function (d, o) {
        return ready.then(function () { var cur = live(path); return put(path, o && o.merge && cur ? Object.assign({}, cur.data, d) : d); });
      },
      update: function (d) {
        return ready.then(function () {
          var cur = live(path); if (!cur) throw err('not_found', 'No document at ' + path);
          var next = clone(cur.data);
          Object.keys(d).forEach(function (k) {           // supports "a.b" dotted keys
            var ks = k.split('.'), o = next;
            for (var i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
            o[ks[ks.length - 1]] = d[k];
          });
          return put(path, next);
        });
      },
      delete: function () { return ready.then(function () { if (mem.has(path)) return put(path, null, { deleted: true }); }); },
      onSnapshot: function (fn, onErr) {
        var l = { kind: 'doc', path: path, fn: fn }; listeners.push(l);
        ready.then(function () { if (listeners.indexOf(l) >= 0) fn(docSnap(path)); }, function (e) { onErr && onErr(e); });
        return function () { var i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
      },
      collection: function (c) { return collRef(path + '/' + c); }
    };
  }
  function collRef(path, q) {
    path = String(path).replace(/^\/+|\/+$/g, '');
    q = q || { where: [], order: [], limit: null };
    function withQ(ch) { var n = { where: q.where.slice(), order: q.order.slice(), limit: q.limit }; ch(n); return collRef(path, n); }
    return {
      id: split(path + '/x').coll.split('/').pop(), path: path,
      doc: function (id) { return docRef(path + '/' + (id || newId())); },
      add: function (d) { var id = newId(); return put(path + '/' + id, d).then(function () { return { id: id, path: path + '/' + id }; }); },
      where: function (f, op, v) { return withQ(function (n) { n.where.push([f, op, v]); }); },
      orderBy: function (f, dir) { return withQ(function (n) { n.order.push([f, dir || 'asc']); }); },
      limit: function (n) { return withQ(function (x) { x.limit = n; }); },
      get: function () { return ready.then(function () { return runQuery(path, q); }); },
      onSnapshot: function (fn, onErr) {
        var l = { kind: 'coll', path: path, fn: fn, q: q }; listeners.push(l);
        ready.then(function () { if (listeners.indexOf(l) >= 0) fn(runQuery(path, q)); }, function (e) { onErr && onErr(e); });
        return function () { var i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
      }
    };
  }
  var db = { doc: docRef, collection: collRef };

  /* ---------- Local user (this computer). Admin of its own copy. ---------- */
  /* meta(key) reads a setting, meta(key, value) saves one. */
  function meta(key, val) {
    var writing = arguments.length > 1;
    return ready.then(function () {
      if (writing) return tx('meta', 'readwrite', function (s) { s.put(val, key); });
      return new Promise(function (res) { var t = idb.transaction('meta').objectStore('meta').get(key); t.onsuccess = function () { res(t.result); }; t.onerror = function () { res(undefined); }; });
    });
  }
  var localId = null;
  function myId() {
    if (localId) return Promise.resolve(localId);
    return meta('userId').then(function (id) {
      if (!id) { id = 'local_' + newId(); return meta('userId', id).then(function () { return (localId = id); }); }
      return (localId = id);
    });
  }
  function myRoleLS() { try { return localStorage.getItem('gh.role') || 'admin'; } catch (e) { return 'admin'; } }
  function myName() { try { return localStorage.getItem('gh.userName') || 'This computer'; } catch (e) { return 'This computer'; } }
  var user = {
    id: myId,
    /* Signed in from the website login: the role from the login applies; otherwise this computer's user is the admin. */
    isOwner: function () { return Promise.resolve(myRoleLS() === 'admin'); },
    canEdit: function () { return Promise.resolve(myRoleLS() === 'admin'); },
    can: function () { return Promise.resolve(true); },
    profile: function () { return myId().then(function (id) { return { id: id, name: myName() }; }); },
    profiles: function (ids) {
      return myId().then(function (me) { var o = {}; (ids || []).forEach(function (i) { o[i] = { id: i, name: i === me ? myName() : '' }; }); return o; });
    },
    search: function () { return Promise.resolve([]); }
  };

  /* ---------- Downloads: a normal browser download ---------- */
  var downloads = {
    save: function (o) {
      var blob = o.data instanceof Blob ? o.data : new Blob([o.data]);
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = o.filename || 'download';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      return Promise.resolve();
    }
  };

  /* ---------- What sync.js and the backup buttons use ---------- */
  window.GHLocal = {
    ready: ready,
    db: db,
    meta: meta,
    all: function () { return Array.from(mem.values()); },
    dirty: function () { return Array.from(mem.values()).filter(function (r) { return r.dirty; }); },
    /* Apply a row from the backup. Newer wins; a local unsynced change that is newer is kept. */
    applyRemote: function (row) {
      var cur = mem.get(row.path);
      if (cur && cur.updatedAt >= row.updatedAt) return Promise.resolve(false);
      return put(row.path, row.data, { remote: true, deleted: row.deleted, updatedAt: row.updatedAt }).then(function () { return true; });
    },
    markClean: function (paths, at) {
      var recs = paths.map(function (p) { return mem.get(p); }).filter(function (r) { return r && r.updatedAt <= at; });
      recs.forEach(function (r) { r.dirty = false; r.dirtyKey = 0; });
      return tx('docs', 'readwrite', function (s) { recs.forEach(function (r) { s.put(r); }); });
    },
    /* true when this device holds the document (also when it was deleted here), once local data has loaded */
    has: function (path) { return ready.then(function () { return !!mem.get(path); }); },
    exportJson: function () {
      var out = { app: 'greyhill-tracker', version: 1, exportedAt: new Date().toISOString(), docs: {} };
      mem.forEach(function (r) { if (!r.deleted) out.docs[r.path] = r.data; });
      return out;
    },
    /* Restore a backup file. Accepts this app's export, or { collection: { id: data } } from the online Tracker. */
    importJson: function (obj, opt) {
      var docs = obj && obj.docs ? obj.docs : null, n = 0, jobs = [];
      if (!docs) { docs = {}; Object.keys(obj || {}).forEach(function (c) { var v = obj[c]; if (v && typeof v === 'object') Object.keys(v).forEach(function (id) { docs[c + '/' + id] = v[id]; }); }); }
      Object.keys(docs).forEach(function (p) { if (p.split('/').length % 2 === 0) { jobs.push(put(p, docs[p], opt)); n++; } });
      return Promise.all(jobs).then(function () { return n; });
    }
  };

  /* ---------- The same entry point the Tracker calls on claude.ai ---------- */
  if (!window.claude) {
    window.claude = {
      use: function (name) {
        var map = { db: db, user: user, downloads: downloads };
        return ready.then(function () { return map[name] || null; }, function (e) { console.error('Local database failed to open', e); return name === 'db' ? null : (map[name] || null); });
      }
    };
  }
})();
