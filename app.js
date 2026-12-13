"use strict";

/* ============ helpers ============ */
const $ = (s) => document.querySelector(s);
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const today = () => new Date().toISOString().slice(0, 10);
let toastT;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2600);
}

/* ============ storage: everything stays on this device (IndexedDB) ============ */
const LSK = "roundTable.lastBackup";
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

const store = {
  db: null, mem: { pubs: new Map(), photos: new Map() }, urls: new Map(), persistent: true,
  async init() {
    try {
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open("roundTable", 1);
        r.onupgradeneeded = () => { r.result.createObjectStore("pubs", { keyPath: "id" }); r.result.createObjectStore("photos", { keyPath: "id" }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      navigator.storage?.persist?.().catch(() => {});
    } catch { this.db = null; this.persistent = false; toast("Storage is unavailable here, so changes won't be kept"); }
  },
  run(name, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(name, mode); const out = fn(t.objectStore(name));
      t.oncomplete = () => res(out && "result" in out ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  async list() {
    const all = this.db ? await this.run("pubs", "readonly", (s) => s.getAll()) : [...this.mem.pubs.values()];
    return all.sort((a, b) => (a.created_at || "").localeCompare(b.created_at || ""));
  },
  async save(p) {
    p.updated_at = new Date().toISOString(); p.created_at ||= p.updated_at;
    if (this.db) await this.run("pubs", "readwrite", (s) => s.put(p)); else this.mem.pubs.set(p.id, structuredClone(p));
  },
  async remove(p) {
    for (const id of p.photos || []) await this.removePhoto(id);
    if (this.db) await this.run("pubs", "readwrite", (s) => s.delete(p.id)); else this.mem.pubs.delete(p.id);
  },
  async addPhoto(file) {
    const blob = await shrink(file, 1600, 0.82), id = crypto.randomUUID();
    if (this.db) await this.run("photos", "readwrite", (s) => s.put({ id, blob })); else this.mem.photos.set(id, blob);
    return id;
  },
  async getBlob(id) { return this.db ? (await this.run("photos", "readonly", (s) => s.get(id)))?.blob : this.mem.photos.get(id); },
  async photoURL(id) {
    if (this.urls.has(id)) return this.urls.get(id);
    const b = await this.getBlob(id); if (!b) return null;
    const u = URL.createObjectURL(b); this.urls.set(id, u); return u;
  },
  async removePhoto(id) {
    const u = this.urls.get(id); if (u) { URL.revokeObjectURL(u); this.urls.delete(id); }
    if (this.db) await this.run("photos", "readwrite", (s) => s.delete(id)); else this.mem.photos.delete(id);
  },
};
async function shrink(file, max, q) {
  const bmp = await createImageBitmap(file);
  const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, "image/jpeg", q));
}

/* ---- backup / restore ---- */
const blobToDataURL = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
async function backUp() {
  if (!pubs.length) return toast("Nothing to save yet");
  const out = [];
  for (const p of pubs) {
    const photos = [];
    for (const id of p.photos || []) { const b = await store.getBlob(id); if (b) photos.push(await blobToDataURL(b)); }
    out.push({ ...p, photos });
  }
  const blob = new Blob([JSON.stringify({ app: "round-table", version: 1, exported: new Date().toISOString(), pubs: out })], { type: "application/json" });
  const file = new File([blob], `round-table-backup-${today()}.json`, { type: "application/json" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: "Round Table copy" }); lsSet(LSK, today()); return toast("Copy saved"); }
  } catch (e) { if (e && e.name === "AbortError") return; }
  const a = h("a", { href: URL.createObjectURL(blob), download: file.name }); document.body.append(a); a.click(); a.remove();
  lsSet(LSK, today()); toast("Copy downloaded");
}
async function restore(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "round-table" || !Array.isArray(data.pubs)) throw new Error("not a backup");
    if (!confirm(`Restore ${data.pubs.length} pub${data.pubs.length === 1 ? "" : "s"} from this copy? Pubs already in your log are replaced by the copy's version; nothing else is deleted.`)) return;
    for (const p of data.pubs) {
      const ids = [];
      for (const d of p.photos || []) { if (typeof d !== "string" || !d.startsWith("data:image/")) continue; ids.push(await store.addPhoto(await (await fetch(d)).blob())); }
      const old = pubs.find((x) => x.id === p.id); if (old) for (const id of old.photos || []) await store.removePhoto(id);
      await store.save({ ...p, photos: ids });
    }
    await refresh(); fitAll(); toast("Restored");
  } catch { toast("That doesn't look like a Round Table copy"); }
}

/* ============ state ============ */
let pubs = [];
let view = "list";        // list | results | nearby | detail
let prevView = "list";    // where "back" goes from a pub
let userPos = null;       // {lat,lng,acc}
let nearbyR = 1500;       // metres
let youLayer = null;
let tab = "all";          // all | done | todo
let selectedId = null;
let draft = null;         // a search result not yet saved
let results = [];
let candidates = [];      // unlogged pubs known to the map (grows as you explore)
const candMap = new Map(); // ref -> pub, so panning accumulates rather than replaces
const markers = new Map();
const candLayer = L.layerGroup();
const dirty = new Set();

/* ============ map ============ */
const map = L.map("map", { zoomControl: true, preferCanvas: true }).setView([51.51, -0.12], 11);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
candLayer.addTo(map);

/* On phones the map stays tucked away until you ask for it */
function showMap() { if (document.body.classList.contains("map-hidden")) { document.body.classList.remove("map-hidden"); setTimeout(() => { map.invalidateSize(); autoLoadSoon(); }, 60); } }
function hideMap() { document.body.classList.add("map-hidden"); }
const hideCtl = L.control({ position: "topright" });
hideCtl.onAdd = () => { const b = h("button", { class: "maptoggle", type: "button", text: "Hide map ✕", onclick: hideMap }); L.DomEvent.disableClickPropagation(b); return b; };
hideCtl.addTo(map);
const loadCtl = L.control({ position: "bottomleft" });
loadCtl.onAdd = () => h("div", { class: "loadnote", text: "Finding pubs…" });
loadCtl.addTo(map);
map.on("click", () => { if (view === "detail" && !dirty.size) go(prevView); });

/* Visited: red with a gold ring. Everything else: plain gold. */
const GOLD = "#d4ab45", RING = "#d9a92c", RED = "#8e1b24", EDGE = "#2b1a10";
const dotStyle = (p, sel) => p && p.visited
  ? { radius: sel ? 13 : 10, color: RING, weight: sel ? 5.5 : 4.5, fillColor: RED, fillOpacity: 1, opacity: 1 }
  : { radius: sel ? 11 : 8, color: sel ? "#fff3c4" : EDGE, weight: sel ? 3 : 2, fillColor: GOLD, fillOpacity: 0.95, opacity: 1 };
function renderMarkers() {
  const ids = new Set(pubs.map((p) => p.id));
  for (const [id, m] of markers) if (!ids.has(id)) { m.remove(); markers.delete(id); }
  for (const p of pubs) {
    const sel = p.id === selectedId && !draft;
    let m = markers.get(p.id);
    if (!m) {
      m = L.circleMarker([p.lat, p.lng], dotStyle(p, sel)).addTo(map);
      m.on("click", (e) => { L.DomEvent.stopPropagation(e); open(p.id); });
      markers.set(p.id, m);
    }
    m.setRadius(dotStyle(p, sel).radius); m.setStyle(dotStyle(p, sel));
    m.unbindTooltip(); m.bindTooltip(h("span", { text: p.name }), { direction: "top", offset: [0, -6] });
    m.bringToFront();
  }
}

function renderCandidates() {
  candLayer.clearLayers(); candidates = [...candMap.values()];
  for (const c of candidates) {
    if (pubs.some((p) => p.osm_ref === c.ref)) continue;
    L.circleMarker([c.lat, c.lng], dotStyle(null, false))
      .bindTooltip(h("span", { text: c.name }))
      .on("click", (e) => { L.DomEvent.stopPropagation(e); startDraft(c); })
      .addTo(candLayer);
  }
}

/* ============ search (OpenStreetMap: Nominatim + Overpass) ============ */
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ovStr = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
// "The Rose & Crown" and "Rose and Crown" should find each other: drop a leading "the", and let "&" and "and" match either.
const dropThe = (q) => { const t = q.trim().replace(/^the\s+/i, ""); return t || q.trim(); };
// Letters may be followed by an optional apostrophe, hyphen or dot, so "kings head" finds "King's Head".
const looseWord = (w) => [...w.replace(/['’‘]/g, "")].map(reEsc).join("['’.-]?");
const ovQ = (q) => ovStr(dropThe(q).split(/\s+/).map((w) => (/^(and|&)$/i.test(w) ? "(and|&)" : looseWord(w))).join("[\\s.-]+"));
function shortAddr(a = {}) {
  const street = [a.house_number, a.road].filter(Boolean).join(" ");
  const town = a.village || a.suburb || a.town || a.city || a.hamlet;
  return [street, town, a.postcode].filter(Boolean).join(", ");
}
const tagAddr = (t = {}) => [[t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" "), t["addr:city"] || t["addr:suburb"], t["addr:postcode"]].filter(Boolean).join(", ");
const fromOverpass = (el) => ({
  ref: `${el.type}/${el.id}`, name: el.tags?.name || "Unnamed pub", address: tagAddr(el.tags),
  lat: el.lat ?? el.center?.lat, lng: el.lon ?? el.center?.lon, isPub: true,
});

const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://lz4.overpass-api.de/api/interpreter", "https://z.overpass-api.de/api/interpreter"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// One attempt: try the first server; if it fails or is slow (2.5 s), start the next, and so on. First good answer wins.
function overpassOnce(query) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 25000);
  const body = "data=" + encodeURIComponent(query);
  const ask = (url) => fetch(url, { method: "POST", body, signal: ctl.signal })
    .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.text(); })
    .then((t) => { let j; try { j = JSON.parse(t); } catch { throw new Error("server error"); } if (!j.elements) throw new Error("server error"); return j.elements; });
  return new Promise((resolve, reject) => {
    const started = new Set(), fails = [];
    const start = (i) => {
      if (i >= OVERPASS.length || started.has(i) || ctl.signal.aborted) return;
      started.add(i);
      ask(OVERPASS[i]).then(resolve, (e) => {
        fails.push(e.name === "AbortError" ? "timed out" : e.message || "no reply");
        start(i + 1);
        if (fails.length >= OVERPASS.length || ctl.signal.aborted) reject(new Error([...new Set(fails)].join(", ")));
      });
      setTimeout(() => start(i + 1), 2500);
    };
    start(0);
  }).then((els) => els.map(fromOverpass).filter((c) => c.lat != null)).finally(() => { clearTimeout(timer); ctl.abort(); });
}
// Retries once after a short pause if every server failed.
async function overpass(query, retry = true) {
  try { return await overpassOnce(query); }
  catch (e) { if (!retry) throw e; await sleep(1500); return overpassOnce(query); }
}

// Nominatim answers pub-in-a-box questions in well under a second. A full page of 40 is split into quarters.
const MAX_SPLIT = 2; // a full page of 40 is split into quarters, up to two levels deep
async function nominatimPubs(b, depth = 0, opts = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
  let arr;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=40&addressdetails=1&q=%5Bpub%5D&bounded=1&viewbox=${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`, { signal: ctl.signal, referrerPolicy: "origin" });
    if (!r.ok) throw new Error("search " + r.status);
    arr = await r.json();
  } catch (e) { throw new Error(e.name === "AbortError" ? "search timed out" : "search: " + (e.message || "failed")); }
  finally { clearTimeout(timer); }
  const out = arr.filter((i) => i.category === "amenity" && i.type === "pub").map((i) => ({
    ref: `${i.osm_type}/${i.osm_id}`, name: i.name || i.display_name.split(",")[0], address: shortAddr(i.address) || "",
    lat: +i.lat, lng: +i.lon, isPub: true,
  }));
  if (opts.onBatch) opts.onBatch(out); // dots appear as each chunk arrives
  if (arr.length >= 40) {
    if (depth >= MAX_SPLIT) { opts.stats && (opts.stats.truncated = true); return out; }
    const c = b.getCenter(), S = b.getSouth(), N = b.getNorth(), W = b.getWest(), E = b.getEast();
    const quarters = [[S, W, c.lat, c.lng], [S, c.lng, c.lat, E], [c.lat, W, N, c.lng], [c.lat, c.lng, N, E]].map((q) => L.latLngBounds([q[0], q[1]], [q[2], q[3]]));
    const mid = opts.focus || b.getCenter(); // nearest the middle of the screen first
    quarters.sort((x, y) => x.getCenter().distanceTo(mid) - y.getCenter().distanceTo(mid));
    for (const q of quarters) {
      if (opts.stop && opts.stop(q)) { opts.stats && (opts.stats.stopped = true); break; } // the map has moved on
      await sleep(1100); // Nominatim asks for at most one request a second
      try { out.push(...await nominatimPubs(q, depth + 1, opts)); } catch {}
    }
  }
  return out;
}
// Nominatim first (fast); Overpass only if that fails.
async function fetchPubs(b, opts = {}) {
  let nomErr;
  try { return await nominatimPubs(b, 0, opts); } catch (e) { nomErr = e; }
  try { return await overpass(`[out:json][timeout:20];nwr["amenity"="pub"]["name"](${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()});out center 400;`); }
  catch (e) { throw new Error([nomErr.message, e.message].join("; ")); }
}

const normQ = (q) => dropThe(q).replace(/[’‘]/g, "'").replace(/\s*&\s*/g, " and ").replace(/\s+/g, " ").trim();
const isPubType = (i) => i.category === "amenity" && ["pub", "bar", "biergarten"].includes(i.type);
// Free-text Nominatim search, biased (not restricted) towards what the map is showing.
async function nominatimSearch(text, b) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=20&addressdetails=1&q=${encodeURIComponent(text)}&viewbox=${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`, { signal: ctl.signal, referrerPolicy: "origin" });
    if (!r.ok) throw new Error(String(r.status));
    return (await r.json()).map((i) => ({
      ref: `${i.osm_type}/${i.osm_id}`, name: i.name || i.display_name.split(",")[0], address: shortAddr(i.address) || i.display_name,
      lat: +i.lat, lng: +i.lon, isPub: isPubType(i),
    }));
  } catch (e) { throw new Error(e.name === "AbortError" ? "timed out" : e.message || "failed"); }
  finally { clearTimeout(timer); }
}

// onMore(list) is called again if the slower source adds anything.
async function searchPubs(q, onMore) {
  const view = map.getBounds(), b = view.pad(0.6);
  const bbox = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
  const text = normQ(q);
  let nomErr = null;
  const nom = (async () => {
    let a = await nominatimSearch(text, view);
    if (!a.some((x) => x.isPub)) { // nothing pub-like: nudge the search towards pubs
      await sleep(1100);
      try { a = a.concat(await nominatimSearch(text + " pub", view)); } catch {}
    }
    return a;
  })().catch((e) => { nomErr = e; return []; });
  // The in-view name search is only worthwhile (and quick) when the map is zoomed in to a town.
  const ov = map.getZoom() >= 11
    ? overpass(`[out:json][timeout:10];nwr["amenity"="pub"]["name"~"${ovQ(q)}",i](${bbox});out center 15;`, false).catch(() => [])
    : Promise.resolve([]);
  const merge = (c, a) => {
    const seen = new Set(), out = [];
    for (const x of [...c, ...a]) { if (!seen.has(x.ref)) { seen.add(x.ref); out.push(x); } }
    return out.filter((x) => x.isPub).concat(out.filter((x) => !x.isPub)).slice(0, 10);
  };
  const a = await nom;
  if (a.length && onMore) { ov.then((c) => { if (c.length) onMore(merge(c, a)); }); return merge([], a); }
  const c = await ov;
  if (!a.length && !c.length && nomErr) throw new Error(nomErr.message);
  return merge(c, a);
}

function addCandidates(list) { for (const c of list) candMap.set(c.ref, c); if (candMap.size > 3000) for (const k of [...candMap.keys()].slice(0, candMap.size - 3000)) candMap.delete(k); renderCandidates(); }

/* Pubs load by themselves as you look around (zoomed in to a town, map showing). */
const loadedAreas = [];
// An area counts as loaded unless it was too crowded to load fully and the view has since zoomed well in.
const covered = (b) => loadedAreas.some((l) => l.contains(b) && !(l.trunc && b.getNorth() - b.getSouth() < 0.6 * (l.getNorth() - l.getSouth())));
let loadingView = false, autoFailedAt = 0;
const mapVisible = () => getComputedStyle($("#map")).visibility !== "hidden";
async function loadView(manual) {
  if (loadingView) return;
  if (map.getZoom() < 11) { if (manual) toast("Zoom in a little further first"); return; }
  const b = map.getBounds();
  if (!manual && (!mapVisible() || covered(b) || Date.now() - autoFailedAt < 20000)) return;
  const q = b.pad(0.15);
  loadingView = true; document.body.classList.add("loading-pubs");
  try {
    const stats = { truncated: false };
    const got = await fetchPubs(q, {
      stats, focus: b.getCenter(), stop: (part) => !part.intersects(map.getBounds()),
      onBatch: (batch) => { addCandidates(batch); if (view === "nearby") render(); },
    });
    addCandidates(got); if (!stats.stopped) loadedAreas.push(Object.assign(q, { trunc: stats.truncated })); nearbyErr = null; autoFailedAt = 0;
    if (stats.truncated && !manual) toast("Lots of pubs here – zoom in to see them all");
    if (view === "nearby") render();
    if (manual) toast(got.length ? `${got.length} pubs found – tap a dot` : "No pubs found here");
  } catch (e) { autoFailedAt = Date.now(); if (manual) toast(`Couldn't reach the map data just now (${e.message})`); }
  loadingView = false; document.body.classList.remove("loading-pubs");
  if (!manual) autoLoadSoon(); // the map may have moved while we were waiting
}
const autoLoadSoon = debounce(() => loadView(false), 900);
map.on("moveend", autoLoadSoon);
/* ============ navigation ============ */
function go(v) { view = v; if (v !== "detail") { selectedId = null; draft = null; } render(); }
function open(id) { if (view !== "detail") prevView = view; selectedId = id; draft = null; view = "detail"; const p = pubs.find((x) => x.id === id); if (p) map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 15), { duration: 0.6 }); render(); }
function startDraft(c) {
  const existing = pubs.find((p) => p.osm_ref === c.ref);
  if (existing) return open(existing.id);
  if (view !== "detail") prevView = view;
  draft = c; selectedId = null; view = "detail";
  map.flyTo([c.lat, c.lng], Math.max(map.getZoom(), 16), { duration: 0.6 });
  render();
}

async function addDraft(visited) {
  const c = draft; if (!c) return;
  const p = {
    id: crypto.randomUUID(), osm_ref: c.ref, name: c.name, address: c.address || "", lat: c.lat, lng: c.lng,
    visited, visited_on: visited ? today() : null, rating: 0, comments: "", photos: [],
  };
  try { await store.save(p); } catch (e) { return toast("Couldn't save: " + (e.message || e)); }
  pubs.push(p); renderCandidates();
  draft = null; selectedId = p.id; renderMarkers(); render();
  toast(visited ? "Ticked off – cheers!" : "Added to the wish list");
}

/* ============ saving edits ============ */
let saveState = "";
async function persist(p) {
  setSaved("Saving…");
  try { await store.save(p); dirty.delete(p.id); setSaved("Saved"); }
  catch (e) { setSaved("Not saved!"); toast("Couldn't save: " + (e.message || e)); }
}
const persistSoon = debounce((p) => persist(p), 700);
function setSaved(t) { saveState = t; const el = $("#saved"); if (el) el.textContent = t; }
function change(p, patch, soon = false) {
  Object.assign(p, patch); dirty.add(p.id); setSaved("…");
  renderMarkers();
  soon ? persistSoon(p) : persist(p);
}

/* ============ rendering ============ */
const clips = (n) => h("span", { class: "clips", "aria-label": `${n} out of 5` }, ...Array.from({ length: n }, () => h("i", { class: "clip" })));

function render() {
  const c = $("#content");
  c.replaceChildren(view === "detail" ? renderDetail() : view === "results" ? renderResults() : view === "nearby" ? renderNearby() : renderList());
  renderMarkers();
}

function renderList() {
  const done = pubs.filter((p) => p.visited), todo = pubs.length - done.length;
  const shown = pubs.filter((p) => tab === "all" || (tab === "done" ? p.visited : !p.visited))
    .sort((a, b) => (b.visited_on || "").localeCompare(a.visited_on || "") || a.name.localeCompare(b.name));
  const wrap = h("div");
  const lb = lsGet(LSK), stale = !lb || (Date.now() - new Date(lb).getTime()) > 30 * 864e5;
  if (pubs.length >= 3 && stale) wrap.append(h("p", { class: "hint nudge" }, "Your log only lives on this phone. ", h("button", { class: "link", type: "button", text: "Save a copy", onclick: backUp }), "."));
  wrap.append(
    h("div", { class: "chalk stats" },
      h("div", {}, h("b", { text: done.length }), h("span", { text: "visited" })),
      h("div", {}, h("b", { text: todo }), h("span", { text: "to visit" }))),
    h("div", { class: "tabs", role: "group", "aria-label": "Filter" },
      ...[["all", "All"], ["done", "Visited"], ["todo", "To visit"]].map(([k, l]) =>
        h("button", { type: "button", "aria-pressed": String(tab === k), text: l, onclick: () => { tab = k; render(); } }))),
  );
  if (!shown.length) {
    wrap.append(h("p", { class: "empty", text: pubs.length ? "Nothing under this heading yet." : "The slate's empty. Search for a pub above to chalk up the first one." }));
  } else {
    wrap.append(h("ul", { class: "list" }, ...shown.map((p) => h("li", {},
      h("button", { class: "row", type: "button", onclick: () => open(p.id) },
        h("span", { class: p.visited ? "dot done" : "dot", text: p.visited ? "✓" : "" }),
        h("span", {}, h("span", { class: "nm", text: p.name }), h("span", { class: "ad", text: p.address || "" })),
        p.rating ? h("span", { class: "pints" }, clips(p.rating)) : null)))));
  }
  return wrap;
}

function renderResults() {
  const wrap = h("div", {}, h("button", { class: "link back", type: "button", text: "← Back to the bar", onclick: () => go("list") }));
  if (!results.length) { wrap.append(h("p", { class: "empty", text: "No luck. Check the spelling, or try the pub's name and a town, e.g. “Red Lion Chorleywood”. Zooming the map in to the area helps too." })); return wrap; }
  wrap.append(h("p", { class: "hint", text: "Pick the right one:" }),
    h("ul", { class: "list" }, ...results.map((r) => h("li", {},
      h("button", { class: "row", type: "button", onclick: () => startDraft(r) },
        h("span", { class: "dot", text: r.isPub ? "★" : "·" }),
        h("span", {}, h("span", { class: "nm", text: r.name }), h("span", { class: "ad", text: r.address || "" })))))));
  return wrap;
}

function renderDetail() {
  const back = h("button", { class: "link back", type: "button", text: prevView === "nearby" ? "← Back to nearby" : prevView === "results" ? "← Back to results" : "← Back to the bar", onclick: () => go(prevView) });
  if (draft) {
    return h("div", {}, back, h("div", { class: "card" },
      h("h2", { text: draft.name }), h("p", { class: "addr", text: draft.address || "" }),
      h("p", { text: "Add this one to your log?" }),
      h("div", { class: "actions" },
        h("button", { class: "brass", type: "button", text: "We've been here ✓", onclick: () => addDraft(true) }),
        h("button", { class: "ghost", type: "button", text: "Add to wish list", onclick: () => addDraft(false) }))));
  }
  const p = pubs.find((x) => x.id === selectedId);
  if (!p) { view = "list"; return renderList(); }

  const date = h("input", { type: "date", value: p.visited_on || today(), "aria-label": "Date visited", onchange: (e) => change(p, { visited_on: e.target.value || null }) });
  const tickBox = h("input", { type: "checkbox", checked: p.visited ? true : null, onchange: (e) => { change(p, { visited: e.target.checked, visited_on: e.target.checked ? (p.visited_on || today()) : null }); render(); } });
  tickBox.checked = !!p.visited;

  const pints = h("div", { class: "pintbtns", role: "group", "aria-label": "Rating out of five pump clips" },
    ...[1, 2, 3, 4, 5].map((n) => h("button", {
      type: "button", class: n <= p.rating ? "on" : "", "aria-label": `${n} out of 5`,
      onclick: () => { change(p, { rating: p.rating === n ? 0 : n }); render(); },
    }, h("i", { class: "clip big" }))));

  const notes = h("textarea", { class: "slate", placeholder: "Chalk up your thoughts… the beer, the atmosphere, the dog behind the bar…", "aria-label": "Comments", oninput: (e) => change(p, { comments: e.target.value }, true) });
  notes.value = p.comments || "";

  const fileIn = h("input", { type: "file", accept: "image/*", multiple: true, onchange: async (e) => {
    const files = [...e.target.files]; e.target.value = ""; if (!files.length) return;
    toast("Adding photos…");
    try { const ids = []; for (const f of files) ids.push(await store.addPhoto(f)); change(p, { photos: [...(p.photos || []), ...ids] }); render(); }
    catch (err) { toast("Photo failed: " + (err.message || err)); }
  } });
  const tile = (id, i) => {
    const img = h("img", { alt: `Photo ${i + 1} at ${p.name}`, onclick: () => img.src && lightbox(img.src) });
    store.photoURL(id).then((u) => { if (u) img.src = u; });
    return h("div", { class: "ph" }, img, h("button", { class: "x", type: "button", "aria-label": "Remove photo", text: "×", onclick: async () => {
      if (!confirm("Remove this photo?")) return;
      await store.removePhoto(id); change(p, { photos: p.photos.filter((x) => x !== id) }); render();
    } }));
  };

  return h("div", {}, back, h("article", { class: "card" },
    h("h2", { text: p.name }), h("p", { class: "addr", text: p.address || "" }),
    h("div", { class: "field" }, h("span", { class: "lab", text: "HAVE WE BEEN?" }),
      h("div", { class: "tick" }, h("label", { class: "big" }, tickBox, "We've visited"), p.visited ? date : null)),
    h("div", { class: "field" }, h("span", { class: "lab", text: "OUR VERDICT" }), pints),
    h("div", { class: "field" }, h("label", { for: "notes", class: "lab", text: "THE SLATE" }), notes),
    h("div", { class: "field" }, h("span", { class: "lab", text: "SNAPS" }),
      h("div", { class: "photos" },
        ...(p.photos || []).map(tile),
        h("label", { class: "addph" }, "＋ Add photos", fileIn))),
    h("div", { class: "actions saverow" }, h("button", { class: "brass", type: "button", text: "Save", onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      await persist(p); btn.disabled = false;
      if (!dirty.has(p.id)) { toast("Saved"); go(prevView); }
    } })),
    h("div", { class: "foot" }, h("span", { id: "saved", class: "saved", text: saveState }),
      h("button", { class: "danger", type: "button", text: "Remove from log", onclick: async () => {
        if (!confirm(`Remove ${p.name} from your log?`)) return;
        try { await store.remove(p); } catch (e) { return toast("Couldn't remove: " + (e.message || e)); }
        pubs = pubs.filter((x) => x.id !== p.id); go(prevView);
      } }))));
}

function lightbox(src) {
  const lb = $("#lightbox"); lb.querySelector("img").src = src; lb.hidden = false;
  lb.querySelector(".close").focus();
}
$("#lightbox").addEventListener("click", (e) => { if (e.target.id === "lightbox" || e.target.classList.contains("close")) $("#lightbox").hidden = true; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#lightbox").hidden = true; });


/* ============ near me ============ */
function distM(a, b) {
  const R = 6371000, r = (d) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

function showYou() {
  if (youLayer) youLayer.remove();
  youLayer = L.layerGroup([
    L.circle([userPos.lat, userPos.lng], { radius: userPos.acc || 30, weight: 1, color: "#1f3a2b", fillColor: "#1f3a2b", fillOpacity: 0.12, interactive: false }),
    L.circleMarker([userPos.lat, userPos.lng], { radius: 7, weight: 3, color: "#f1e4c3", fillColor: "#2a4d3a", fillOpacity: 1 }).bindTooltip("You are here"),
  ]).addTo(map);
}

async function nearMe(radius) {
  showMap();
  if (!("geolocation" in navigator)) return toast("This device can't share its location");
  const btn = $("#nearMe"); btn.disabled = true; btn.textContent = "Finding you…";
  try {
    if (!userPos || !radius) {
      const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }));
      userPos = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy };
    }
    nearbyR = radius || 1500;
    showYou();
    map.flyToBounds(L.latLng(userPos.lat, userPos.lng).toBounds(nearbyR * 2), { duration: 0.7, maxZoom: 17 });
    view = "nearby"; selectedId = null; draft = null;
    $("#content").replaceChildren(h("p", { class: "empty" }, h("span", { class: "spin", text: "🍺" }), " Sniffing out pubs near you…"));
    try {
      addCandidates(await fetchPubs(L.latLng(userPos.lat, userPos.lng).toBounds(nearbyR * 2)));
      nearbyErr = null;
    } catch (e) { nearbyErr = e.message || "no reply"; toast(`Couldn't reach the map data (${nearbyErr})`); }
    renderCandidates(); render();
  } catch (e) {
    toast(e && e.code === 1 ? "Location permission was declined. The map still works – pan around to find pubs." : "Couldn't get your location");
    if (view === "nearby" && !userPos) view = "list";
  }
  btn.disabled = false; btn.textContent = "📍 Pubs near me";
}

let nearbyErr = null;
function renderNearby() {
  const wrap = h("div", {}, h("button", { class: "link back", type: "button", text: "← Back to the bar", onclick: () => go("list") }));
  if (!userPos) { wrap.append(h("p", { class: "empty", text: "Tap “Pubs near me” to find pubs around you." })); return wrap; }
  const here = userPos;
  const items = [
    ...pubs.map((p) => ({ kind: p.visited ? "done" : "todo", name: p.name, address: p.address, rating: p.rating, d: distM(here, p), go: () => open(p.id) })),
    ...candidates.filter((c) => !pubs.some((p) => p.osm_ref === c.ref))
      .map((c) => ({ kind: "new", name: c.name, address: c.address, d: distM(here, c), go: () => startDraft(c) })),
  ].filter((i) => i.d <= nearbyR).sort((a, b) => a.d - b.d);
  const n = (k) => items.filter((i) => i.kind === k).length;
  wrap.append(
    h("div", { class: "chalk stats" },
      h("div", {}, h("b", { text: n("done") }), h("span", { text: "visited" })),
      h("div", {}, h("b", { text: n("todo") }), h("span", { text: "to visit" })),
      h("div", {}, h("b", { text: n("new") }), h("span", { text: "new to us" }))),
    h("p", { class: "hint", text: `Within ${fmtDist(nearbyR)} of you, nearest first.` }));
  if (nearbyErr) wrap.append(h("p", { class: "hint", text: `The map data didn't answer (${nearbyErr}).` }),
    h("button", { class: "link", type: "button", text: "Try again", onclick: () => nearMe(nearbyR) }));
  if (!items.length && !nearbyErr) wrap.append(h("p", { class: "empty", text: "Not a pub in sight. Try searching wider." }));
  else if (!items.length) { /* error shown above */ }
  else wrap.append(h("ul", { class: "list" }, ...items.map((i) => h("li", {},
    h("button", { class: "row", type: "button", onclick: i.go },
      h("span", { class: i.kind === "done" ? "dot done" : "dot", text: i.kind === "done" ? "✓" : i.kind === "new" ? "+" : "" }),
      h("span", {}, h("span", { class: "nm", text: i.name }),
        h("span", { class: "ad", text: (i.kind === "done" ? "Visited here" : i.kind === "todo" ? "On the wish list" : "Not logged yet") + (i.address ? " · " + i.address : "") })),
      h("span", { class: "pints" }, i.rating ? clips(i.rating) : null, i.rating ? " " : null, fmtDist(i.d)))))));
  if (nearbyR < 5000) wrap.append(h("button", { class: "link", type: "button", text: "Search wider (5 km)", onclick: () => nearMe(5000) }));
  return wrap;
}
$("#nearMe").addEventListener("click", () => nearMe());

/* ============ search form ============ */
let searchSeq = 0;
$("#searchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("#q").value.trim(); if (!q) return;
  view = "results"; results = []; selectedId = null; draft = null;
  $("#content").replaceChildren(h("p", { class: "empty" }, h("span", { class: "spin", text: "🍺" }), " Asking around…"));
  const mine = ++searchSeq;
  try { results = await searchPubs(q, (more) => { if (mine === searchSeq && view === "results") { results = more; render(); } }); } catch (e) { toast(`Search failed – check your connection (${e.message})`); }
  if (mine === searchSeq) render();
});

/* ============ start-up, tools ============ */
async function refresh() {
  try { pubs = await store.list(); } catch (e) { toast("Couldn't load: " + (e.message || e)); return; }
  renderCandidates(); renderMarkers(); render();
}
function fitAll() { if (pubs.length) map.fitBounds(L.latLngBounds(pubs.map((p) => [p.lat, p.lng])).pad(0.3), { maxZoom: 14 }); }

{
  const d = new Date(BUILD_DATE + "T12:00:00");
  const verEl = $("#ver"), label = `v${APP_VERSION} · ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
  verEl.textContent = label; verEl.setAttribute("role", "button"); verEl.tabIndex = 0;
  let diag = false;
  const toggle = () => {
    diag = !diag;
    if (!diag) { verEl.textContent = label; return; }
    const p = document.createElement("div");
    p.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom) 0";
    const q = document.createElement("div"); q.style.cssText = "position:fixed;top:0;left:0;width:1px;height:100dvh;visibility:hidden";
    document.body.append(p, q); const cs = getComputedStyle(p), top = cs.paddingTop, bot = cs.paddingBottom, dvh = q.offsetHeight; p.remove(); q.remove();
    const app = matchMedia("(display-mode: standalone)").matches || navigator.standalone ? "app" : "browser";
    verEl.textContent = `${label} · top ${top} · bottom ${bot} · ${app} · ${innerWidth}x${innerHeight} · dvh ${dvh} · screen ${screen.width}x${screen.height}`;
  };
  verEl.addEventListener("click", toggle);
  verEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") toggle(); });
}
$("#backup").addEventListener("click", backUp);
$("#restoreFile").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) restore(f); });
$("#aboutBtn").addEventListener("click", () => { $("#about").hidden = false; $("#about .close").focus(); });
$("#about").addEventListener("click", (e) => { if (e.target.id === "about" || e.target.classList.contains("close")) $("#about").hidden = true; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#about").hidden = true; });

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});

(async () => { render(); await store.init(); await refresh(); fitAll(); autoLoadSoon(); })();
