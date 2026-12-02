'use strict';
/*
 * Fuhrbescheinigung – die App.
 * Alle Daten bleiben im Speicher dieses Geräts (IndexedDB). Nichts wird ins Internet geschickt.
 */
const VERSION = '1.4';

/* ================= Start-Protokoll ================= */
// Im Heimnetz-Betrieb meldet die App dem Mac, wie weit der Start ist (nur Schritte und Fehler, keine Daten).
const MELDEN = location.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
function melden(text) {
  if (!MELDEN) return;
  try { fetch('protokoll', { method: 'POST', body: String(text).slice(0, 600), keepalive: true }).catch(() => {}); } catch (_) { /* egal */ }
}
let startSchritt = 'Start';
function schritt(name) { startSchritt = name; melden(`Schritt: ${name}`); }
function mitZeitlimit(versprechen, ms, text) {
  return Promise.race([versprechen, new Promise((_, fehl) => setTimeout(() => fehl(new Error(text || 'Zeitüberschreitung')), ms))]);
}

/* ================= Helfer ================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = (n) => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const jetzt = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const heute = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const TAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
function datumDE(iso, mitTag) {
  if (!iso) return '';
  const [j, m, t] = iso.split('-');
  const s = `${t}.${m}.${j}`;
  return mitTag ? `${TAGE[new Date(`${iso}T12:00:00`).getDay()]} ${s}` : s;
}
function uhrzeitVon(ms) { const d = new Date(ms); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}. ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }

/* ================= Speicher (IndexedDB) ================= */
const DB = {
  db: null,
  async oeffnen() {
    // Safari-Eigenheit: Der Speicher reagiert manchmal erst, nachdem indexedDB.databases() einmal gefragt wurde.
    if (indexedDB.databases) { try { await mitZeitlimit(indexedDB.databases(), 1500); } catch (_) { /* egal */ } }
    for (let versuch = 1; versuch <= 3; versuch++) {
      try {
        this.db = await mitZeitlimit(this._oeffnen(), 4000, 'Der Speicher des Handys reagiert nicht');
        return;
      } catch (e) {
        melden(`Speicher, Versuch ${versuch}: ${e.message}`);
        if (versuch === 3) throw e;
      }
    }
  },
  _oeffnen() {
    return new Promise((ok, fehl) => {
      const r = indexedDB.open('fuhrbescheinigung', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('docs', { keyPath: 'id' });
        db.createObjectStore('bilder', { keyPath: 'id' }).createIndex('docId', 'docId');
        db.createObjectStore('kv');
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fehl(r.error || new Error('Speicher-Fehler'));
      r.onblocked = () => melden('Speicher blockiert');
    });
  },
  _anfrage(req) { return new Promise((ok, fehl) => { req.onsuccess = () => ok(req.result); req.onerror = () => fehl(req.error); }); },
  _store(name, modus = 'readonly') { return this.db.transaction(name, modus).objectStore(name); },
  get(store, key) { return this._anfrage(this._store(store).get(key)); },
  put(store, wert, key) { return this._anfrage(key === undefined ? this._store(store, 'readwrite').put(wert) : this._store(store, 'readwrite').put(wert, key)); },
  del(store, key) { return this._anfrage(this._store(store, 'readwrite').delete(key)); },
  alle(store) { return this._anfrage(this._store(store).getAll()); },
  nachIndex(store, index, wert) { return this._anfrage(this._store(store).index(index).getAll(wert)); },
};

/* ================= Daten ================= */
const STANDARD_EINST = {
  firma: '', strasse: '', ort: '', telefon: '', web: '', email: '', logo: null,
  motorwagen: '', anhaenger: '', fahrzeugart: '',
  naechsteNr: '1', fahrerUnterschrift: null, scanModus: true,
};
const FAHRZEUGARTEN = ['3-Achser-Thermo', '4-Achser-Thermo', 'Sattel-Thermo', '3-Achser', '4-Achser', 'Zug / Sattel'];
const SCHRITTE = [
  { feld: 'ladAn', text: 'An Ladestelle angekommen' },
  { feld: 'ladAb', text: 'Ladestelle abgefahren' },
  { feld: 'bauAn', text: 'An Baustelle angekommen' },
  { feld: 'bauAb', text: 'Baustelle abgefahren' },
];
const ZEITFELDER = SCHRITTE.map((s) => s.feld);
const UEBERNEHMEN = ['baustellenNr', 'baustellenOrt', 'ladestelle', 'transportgut', 'menge']; // gehen in die nächste Fahrt mit

function neueBescheinigung(einst, letzte) {
  const nr = String(parseInt(einst.naechsteNr, 10) || 1).padStart(6, '0');
  return {
    id: uid(), nr, datum: heute(), empfaenger: '',
    motorwagen: einst.motorwagen || letzte?.motorwagen || '',
    anhaenger: einst.anhaenger || letzte?.anhaenger || '',
    fahrzeugart: einst.fahrzeugart || letzte?.fahrzeugart || '',
    arbeitVon: '', arbeitBis: '', pause1Von: '', pause1Bis: '', pause2Von: '', pause2Bis: '', pauseMin: '', stunden: '',
    fahrten: [], unterschriftFahrer: null, unterschriftKunde: null, wiegenoten: 0,
    erstellt: Date.now(), geaendert: Date.now(),
  };
}
function neueFahrt(vorlage) {
  const f = { id: uid(), baustellenNr: '', baustellenOrt: '', ladestelle: '', transportgut: '', lieferscheinNr: '', menge: '',
    ladAn: '', ladAb: '', bauAn: '', bauAb: '', km: '', bemerkungen: '' };
  if (vorlage) UEBERNEHMEN.forEach((k) => { f[k] = vorlage[k] || ''; });
  return f;
}

function minuten(t) { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
function dauer(von, bis) { const a = minuten(von), b = minuten(bis); if (a == null || b == null) return 0; let d = b - a; if (d < 0) d += 1440; return d; }
function pausenMinuten(d) { return dauer(d.pause1Von, d.pause1Bis) + dauer(d.pause2Von, d.pause2Bis) + (parseInt(d.pauseMin, 10) || 0); }
// Eingetragene Pausen mit Uhrzeit (eine laufende Pause hat noch kein Ende)
function pausenListe(d) {
  return [['pause1Von', 'pause1Bis'], ['pause2Von', 'pause2Bis']]
    .map(([v, b]) => ({ von: d[v] || '', bis: d[b] || '' })).filter((p) => p.von || p.bis);
}
const laufendePause = (d) => pausenListe(d).find((p) => p.von && !p.bis) || null;
function pauseText(p) {
  if (p.von && p.bis) return `${p.von}–${p.bis} (${dauer(p.von, p.bis)} min)`;
  return p.von ? `läuft seit ${p.von}` : `bis ${p.bis} (Beginn fehlt)`;
}
function uhrAus(min) { const m = ((min % 1440) + 1440) % 1440; return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`; }
function berechneStunden(d) {
  if (!d.arbeitVon || !d.arbeitBis) return '';
  const m = Math.max(0, dauer(d.arbeitVon, d.arbeitBis) - pausenMinuten(d));
  return (m / 60).toFixed(2).replace('.', ',');
}

/* ================= Zustand ================= */
const S = {
  einst: { ...STANDARD_EINST },
  doc: null,          // aktuelle Fuhrbescheinigung
  bilder: [],         // Wiegenoten der aktuellen Fuhrbescheinigung
  tab: 'aktuell',
  offen: new Set(),   // aufgeklappte Fahrten
  rueck: null,        // letzter Tipp (für „Rückgängig")
  diktat: '',
  vorschlaege: {},
  bildFahrt: null,
};

let docTimer = null, einstTimer = null;
function speichern(sofort) {
  if (!S.doc) return Promise.resolve();
  S.doc.geaendert = Date.now();
  clearTimeout(docTimer);
  docTimer = null;
  const doc = S.doc;
  if (sofort) return DB.put('docs', doc).catch(fehler);
  docTimer = setTimeout(() => { docTimer = null; DB.put('docs', doc).catch(fehler); }, 350);
  return Promise.resolve();
}
function einstSpeichern(sofort) {
  clearTimeout(einstTimer);
  einstTimer = null;
  if (sofort) return DB.put('kv', S.einst, 'einstellungen').catch(fehler);
  einstTimer = setTimeout(() => { einstTimer = null; DB.put('kv', S.einst, 'einstellungen').catch(fehler); }, 350);
  return Promise.resolve();
}
function allesSofortSpeichern() {
  const p = [];
  if (docTimer) p.push(speichern(true));
  if (einstTimer) p.push(einstSpeichern(true));
  return Promise.all(p);
}

/* ================= Meldungen ================= */
let toastTimer = null;
function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function fehler(e) {
  console.error(e);
  versteckeLaden();
  toast(`Fehler: ${e && e.message ? e.message : e}`, 5000);
}
function zeigeLaden(text) { $('#laden-text').textContent = text || 'Bitte warten …'; $('#laden').hidden = false; }
function versteckeLaden() { $('#laden').hidden = true; }
function oeffneOverlay(html) {
  const ov = $('#overlay');
  ov.innerHTML = html;
  ov.hidden = false;
  ov.onclick = null;
  document.documentElement.classList.add('gesperrt');
  return ov;
}
function schliesseOverlay() {
  const ov = $('#overlay');
  ov.hidden = true;
  ov.innerHTML = '';
  ov.onclick = null;
  document.documentElement.classList.remove('gesperrt');
}
function setzeKopf(titel, unter) { $('#titel').textContent = titel; $('#untertitel').textContent = unter || ''; }

const urlCache = new WeakMap();
function bufUrl(buf) {
  let u = urlCache.get(buf);
  if (!u) { u = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' })); urlCache.set(buf, u); }
  return u;
}

/* ================= Bilder ================= */
function ladeBild(datei) {
  return new Promise((ok, fehl) => {
    const url = URL.createObjectURL(datei);
    const img = new Image();
    img.onload = () => { ok(img); setTimeout(() => URL.revokeObjectURL(url), 2000); };
    img.onerror = () => { URL.revokeObjectURL(url); fehl(new Error('Das Bild konnte nicht geöffnet werden.')); };
    img.src = url;
  });
}
function canvasZuBlob(c, typ, q) {
  return new Promise((ok, fehl) => c.toBlob((b) => (b ? ok(b) : fehl(new Error('Bild konnte nicht gespeichert werden'))), typ, q));
}
// Macht aus einem Foto ein gut lesbares Schwarz-Weiß-Bild (wie ein Scan)
function scanFilter(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h);
  const p = d.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) {
    const g = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8;
    p[i] = g;
    hist[g]++;
  }
  const n = w * h;
  let lo = 0, hi = 255, summe = 0;
  while (lo < 254 && summe + hist[lo] < n * 0.01) { summe += hist[lo]; lo++; }
  summe = 0;
  while (hi > 1 && summe + hist[hi] < n * 0.05) { summe += hist[hi]; hi--; }
  if (hi - lo < 40) { lo = 0; hi = 255; }
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const x = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
    lut[v] = Math.round(Math.pow(x, 1.15) * 255);
  }
  for (let i = 0; i < p.length; i += 4) { const g = lut[p[i]]; p[i] = g; p[i + 1] = g; p[i + 2] = g; }
  ctx.putImageData(d, 0, 0);
}
async function bildAufbereiten(datei, o) {
  const img = await ladeBild(datei);
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  const s = Math.min(1, o.max / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  if (o.scan) scanFilter(ctx, w, h);
  const blob = await canvasZuBlob(c, 'image/jpeg', o.qualitaet || 0.82);
  return { buf: await blob.arrayBuffer(), w, h };
}

/* ================= Ansicht: Aktuell ================= */
function naechster(d) {
  const n = d.fahrten.length;
  const f = d.fahrten[n - 1];
  if (!f) return { index: 0, schritt: 0, neu: true };
  let letzter = -1;
  ZEITFELDER.forEach((z, i) => { if (f[z]) letzter = i; });
  if (letzter === 3) return { index: n, schritt: 0, neu: true };
  return { index: n - 1, schritt: letzter + 1, neu: false };
}
const fahrtFertig = (f) => ZEITFELDER.every((z) => f[z]);

function renderAktuell() {
  const dk = $('#diktat');
  if (dk) S.diktat = dk.value;
  const y = window.scrollY;
  const a = $('#ansicht');
  if (!S.doc) {
    setzeKopf('Fuhrbescheinigung', '');
    a.innerHTML = htmlInstallHinweis() + htmlWillkommen();
    return;
  }
  setzeKopf(`Nr. ${S.doc.nr}`, datumDE(S.doc.datum, true));
  a.innerHTML = [
    htmlInstallHinweis(), htmlAltBanner(), htmlJetzt(), htmlAzKnoepfe(), htmlSprechen(), htmlKopf(), htmlArbeitszeit(),
    htmlFahrten(), htmlWiegenoten(), htmlUnterschriften(), htmlAbschluss(), htmlVorschlaege(),
  ].join('');
  const d2 = $('#diktat');
  if (d2) d2.value = S.diktat || '';
  window.scrollTo(0, y);
}

/* Hinweis in Safari auf dem iPhone: so kommt die App auf den Home-Bildschirm */
const IST_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IST_APP = navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
function hinweisWeg() { try { return localStorage.getItem('installHinweisWeg') === '1'; } catch (_) { return false; } }
function htmlInstallHinweis() {
  if (!IST_IOS || IST_APP || hinweisWeg()) return '';
  return `<section class="karte install-hinweis" id="install-hinweis">
    <h2>Als App auf den Home-Bildschirm</h2>
    <ol>
      <li>In Safari auf <b>Teilen</b> tippen (Viereck mit Pfeil nach oben).<br>
        <small>Siehst du es nicht? Erst unten auf <b>•••</b> (drei Punkte) tippen, dann auf <b>Teilen</b>.</small></li>
      <li><b>„Zum Home-Bildschirm“</b> wählen (eventuell etwas nach unten wischen) → <b>Hinzufügen</b>.</li>
      <li>Ab jetzt die App über das neue Symbol starten – nur dort liegen deine Daten.</li>
    </ol>
    <button class="leise" data-aktion="installHinweisWeg">Hinweis ausblenden</button>
  </section>`;
}

function htmlWillkommen() {
  const eingerichtet = S.einst.motorwagen || S.einst.firma;
  return `<section class="karte">
    <h2>Willkommen!</h2>
    <p>Mit dieser App füllst du deine Fuhrbescheinigung am Handy aus: Uhrzeiten mit einem Tipp, Angaben per Sprache, Wiegenoten per Kamera – und am Ende ein PDF zum Weiterschicken.</p>
    ${eingerichtet ? '' : `<p><b>Zuerst einmal einrichten:</b> Firma, Kennzeichen und Fahrzeugart. Das machst du nur einmal.</p>
    <button class="primaer breit" data-aktion="tab" data-tab="einstellungen">Jetzt einrichten</button>`}
    <button class="${eingerichtet ? 'riesig' : 'breit'}" data-aktion="docNeu">Neue Fuhrbescheinigung für heute</button>
  </section>`;
}

function htmlAltBanner() {
  if (S.doc.datum === heute()) return '';
  return `<div class="banner"><span>Diese Fuhrbescheinigung ist vom <b>${datumDE(S.doc.datum)}</b>.</span>
    <button class="primaer" data-aktion="docNeu">Neue für heute</button></div>`;
}

function htmlJetzt() {
  const d = S.doc;
  const n = naechster(d);
  const s = SCHRITTE[n.schritt];
  const f = n.neu ? null : d.fahrten[n.index];
  const vorlage = f || d.fahrten[d.fahrten.length - 1];
  const route = vorlage && (vorlage.ladestelle || vorlage.baustellenOrt)
    ? `${esc(vorlage.ladestelle || '…')} → ${esc(vorlage.baustellenOrt || '…')}` : '';
  const zelle = (feld) => {
    const wert = f && f[feld];
    const dran = s.feld === feld;
    return `<span class="${wert ? 'ok' : dran ? 'dran' : ''}">${wert || (dran ? 'jetzt' : '–')}</span>`;
  };
  const fotoFahrt = f || d.fahrten[d.fahrten.length - 1];
  const pause = laufendePause(d);
  return `<section class="karte jetzt" id="jetzt">
    <div class="jetzt-kopf"><b>Fahrt ${n.index + 1}</b>${n.neu && d.fahrten.length ? '<span class="marke">neu</span>' : ''}<span class="uhr" id="uhr">${jetzt()} Uhr</span></div>
    ${pause ? `<button class="pause-laeuft" data-aktion="pauseAnpassen">⏸ Pause läuft seit ${esc(pause.von)} Uhr<b>Beenden / anpassen</b></button>` : ''}
    <button class="riesig" data-aktion="schritt">${s.text}<small>Tippen trägt die Uhrzeit ein</small></button>
    <div class="mini-raster">
      <span></span><b>Ankunft</b><b>Abfahrt</b>
      <b>Ladestelle</b>${zelle('ladAn')}${zelle('ladAb')}
      <b>Baustelle</b>${zelle('bauAn')}${zelle('bauAb')}
    </div>
    ${route ? `<p class="route">${route}${n.neu ? ' <small>(wird übernommen)</small>' : ''}</p>` : ''}
    ${S.rueck ? `<button class="leise rueck" data-aktion="rueckgaengig">↶ Rückgängig: ${esc(S.rueck.text)}</button>` : ''}
    <div class="knopfreihe">
      <button data-aktion="kamera"${fotoFahrt ? ` data-fahrt="${fotoFahrt.id}"` : ''}>📷 Wiegenote</button>
      <button data-aktion="sprechenFokus">🎤 Sprechen</button>
    </div>
  </section>`;
}

function pausenStand(d) {
  const felder = ['pause1Von', 'pause1Bis', 'pause2Von', 'pause2Bis'];
  const frei = felder.find((x) => !d[x]);
  const summe = pausenMinuten(d);
  if (!frei) return { feld: null, titel: 'Pausen', info: `${summe} min` };
  if (frei.endsWith('Von')) return { feld: frei, titel: 'Pause', info: summe ? `${summe} min` : 'beginnen' };
  return { feld: frei, titel: 'Pause Ende', info: `seit ${d[frei.replace('Bis', 'Von')]}` };
}
function htmlAzKnoepfe() {
  const d = S.doc;
  const p = pausenStand(d);
  const pausen = pausenListe(d).map(pauseText);
  if (parseInt(d.pauseMin, 10)) pausen.push(`${parseInt(d.pauseMin, 10)} min ohne Uhrzeit`);
  return `<div class="az-knoepfe" id="az-knoepfe">
    <button data-aktion="azJetzt" data-feld="arbeitVon" class="${d.arbeitVon ? 'gesetzt' : 'hervor'}"><b>Arbeitsbeginn</b><span>${d.arbeitVon || 'jetzt'}</span></button>
    <button data-aktion="pauseJetzt" class="${p.feld && p.feld.endsWith('Bis') ? 'hervor' : ''}"><b>${p.titel}</b><span>${esc(p.info)}</span></button>
    <button data-aktion="azJetzt" data-feld="arbeitBis" class="${d.arbeitBis ? 'gesetzt' : ''}"><b>Feierabend</b><span>${d.arbeitBis || 'jetzt'}</span></button>
    <button class="pause-zeile" data-aktion="pauseAnpassen"><span>${pausen.length ? `Pause: ${esc(pausen.join(' · '))}` : 'Keine Pause eingetragen'}</span><b>${pausen.length ? '✎ Anpassen' : '+ Nachtragen'}</b></button>
  </div>`;
}

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function htmlSprechen() {
  const d = S.doc;
  const letzte = d.fahrten[d.fahrten.length - 1];
  const ziel = !letzte ? 'Fahrt 1' : fahrtFertig(letzte) ? `Fahrt ${d.fahrten.length + 1} (neu)` : `Fahrt ${d.fahrten.length}`;
  return `<section class="karte sprechen" id="sprechen">
    <h2>Sprechen <small>gilt für ${ziel}</small></h2>
    <textarea id="diktat" rows="3" placeholder="z. B. „Ladestelle Kieswerk Nord, Baustelle Schulstraße, Transportgut Füllsand, Menge 20 Kubik“"></textarea>
    <div class="knopfreihe">
      ${SR && window.isSecureContext ? '<button id="mikro" data-aktion="mikro">🎤 Zuhören</button>' : ''}
      <button class="primaer" data-aktion="diktatUebernehmen">Übernehmen</button>
    </div>
    <p class="hinweis">Tippe ins Feld und dann unten auf der Tastatur aufs Mikrofon 🎤. Sag zuerst den Feldnamen, dann den Inhalt.</p>
    <details><summary>Welche Wörter versteht die App?</summary>
      <ul>
        <li><b>Empfänger</b> (oder Kunde), <b>Kennzeichen</b>, <b>Anhänger</b></li>
        <li><b>Ladestelle</b>, <b>Baustelle</b>, <b>Baustellennummer</b></li>
        <li><b>Transportgut</b> (oder Material), <b>Lieferschein</b>, <b>Menge</b>, <b>Kilometer</b></li>
        <li><b>Bemerkung</b> – alles danach wird zur Bemerkung</li>
        <li>Uhrzeiten: „<b>Ankunft Baustelle</b> 8 Uhr 20“, „<b>Abfahrt Ladestelle</b> 7:30“, „<b>Arbeitsbeginn</b> 6:45“, „<b>Feierabend</b> 18:15“, „<b>Pause</b> 45 Minuten“</li>
        <li>„20 Kubik“ oder „12 Tonnen“ wird automatisch zur Menge.</li>
      </ul>
    </details>
    <div id="diktat-ergebnis"></div>
  </section>`;
}

function eing(feld, label, wert, o = {}) {
  const attr = [
    `data-feld="${feld}"`,
    o.ziel ? `data-ziel="${o.ziel}"` : '',
    o.fahrt ? `data-fahrt="${o.fahrt}"` : '',
    `type="${o.typ || 'text'}"`,
    o.modus ? `inputmode="${o.modus}"` : '',
    o.liste ? `list="${o.liste}"` : '',
    o.gross ? 'autocapitalize="characters" data-gross="1"' : '',
    o.klein ? 'autocapitalize="off" spellcheck="false"' : '',
    o.platz ? `placeholder="${esc(o.platz)}"` : '',
    'autocomplete="off"',
    `value="${esc(wert)}"`,
  ].filter(Boolean).join(' ');
  return `<label>${label}<input ${attr}></label>`;
}
function chips(ziel, wert) {
  return `<fieldset class="chips"><legend>Fahrzeugart</legend>${FAHRZEUGARTEN.map((a) =>
    `<label class="chip"><input type="radio" name="fz-${ziel}" data-ziel="${ziel}" data-feld="fahrzeugart" value="${esc(a)}"${a === wert ? ' checked' : ''}><span>${esc(a)}</span></label>`).join('')}</fieldset>`;
}

function htmlKopf() {
  const d = S.doc;
  return `<section class="karte">
    <h2>Kopfdaten</h2>
    <div class="raster2">${eing('nr', 'Nr.', d.nr, { modus: 'numeric' })}${eing('datum', 'Datum', d.datum, { typ: 'date' })}</div>
    ${eing('empfaenger', 'Empfänger', d.empfaenger, { liste: 'vs-empfaenger' })}
    <div class="raster2">${eing('motorwagen', 'Motorwagen / Kennz.', d.motorwagen, { gross: true })}${eing('anhaenger', 'Anhänger / Kennz.', d.anhaenger, { gross: true })}</div>
    ${chips('doc', d.fahrzeugart)}
  </section>`;
}

function htmlStundenInfo() {
  const auto = berechneStunden(S.doc);
  return `<p class="hinweis" id="stunden-info">${auto
    ? `Automatisch berechnet: <b>${auto} Std.</b>${S.doc.stunden ? ' Du hast oben einen eigenen Wert eingetragen – der kommt ins PDF.' : ''}`
    : 'Die Stunden werden berechnet, sobald Arbeitsbeginn und Feierabend eingetragen sind.'}</p>`;
}
function htmlArbeitszeit() {
  const d = S.doc;
  const z = (feld, name) => `<input type="time" data-feld="${feld}" value="${esc(d[feld])}" aria-label="${name}">`;
  return `<section class="karte">
    <h2>Arbeitszeit</h2>
    <div class="zeitzeilen">
      <span>Arbeitszeit</span>${z('arbeitVon', 'Arbeitszeit von')}<span>bis</span>${z('arbeitBis', 'Arbeitszeit bis')}
      <span>Pause</span>${z('pause1Von', 'Pause 1 von')}<span>bis</span>${z('pause1Bis', 'Pause 1 bis')}
      <span>Pause</span>${z('pause2Von', 'Pause 2 von')}<span>bis</span>${z('pause2Bis', 'Pause 2 bis')}
    </div>
    <div class="raster2">
      ${eing('pauseMin', 'Pause ohne Uhrzeit (Min.)', d.pauseMin, { modus: 'numeric', platz: 'z. B. 45' })}
      ${eing('stunden', 'Stunden', d.stunden, { modus: 'decimal', platz: berechneStunden(d) || 'automatisch' })}
    </div>
    ${htmlStundenInfo()}
  </section>`;
}

function htmlFahrtKopf(f, i) {
  const route = [f.ladestelle, f.baustellenOrt].filter(Boolean).join(' → ') || [f.transportgut, f.menge].filter(Boolean).join(', ') || 'noch ohne Angaben';
  const zeiten = ZEITFELDER.map((z) => f[z] || '–').join('  ');
  return `<b>Fahrt ${i + 1}</b><span class="fk-route">${esc(route)}</span><span class="fk-zeiten">${zeiten}</span>`;
}
function htmlFahrt(f, i) {
  const offen = S.offen.has(f.id);
  const t = (feld, label, o = {}) => eing(feld, label, f[feld], { ...o, ziel: 'fahrt', fahrt: f.id });
  const z = (feld, name) => `<input type="time" data-ziel="fahrt" data-fahrt="${f.id}" data-feld="${feld}" value="${esc(f[feld])}" aria-label="${name}">`;
  const fotos = S.bilder.filter((b) => b.fahrtId === f.id).length;
  return `<div class="fahrt${offen ? ' offen' : ''}">
    <button class="fahrt-kopf" id="fk-${f.id}" data-aktion="fahrtUmschalten" data-fahrt="${f.id}" aria-expanded="${offen}">${htmlFahrtKopf(f, i)}</button>
    ${offen ? `<div class="fahrt-inhalt">
      <div class="zeitgitter">
        <span></span><b>Ankunft</b><b>Abfahrt</b>
        <b>Ladestelle</b>${z('ladAn', 'Ladestelle Ankunft')}${z('ladAb', 'Ladestelle Abfahrt')}
        <b>Baustelle</b>${z('bauAn', 'Baustelle Ankunft')}${z('bauAb', 'Baustelle Abfahrt')}
      </div>
      ${t('ladestelle', 'Ladestelle', { liste: 'vs-ladestelle' })}
      ${t('baustellenOrt', 'Baustellen-Ort', { liste: 'vs-baustelle' })}
      <div class="raster2">${t('baustellenNr', 'Baustellen-Nr.')}${t('lieferscheinNr', 'Lieferschein-Nr.')}</div>
      ${t('transportgut', 'Transportgut', { liste: 'vs-transportgut' })}
      <div class="raster2">${t('menge', 'Menge (m³/t)', { platz: 'z. B. 20 m³' })}${t('km', 'km', { modus: 'decimal' })}</div>
      ${t('bemerkungen', 'Bemerkungen')}
      <div class="knopfreihe">
        <button data-aktion="kamera" data-fahrt="${f.id}">📷 Wiegenote${fotos ? ` (${fotos})` : ''}</button>
        <button class="leise gefahr" data-aktion="fahrtLoeschen" data-fahrt="${f.id}">Fahrt löschen</button>
      </div>
    </div>` : ''}
  </div>`;
}
function htmlFahrten() {
  const d = S.doc;
  return `<section class="karte" id="fahrten">
    <h2>Fahrten <small>${d.fahrten.length ? `${d.fahrten.length} · antippen zum Bearbeiten` : ''}</small></h2>
    ${d.fahrten.map(htmlFahrt).join('') || '<p class="hinweis">Noch keine Fahrt. Tippe oben auf „An Ladestelle angekommen“.</p>'}
    <button class="breit" data-aktion="fahrtNeu">+ Fahrt von Hand hinzufügen</button>
  </section>`;
}

function fahrtNummer(id) { const i = S.doc.fahrten.findIndex((f) => f.id === id); return i >= 0 ? i + 1 : null; }
function htmlWiegenoten() {
  return `<section class="karte" id="wiegenoten">
    <h2>Wiegenoten <small>${S.bilder.length || ''}</small></h2>
    ${S.bilder.length ? `<div class="bilder">${S.bilder.map((b, i) => {
      const nr = b.fahrtId ? fahrtNummer(b.fahrtId) : null;
      return `<button class="bild" data-aktion="bildAnsehen" data-id="${b.id}"><img src="${bufUrl(b.buf)}" alt="Wiegenote ${i + 1}" draggable="false"><em>PDF</em><span>${i + 1}${nr ? ` · Fahrt ${nr}` : ''}</span></button>`;
    }).join('')}</div>` : '<p class="hinweis">Fotografiere die Wiegenote oder wähle ein Foto – die App macht ein PDF daraus und hängt es hinten an die Fuhrbescheinigung.</p>'}
    <div class="knopfreihe">
      <button class="primaer" data-aktion="kamera">📷 Fotografieren</button>
      <button data-aktion="fotoWaehlen">Aus Fotos wählen</button>
    </div>
  </section>`;
}

function htmlUnterschriften() {
  const d = S.doc;
  const u = (wer, titel) => {
    const sig = d[wer];
    const eigene = wer === 'unterschriftFahrer' && S.einst.fahrerUnterschrift && !sig;
    return `<div class="unterschrift"><b>${titel}</b>
      ${sig ? `<img class="sig-bild" src="${bufUrl(sig.buf)}" alt="${titel}">` : '<div class="sig-leer">noch nicht unterschrieben</div>'}
      <div class="knopfreihe">
        ${eigene ? '<button class="primaer" data-aktion="fahrerSigEinsetzen">Meine Unterschrift einsetzen</button>' : ''}
        <button data-aktion="unterschreiben" data-wer="${wer}">${sig ? 'Neu unterschreiben' : 'Unterschreiben'}</button>
        ${sig ? `<button class="leise gefahr" data-aktion="sigEntfernen" data-wer="${wer}">Entfernen</button>` : ''}
      </div></div>`;
  };
  return `<section class="karte">
    <h2>Unterschriften</h2>
    <p class="hinweis">„Die richtige Übernahme der obigen Ware bestätigt:“</p>
    ${u('unterschriftFahrer', 'Unterschrift des Fahrers')}
    ${u('unterschriftKunde', 'Unterschrift des Kunden')}
  </section>`;
}

function htmlAbschluss() {
  return `<section class="karte">
    <h2>Fertig?</h2>
    <button class="riesig" data-aktion="pdf">PDF erstellen<small>Fuhrbescheinigung + ${S.bilder.length} ${S.bilder.length === 1 ? 'Wiegenote' : 'Wiegenoten'}</small></button>
    <div class="knopfreihe"><button data-aktion="pdfWiegenoten"${S.bilder.length ? '' : ' disabled'}>Nur die Wiegenoten als PDF</button></div>
    <p class="hinweis">Danach öffnet sich das Teilen-Menü: per Mail, WhatsApp oder in „Dateien“ sichern.</p>
  </section>
  <button class="leise gefahr breit" data-aktion="docLoeschen">Diese Fuhrbescheinigung löschen</button>`;
}

function htmlVorschlaege() {
  const m = { 'vs-empfaenger': 'empfaenger', 'vs-ladestelle': 'ladestelle', 'vs-baustelle': 'baustellenOrt', 'vs-transportgut': 'transportgut' };
  return Object.entries(m).map(([id, k]) => `<datalist id="${id}">${(S.vorschlaege[k] || []).map((v) => `<option value="${esc(v)}">`).join('')}</datalist>`).join('');
}

// Nur die berechneten Teile neu zeichnen (Eingabefelder bleiben, damit die Tastatur offen bleibt)
function teilAktualisieren() {
  if (!S.doc || S.tab !== 'aktuell') return;
  const ersetze = (id, html) => { const el = document.getElementById(id); if (el) el.outerHTML = html; };
  ersetze('jetzt', htmlJetzt());
  ersetze('az-knoepfe', htmlAzKnoepfe());
  ersetze('stunden-info', htmlStundenInfo());
  const st = $('input[data-feld="stunden"]');
  if (st) st.placeholder = berechneStunden(S.doc) || 'automatisch';
  S.doc.fahrten.forEach((f, i) => { const k = document.getElementById(`fk-${f.id}`); if (k) k.innerHTML = htmlFahrtKopf(f, i); });
  setzeKopf(`Nr. ${S.doc.nr}`, datumDE(S.doc.datum, true));
}

/* ================= Ansicht: Alle ================= */
async function renderListe() {
  setzeKopf('Alle Fuhrbescheinigungen', '');
  const docs = (await DB.alle('docs')).sort((a, b) => (b.datum || '').localeCompare(a.datum || '') || b.erstellt - a.erstellt);
  if (S.tab !== 'liste') return;
  $('#ansicht').innerHTML = `<button class="riesig" data-aktion="docNeu">+ Neue Fuhrbescheinigung</button>
    ${docs.length ? `<div class="liste">${docs.map((d) => {
      const std = d.stunden || berechneStunden(d);
      const teile = [d.empfaenger || 'ohne Empfänger', `${d.fahrten.length} ${d.fahrten.length === 1 ? 'Fahrt' : 'Fahrten'}`];
      if (d.wiegenoten) teile.push(`${d.wiegenoten} ${d.wiegenoten === 1 ? 'Wiegenote' : 'Wiegenoten'}`);
      if (std) teile.push(`${std} Std.`);
      return `<button class="eintrag${S.doc && S.doc.id === d.id ? ' aktiv' : ''}" data-aktion="docOeffnen" data-id="${d.id}">
        <span class="e-oben"><b>${datumDE(d.datum, true)}</b><span>Nr. ${esc(d.nr)}</span></span>
        <span class="e-unten">${esc(teile.join(' · '))}</span></button>`;
    }).join('')}</div>` : '<p class="leer">Noch keine Fuhrbescheinigungen.</p>'}`;
}

/* ================= Ansicht: Einstellungen ================= */
function renderEinstellungen() {
  setzeKopf('Einstellungen', '');
  const e = S.einst;
  const z = (feld, label, o = {}) => eing(feld, label, e[feld], { ...o, ziel: 'einst' });
  $('#ansicht').innerHTML = `
  <section class="karte">
    <h2>Firmenkopf</h2>
    <p class="hinweis">Steht oben auf jeder Fuhrbescheinigung – wie auf dem Papierblock.</p>
    ${z('firma', 'Firma', { platz: 'z. B. Lohnbetrieb Muster' })}
    ${z('strasse', 'Straße und Hausnummer')}
    ${z('ort', 'PLZ und Ort')}
    ${z('telefon', 'Telefon (Büro)', { typ: 'tel' })}
    ${z('web', 'Internetseite', { modus: 'url', klein: true })}
    ${z('email', 'E-Mail', { typ: 'email', klein: true })}
    <div class="logo-zeile">
      ${e.logo ? `<img src="${bufUrl(e.logo.buf)}" alt="Logo">` : '<p class="hinweis">Kein Logo. Du kannst ein Foto vom Firmenlogo nehmen (optional).</p>'}
      <div class="knopfreihe">
        <button data-aktion="logoWaehlen">${e.logo ? 'Anderes Logo' : 'Logo wählen'}</button>
        ${e.logo ? '<button class="leise gefahr" data-aktion="logoEntfernen">Logo entfernen</button>' : ''}
      </div>
    </div>
    ${VB ? `<button class="breit" data-aktion="firmendatenEinsetzen">Firmenkopf von ${esc(VB.name)} einsetzen</button>` : ''}
    <button class="breit" data-aktion="sicherungEinspielen">Firmendaten aus Datei laden</button>
    <p class="hinweis">Für eine Firmendaten-Datei (.json), die du per AirDrop oder Mail aufs Handy geschickt hast.</p>
  </section>
  <section class="karte">
    <h2>Mein LKW</h2>
    <p class="hinweis">Wird in jede neue Fuhrbescheinigung eingetragen.</p>
    ${z('motorwagen', 'Motorwagen / Kennzeichen', { gross: true, platz: 'z. B. AB CD 123' })}
    ${z('anhaenger', 'Anhänger / Kennzeichen', { gross: true })}
    ${chips('einst', e.fahrzeugart)}
  </section>
  <section class="karte">
    <h2>Nummer</h2>
    ${z('naechsteNr', 'Nächste Fuhrbescheinigungs-Nr.', { modus: 'numeric' })}
    <p class="hinweis">Jede neue Fuhrbescheinigung bekommt die nächste Nummer. Du kannst sie in jeder Bescheinigung auch von Hand ändern.</p>
  </section>
  <section class="karte">
    <h2>Meine Unterschrift</h2>
    ${e.fahrerUnterschrift ? `<img class="sig-bild" src="${bufUrl(e.fahrerUnterschrift.buf)}" alt="Meine Unterschrift">` : '<p class="hinweis">Noch keine Unterschrift hinterlegt.</p>'}
    <div class="knopfreihe">
      <button data-aktion="fahrerSigHinterlegen">${e.fahrerUnterschrift ? 'Neu unterschreiben' : 'Unterschrift hinterlegen'}</button>
      ${e.fahrerUnterschrift ? '<button class="leise gefahr" data-aktion="fahrerSigEntfernen">Entfernen</button>' : ''}
    </div>
    <p class="hinweis">Dann reicht in jeder Fuhrbescheinigung ein Tipp auf „Meine Unterschrift einsetzen“.</p>
  </section>
  <section class="karte">
    <h2>Wiegenoten</h2>
    <label class="schalter"><input type="checkbox" data-ziel="einst" data-feld="scanModus"${e.scanModus ? ' checked' : ''}><span>Fotos wie einen Scan aufbereiten (schwarz-weiß, mehr Kontrast, kleinere Datei)</span></label>
  </section>
  <section class="karte">
    <h2>Datensicherung</h2>
    <p class="hinweis">Alle Daten liegen nur auf diesem Handy – nirgendwo sonst. Löschst du die App vom Home-Bildschirm, sind sie weg. Erstelle deshalb ab und zu eine Sicherung und leg sie z. B. in „Dateien“ ab.</p>
    <div class="knopfreihe">
      <button data-aktion="sicherungErstellen">Sicherung erstellen</button>
      <button data-aktion="sicherungEinspielen">Sicherung einspielen</button>
    </div>
    <p class="hinweis" id="speicher-info"></p>
  </section>
  <p class="fuss">Fuhrbescheinigung · Version ${VERSION}</p>`;
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then((s) => {
      const el = $('#speicher-info');
      if (el && s.usage != null) el.textContent = `Belegt: ${(s.usage / 1048576).toFixed(1).replace('.', ',')} MB`;
    }).catch(() => {});
  }
}

/* ================= Navigation ================= */
function zeige(tab) {
  const dk = $('#diktat');
  if (dk) S.diktat = dk.value;
  allesSofortSpeichern();
  S.tab = tab;
  $$('.tabbar button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  if (tab === 'aktuell') renderAktuell();
  else if (tab === 'liste') renderListe().catch(fehler);
  else renderEinstellungen();
  window.scrollTo(0, 0);
}

async function ladeBilder() {
  S.bilder = S.doc ? (await DB.nachIndex('bilder', 'docId', S.doc.id)).sort((a, b) => a.erstellt - b.erstellt) : [];
}
async function ladeVorschlaege() {
  const docs = await DB.alle('docs');
  const sets = { empfaenger: new Set(), ladestelle: new Set(), baustellenOrt: new Set(), transportgut: new Set() };
  docs.sort((a, b) => b.geaendert - a.geaendert).forEach((d) => {
    if (d.empfaenger) sets.empfaenger.add(d.empfaenger);
    d.fahrten.forEach((f) => ['ladestelle', 'baustellenOrt', 'transportgut'].forEach((k) => { if (f[k]) sets[k].add(f[k]); }));
  });
  S.vorschlaege = Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, [...s].slice(0, 40)]));
}
async function oeffneBescheinigung(doc) {
  await allesSofortSpeichern();
  S.doc = doc;
  S.rueck = null;
  S.diktat = '';
  S.offen = new Set();
  if (doc) {
    const letzte = doc.fahrten[doc.fahrten.length - 1];
    if (letzte) S.offen.add(letzte.id);
    await DB.put('kv', doc.id, 'aktuell');
  } else {
    await DB.del('kv', 'aktuell');
  }
  await ladeBilder();
}

/* ================= Eingaben ================= */
function feldGeaendert(el, fertig) {
  const ziel = el.dataset.ziel || 'doc';
  const feld = el.dataset.feld;
  let wert = el.type === 'checkbox' ? el.checked : el.value;
  if (fertig && el.dataset.gross && typeof wert === 'string') { wert = wert.toUpperCase(); el.value = wert; }
  if (ziel === 'einst') {
    S.einst[feld] = wert;
    einstSpeichern();
    return;
  }
  if (!S.doc) return;
  if (ziel === 'fahrt') {
    const f = S.doc.fahrten.find((x) => x.id === el.dataset.fahrt);
    if (!f) return;
    f[feld] = wert;
  } else {
    S.doc[feld] = wert;
  }
  S.rueck = null;
  speichern();
  teilAktualisieren();
}

function letzteFahrt() { return S.doc.fahrten[S.doc.fahrten.length - 1] || null; }
function merkeRueck(r) { S.rueck = r; }

/* ================= Aktionen (Knöpfe) ================= */
const aktionen = {
  tab: (b) => zeige(b.dataset.tab),

  installHinweisWeg() {
    try { localStorage.setItem('installHinweisWeg', '1'); } catch (_) { /* egal */ }
    const k = $('#install-hinweis');
    if (k) k.remove();
  },

  async docNeu() {
    if (S.doc && S.doc.fahrten.length === 0 && !S.doc.arbeitVon && !S.doc.empfaenger && S.doc.datum === heute()) {
      zeige('aktuell');
      toast('Die aktuelle Fuhrbescheinigung ist noch leer – du kannst sie direkt nutzen.');
      return;
    }
    const letzte = S.doc;
    const d = neueBescheinigung(S.einst, letzte);
    S.einst.naechsteNr = String((parseInt(S.einst.naechsteNr, 10) || 1) + 1);
    await einstSpeichern(true);
    await DB.put('docs', d);
    await oeffneBescheinigung(d);
    await ladeVorschlaege();
    zeige('aktuell');
    toast(`Neue Fuhrbescheinigung Nr. ${d.nr}`);
  },

  async docOeffnen(b) {
    const d = await DB.get('docs', b.dataset.id);
    if (!d) return;
    await oeffneBescheinigung(d);
    zeige('aktuell');
  },

  async docLoeschen() {
    const d = S.doc;
    if (!d) return;
    if (!confirm(`Fuhrbescheinigung Nr. ${d.nr} vom ${datumDE(d.datum)} wirklich löschen?\n\nAuch die ${S.bilder.length} Wiegenote(n) werden gelöscht. Das kann man nicht rückgängig machen.`)) return;
    clearTimeout(docTimer);
    docTimer = null;
    for (const b of S.bilder) await DB.del('bilder', b.id);
    await DB.del('docs', d.id);
    await oeffneBescheinigung(null);
    toast('Gelöscht');
    zeige('liste');
  },

  schritt() {
    const d = S.doc;
    const n = naechster(d);
    let f, neu = false;
    if (n.neu) { f = neueFahrt(letzteFahrt()); d.fahrten.push(f); neu = true; S.offen = new Set([f.id]); }
    else f = d.fahrten[n.index];
    const s = SCHRITTE[n.schritt];
    const zeit = jetzt();
    merkeRueck({ art: 'fahrt', fahrtId: f.id, feld: s.feld, vorher: f[s.feld], neu, text: `${s.text} ${zeit}` });
    f[s.feld] = zeit;
    speichern(true);
    if (navigator.vibrate) navigator.vibrate(30);
    renderAktuell();
    toast(`${s.text}: ${zeit} Uhr`);
  },

  rueckgaengig() {
    const r = S.rueck;
    if (!r || !S.doc) return;
    if (r.art === 'fahrt') {
      const i = S.doc.fahrten.findIndex((f) => f.id === r.fahrtId);
      if (i >= 0) {
        const f = S.doc.fahrten[i];
        f[r.feld] = r.vorher;
        if (r.neu && !ZEITFELDER.some((z) => f[z])) S.doc.fahrten.splice(i, 1);
      }
    } else {
      S.doc[r.feld] = r.vorher;
    }
    S.rueck = null;
    speichern(true);
    renderAktuell();
    toast('Rückgängig gemacht');
  },

  azJetzt(b) {
    const feld = b.dataset.feld;
    const name = feld === 'arbeitVon' ? 'Arbeitsbeginn' : 'Feierabend';
    const zeit = jetzt();
    if (S.doc[feld] && S.doc[feld] !== zeit && !confirm(`${name} ist schon ${S.doc[feld]} Uhr eingetragen.\nAuf jetzt (${zeit} Uhr) ändern?`)) return;
    merkeRueck({ art: 'doc', feld, vorher: S.doc[feld], text: `${name} ${zeit}` });
    S.doc[feld] = zeit;
    speichern(true);
    renderAktuell();
    toast(`${name}: ${zeit} Uhr`);
  },

  pauseJetzt() {
    const p = pausenStand(S.doc);
    if (!p.feld) { pausenFenster(); return; }
    const zeit = jetzt();
    const text = p.feld.endsWith('Von') ? 'Pause beginnt' : 'Pause endet';
    merkeRueck({ art: 'doc', feld: p.feld, vorher: '', text: `${text} ${zeit}` });
    S.doc[p.feld] = zeit;
    speichern(true);
    renderAktuell();
    const min = p.feld.endsWith('Bis') ? dauer(S.doc[p.feld.replace('Bis', 'Von')], zeit) : null;
    toast(`${text}: ${zeit} Uhr${min != null ? ` · ${min} min` : ''}`);
  },
  pauseAnpassen: () => pausenFenster(),

  sprechenFokus() {
    const k = $('#sprechen');
    if (!k) return;
    const t = $('#diktat');
    t.focus();
    k.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },

  mikro() { starteZuhoeren(); },

  diktatUebernehmen() {
    const feld = $('#diktat');
    const text = (feld ? feld.value : '').trim();
    if (!text) { if (feld) feld.focus(); toast('Erst etwas sprechen oder tippen'); return; }
    const r = Sprache.auswerten(text);
    if (!r.liste.length) {
      $('#diktat-ergebnis').innerHTML = '<p class="warnung">Ich habe kein Feld erkannt. Fang mit einem Feldnamen an, z. B. „Ladestelle Kieswerk Nord“.</p>';
      return;
    }
    const d = S.doc;
    Object.assign(d, r.kopf);
    if (r.pause) {
      if (r.pause.minuten != null) d.pauseMin = String(r.pause.minuten);
      else {
        const slot = !d.pause1Von && !d.pause1Bis ? 'pause1' : 'pause2';
        if (r.pause.von) d[`${slot}Von`] = r.pause.von;
        if (r.pause.bis) d[`${slot}Bis`] = r.pause.bis;
      }
    }
    let ziel = null;
    const schluessel = Object.keys(r.fahrt);
    if (schluessel.length) {
      const mitText = schluessel.some((k) => !ZEITFELDER.includes(k));
      ziel = letzteFahrt();
      if (!ziel || (mitText && fahrtFertig(ziel))) { ziel = neueFahrt(ziel); d.fahrten.push(ziel); }
      Object.assign(ziel, r.fahrt);
      S.offen.add(ziel.id);
    }
    S.rueck = null;
    S.diktat = r.rest;
    if (feld) feld.value = r.rest;
    speichern(true);
    renderAktuell();
    const nr = ziel ? d.fahrten.indexOf(ziel) + 1 : null;
    $('#diktat-ergebnis').innerHTML = `<div class="ergebnis"><b>Eingetragen${nr ? ` in Fahrt ${nr}` : ''}:</b><ul>${r.liste.map(([n, w]) => `<li>${esc(n)}: <b>${esc(w)}</b></li>`).join('')}</ul></div>
      ${r.rest ? `<p class="warnung">Nicht zugeordnet – steht noch im Feld: „${esc(r.rest)}“</p>` : ''}`;
  },

  fahrtNeu() {
    const f = neueFahrt(letzteFahrt());
    S.doc.fahrten.push(f);
    S.offen.add(f.id);
    S.rueck = null;
    speichern(true);
    renderAktuell();
    const el = document.getElementById(`fk-${f.id}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  fahrtUmschalten(b) {
    const id = b.dataset.fahrt;
    if (S.offen.has(id)) S.offen.delete(id); else S.offen.add(id);
    renderAktuell();
  },

  async fahrtLoeschen(b) {
    const id = b.dataset.fahrt;
    const nr = fahrtNummer(id);
    if (!confirm(`Fahrt ${nr} löschen?`)) return;
    S.doc.fahrten = S.doc.fahrten.filter((f) => f.id !== id);
    for (const bild of S.bilder.filter((x) => x.fahrtId === id)) { bild.fahrtId = null; await DB.put('bilder', bild); }
    S.rueck = null;
    speichern(true);
    renderAktuell();
    toast(`Fahrt ${nr} gelöscht`);
  },

  kamera(b) {
    S.bildFahrt = b.dataset.fahrt || null;
    const i = $('#kamera-eingabe');
    i.value = '';
    i.click();
  },
  fotoWaehlen(b) {
    S.bildFahrt = b.dataset.fahrt || null;
    const i = $('#foto-eingabe');
    i.value = '';
    i.click();
  },

  bildAnsehen(b) {
    const bild = S.bilder.find((x) => x.id === b.dataset.id);
    if (!bild) return;
    const nr = S.bilder.indexOf(bild) + 1;
    const fNr = bild.fahrtId ? fahrtNummer(bild.fahrtId) : null;
    const optionen = S.doc.fahrten.map((f, i) => `<option value="${f.id}"${f.id === bild.fahrtId ? ' selected' : ''}>Fahrt ${i + 1}${f.ladestelle || f.baustellenOrt ? ` – ${esc([f.ladestelle, f.baustellenOrt].filter(Boolean).join(' → '))}` : ''}</option>`).join('');
    const ov = oeffneOverlay(`<div class="ov-box ov-bild">
      <h2>Wiegenote ${nr}${fNr ? ` · Fahrt ${fNr}` : ''}</h2>
      <img src="${bufUrl(bild.buf)}" alt="Wiegenote ${nr}" draggable="false">
      <label>Gehört zu<select id="bild-fahrt"><option value="">keiner bestimmten Fahrt</option>${optionen}</select></label>
      <div class="knopfreihe senkrecht"><button class="primaer" data-x="teilen">Als PDF weitergeben</button></div>
      <div class="knopfreihe">
        <button class="gefahr" data-x="loeschen">Löschen</button>
        <button data-x="zu">Schließen</button>
      </div></div>`);
    $('#bild-fahrt', ov).addEventListener('change', async (e) => {
      bild.fahrtId = e.target.value || null;
      await DB.put('bilder', bild);
      renderAktuell();
    });
    ov.onclick = async (e) => {
      const x = e.target.closest('[data-x]');
      if (!x && e.target !== ov) return;
      if (x && x.dataset.x === 'teilen') { await wiegenoteTeilen(bild); return; }
      if (x && x.dataset.x === 'loeschen') {
        if (!confirm(`Wiegenote ${nr} löschen?`)) return;
        await DB.del('bilder', bild.id);
        S.bilder = S.bilder.filter((y) => y.id !== bild.id);
        S.doc.wiegenoten = S.bilder.length;
        speichern(true);
        toast('Wiegenote gelöscht');
      }
      schliesseOverlay();
      renderAktuell();
    };
  },

  async unterschreiben(b) {
    const wer = b.dataset.wer;
    const sig = await unterschriftErfassen(wer === 'unterschriftKunde' ? 'Unterschrift des Kunden' : 'Unterschrift des Fahrers');
    if (!sig) return;
    S.doc[wer] = sig;
    await speichern(true);
    renderAktuell();
  },
  async fahrerSigEinsetzen() {
    if (!S.einst.fahrerUnterschrift) return;
    S.doc.unterschriftFahrer = S.einst.fahrerUnterschrift;
    await speichern(true);
    renderAktuell();
  },
  async sigEntfernen(b) {
    S.doc[b.dataset.wer] = null;
    await speichern(true);
    renderAktuell();
  },

  pdf: () => pdfErstellen(false),
  pdfWiegenoten: () => pdfErstellen(true),

  logoWaehlen() { const i = $('#logo-eingabe'); i.value = ''; i.click(); },
  firmendatenEinsetzen: () => firmendatenEinsetzen(),
  async logoEntfernen() { S.einst.logo = null; await einstSpeichern(true); renderEinstellungen(); },
  async fahrerSigHinterlegen() {
    const sig = await unterschriftErfassen('Meine Unterschrift (Fahrer)');
    if (!sig) return;
    S.einst.fahrerUnterschrift = sig;
    await einstSpeichern(true);
    renderEinstellungen();
    toast('Unterschrift gespeichert');
  },
  async fahrerSigEntfernen() { S.einst.fahrerUnterschrift = null; await einstSpeichern(true); renderEinstellungen(); },

  sicherungErstellen: () => sicherungErstellen(),
  sicherungEinspielen() { const i = $('#sicherung-eingabe'); i.value = ''; i.click(); },
};

/* ================= Pausen nachträglich anpassen ================= */
function pausenFenster() {
  const d = S.doc;
  if (!d) return;
  const vorhanden = pausenListe(d);
  const block = (i) => {
    const p = vorhanden[i] || { von: '', bis: '' };
    return `<fieldset class="pause-feld" data-p="${i}"><legend>Pause ${i + 1}</legend>
      <div class="pause-raster">
        <label>von<input type="time" data-k="von" value="${esc(p.von)}"></label>
        <label>bis<input type="time" data-k="bis" value="${esc(p.bis)}"></label>
        <label>Minuten<input type="text" inputmode="numeric" data-k="min" autocomplete="off" value="${p.von && p.bis ? dauer(p.von, p.bis) : ''}"></label>
      </div>
      <div class="pause-schnell">
        ${[15, 30, 45].map((m) => `<button data-x="min" data-min="${m}">${m} min</button>`).join('')}
        <button class="leise gefahr" data-x="leeren">Entfernen</button>
      </div></fieldset>`;
  };
  const ov = oeffneOverlay(`<div class="ov-box" id="pausen-fenster">
    <h2>Pausen anpassen</h2>
    <p class="hinweis">Zu lang gelaufen? „bis“ ändern oder die echten Minuten eintragen – das Ende rechnet die App aus.</p>
    ${block(0)}${block(1)}
    <label>Pause ohne Uhrzeit (Min.)<input type="text" inputmode="numeric" id="pause-ohne" autocomplete="off" value="${esc(d.pauseMin)}"></label>
    <p class="hinweis" id="pausen-summe"></p>
    <p class="warnung" id="pausen-fehler" role="alert" hidden></p>
    <div class="knopfreihe">
      <button data-x="zu">Abbrechen</button>
      <button class="primaer" data-x="ok">Speichern</button>
    </div></div>`);
  const feld = (i, k) => $(`[data-p="${i}"] [data-k="${k}"]`, ov);
  const ohne = $('#pause-ohne', ov);
  const meldung = (text) => { const m = $('#pausen-fehler', ov); m.textContent = text; m.hidden = !text; };
  const entwurf = () => {
    const l = [0, 1].map((i) => ({ nr: i + 1, von: feld(i, 'von').value, bis: feld(i, 'bis').value })).filter((p) => p.von || p.bis);
    return { liste: l, ohne: parseInt(ohne.value, 10) || 0 };
  };
  const summe = () => {
    const e = entwurf();
    const min = e.liste.reduce((s, p) => s + dauer(p.von, p.bis), 0) + e.ohne;
    const std = berechneStunden({ arbeitVon: d.arbeitVon, arbeitBis: d.arbeitBis, pauseMin: min });
    $('#pausen-summe', ov).innerHTML = `Pause gesamt: <b>${min} min</b>${d.stunden
      ? ` · Stunden von Hand eingetragen (${esc(d.stunden)}) – die ändern sich dadurch nicht.`
      : std ? ` · Stunden: <b>${std}</b>` : ''}`;
  };
  const minutenZeigen = (i) => {
    const von = feld(i, 'von').value, bis = feld(i, 'bis').value;
    feld(i, 'min').value = von && bis ? dauer(von, bis) : '';
  };
  const minutenSetzen = (i, n) => {
    const von = feld(i, 'von').value, bis = feld(i, 'bis').value;
    if (von) feld(i, 'bis').value = uhrAus(minuten(von) + n);
    else if (bis) feld(i, 'von').value = uhrAus(minuten(bis) - n);
    else { meldung(`Trag bei Pause ${i + 1} zuerst ein, wann sie begonnen hat – oder nimm „Pause ohne Uhrzeit“.`); return false; }
    return true;
  };
  ov.firstElementChild.addEventListener('input', (e) => {
    meldung('');
    const block = e.target.closest('[data-p]');
    if (block) {
      const i = Number(block.dataset.p);
      if (e.target.dataset.k === 'min') {
        const n = parseInt(e.target.value, 10);
        if (n > 0 && n <= 720) minutenSetzen(i, n);
      } else minutenZeigen(i);
    }
    summe();
  });
  ov.firstElementChild.addEventListener('change', (e) => {
    const block = e.target.closest('[data-p]');
    if (block && e.target.dataset.k === 'min') minutenZeigen(Number(block.dataset.p));
  });
  ov.onclick = (e) => {
    const x = e.target.closest('[data-x]');
    if (!x) return;
    const block = x.closest('[data-p]');
    const i = block ? Number(block.dataset.p) : null;
    if (x.dataset.x === 'zu') { schliesseOverlay(); return; }
    if (x.dataset.x === 'min') { meldung(''); if (minutenSetzen(i, Number(x.dataset.min))) minutenZeigen(i); summe(); return; }
    if (x.dataset.x === 'leeren') { meldung(''); ['von', 'bis', 'min'].forEach((k) => { feld(i, k).value = ''; }); summe(); return; }
    // Speichern
    const en = entwurf();
    for (const [j, p] of en.liste.entries()) {
      if (!p.von) { meldung(`Bei Pause ${p.nr} fehlt der Beginn.`); return; }
      if (!p.bis && j < en.liste.length - 1) { meldung(`Bei Pause ${p.nr} fehlt das Ende.`); return; }
      if (p.bis && dauer(p.von, p.bis) > 720) { meldung(`Bei Pause ${p.nr} liegt das Ende vor dem Beginn.`); return; }
    }
    const liste = en.liste.filter((p) => !p.bis || dauer(p.von, p.bis) > 0);
    if (liste.length === 2 && en.ohne) { meldung('Auf der Fuhrbescheinigung ist nur Platz für zwei Pausen. Bitte die Minuten ohne Uhrzeit in eine der Pausen einrechnen.'); return; }
    [0, 1].forEach((k) => {
      d[`pause${k + 1}Von`] = liste[k] ? liste[k].von : '';
      d[`pause${k + 1}Bis`] = liste[k] ? liste[k].bis : '';
    });
    d.pauseMin = en.ohne ? String(en.ohne) : '';
    S.rueck = null;
    speichern(true);
    schliesseOverlay();
    renderAktuell();
    toast(laufendePause(d) ? 'Gespeichert – Pause läuft noch' : `Pause gesamt: ${pausenMinuten(d)} min`);
  };
  summe();
}

/* ================= Spracheingabe (Mikrofon-Knopf) ================= */
let erkennung = null;
function starteZuhoeren() {
  const knopf = $('#mikro');
  if (erkennung) { erkennung.stop(); return; }
  const feld = $('#diktat');
  const vorher = feld.value.trim() ? `${feld.value.trim()} ` : '';
  let r;
  try { r = new SR(); } catch (e) { toast('Spracherkennung geht hier nicht – nimm das Mikrofon der Tastatur.'); return; }
  r.lang = 'de-DE';
  r.interimResults = true;
  r.continuous = false;
  r.onresult = (e) => {
    let t = '';
    for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
    feld.value = vorher + t;
  };
  r.onerror = (e) => {
    const nichtErlaubt = e.error === 'not-allowed' || e.error === 'service-not-allowed';
    toast(nichtErlaubt ? 'Mikrofon nicht erlaubt – nimm das Mikrofon der Tastatur.' : `Spracherkennung: ${e.error}`, 4000);
  };
  r.onend = () => {
    erkennung = null;
    const k = $('#mikro');
    if (k) { k.classList.remove('aktiv'); k.textContent = '🎤 Zuhören'; }
    if (feld.value.trim() && feld.value.trim() !== vorher.trim()) aktionen.diktatUebernehmen();
  };
  try {
    r.start();
    erkennung = r;
    if (knopf) { knopf.classList.add('aktiv'); knopf.textContent = '■ Fertig'; }
  } catch (e) {
    toast('Spracherkennung geht hier nicht – nimm das Mikrofon der Tastatur.');
  }
}

/* ================= Unterschrift-Feld ================= */
function zeichneStrich(c, s, lw) {
  c.lineWidth = lw;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (s.length === 1) { c.beginPath(); c.arc(s[0][0], s[0][1], lw / 2, 0, Math.PI * 2); c.fill(); return; }
  c.beginPath();
  c.moveTo(s[0][0], s[0][1]);
  for (let i = 1; i < s.length - 1; i++) {
    const mx = (s[i][0] + s[i + 1][0]) / 2, my = (s[i][1] + s[i + 1][1]) / 2;
    c.quadraticCurveTo(s[i][0], s[i][1], mx, my);
  }
  const l = s[s.length - 1];
  c.lineTo(l[0], l[1]);
  c.stroke();
}
function unterschriftErfassen(titel) {
  return new Promise((fertig) => {
    const ov = oeffneOverlay(`<div class="ov-box sig-box">
      <h2>${esc(titel)}</h2>
      <p class="hinweis">Mit dem Finger auf die weiße Fläche schreiben. Tipp: Handy quer halten, dann ist mehr Platz.</p>
      <div class="sig-flaeche"><span class="sig-x">✕</span><span class="sig-linie"></span><canvas></canvas></div>
      <div class="knopfreihe">
        <button data-x="leeren">Löschen</button>
        <button data-x="abbrechen">Abbrechen</button>
        <button class="primaer" data-x="ok">Fertig</button>
      </div></div>`);
    const canvas = $('canvas', ov);
    const ctx = canvas.getContext('2d');
    let striche = [], strich = null, breiteAlt = 0;
    const dpr = () => window.devicePixelRatio || 1;
    function zeichnen() {
      ctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = ctx.fillStyle = '#10141a';
      striche.forEach((s) => zeichneStrich(ctx, s, 2.6));
    }
    function anpassen() {
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      if (breiteAlt && r.width !== breiteAlt) {
        const f = r.width / breiteAlt;
        striche = striche.map((s) => s.map(([x, y]) => [x * f, y * f]));
      }
      breiteAlt = r.width;
      canvas.width = Math.round(r.width * dpr());
      canvas.height = Math.round(r.height * dpr());
      zeichnen();
    }
    const punkt = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* egal */ }
      strich = [punkt(e)];
      striche.push(strich);
      zeichnen();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!strich) return;
      e.preventDefault();
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      (evs.length ? evs : [e]).forEach((ev) => strich.push(punkt(ev)));
      zeichnen();
    });
    const ende = () => { strich = null; };
    canvas.addEventListener('pointerup', ende);
    canvas.addEventListener('pointercancel', ende);
    window.addEventListener('resize', anpassen);
    requestAnimationFrame(anpassen);

    const schliessen = (ergebnis) => {
      window.removeEventListener('resize', anpassen);
      schliesseOverlay();
      fertig(ergebnis);
    };
    ov.onclick = async (e) => {
      const x = e.target.closest('[data-x]');
      if (!x) return;
      if (x.dataset.x === 'leeren') { striche = []; zeichnen(); return; }
      if (x.dataset.x === 'abbrechen') { schliessen(null); return; }
      const punkte = striche.flat();
      if (!punkte.length) { toast('Bitte zuerst unterschreiben'); return; }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      punkte.forEach(([px, py]) => { minX = Math.min(minX, px); minY = Math.min(minY, py); maxX = Math.max(maxX, px); maxY = Math.max(maxY, py); });
      const W = 900, H = 300, rand = 18;
      const bw = Math.max(maxX - minX, 1), bh = Math.max(maxY - minY, 1);
      const s = Math.min((W - 2 * rand) / bw, (H - 2 * rand) / bh, 5);
      const ox = (W - bw * s) / 2 - minX * s, oy = (H - bh * s) / 2 - minY * s;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const x2 = c.getContext('2d');
      x2.fillStyle = '#fff';
      x2.fillRect(0, 0, W, H);
      x2.setTransform(s, 0, 0, s, ox, oy);
      x2.strokeStyle = x2.fillStyle = '#10141a';
      striche.forEach((st) => zeichneStrich(x2, st, 6.5 / s));
      try {
        const blob = await canvasZuBlob(c, 'image/jpeg', 0.9);
        schliessen({ buf: await blob.arrayBuffer(), w: W, h: H });
      } catch (err) { fehler(err); schliessen(null); }
    };
  });
}

/* ================= PDF ================= */
function druckdaten() {
  const d = S.doc, e = S.einst;
  const pausen = [];
  if (d.pause1Von || d.pause1Bis) pausen.push([d.pause1Von, d.pause1Bis]);
  if (d.pause2Von || d.pause2Bis) pausen.push([d.pause2Von, d.pause2Bis]);
  if (d.pauseMin) pausen.push([`${d.pauseMin} min`, '']);
  const nrVon = new Map(d.fahrten.map((f, i) => [f.id, i + 1]));
  const wn = S.bilder.map((b, i) => ({ buf: b.buf, nr: i + 1, fahrt: b.fahrtId ? nrVon.get(b.fahrtId) || null : null, erstellt: b.erstellt }));
  const fahrten = d.fahrten.map((f) => {
    const nrn = wn.filter((w) => w.fahrt === nrVon.get(f.id)).map((w) => w.nr);
    return { ...f, bemerkungen: [f.bemerkungen, nrn.length ? `Wiegenote ${nrn.join(', ')}` : ''].filter(Boolean).join(' · ') };
  });
  const datum = datumDE(d.datum);
  return {
    nr: d.nr, datum, empfaenger: d.empfaenger, motorwagen: d.motorwagen, anhaenger: d.anhaenger, fahrzeugart: d.fahrzeugart,
    arbeitVon: d.arbeitVon, arbeitBis: d.arbeitBis, pausen: pausen.slice(0, 2), stunden: d.stunden || berechneStunden(d),
    fahrten,
    firma: { name: e.firma, strasse: e.strasse, ort: e.ort, telefon: e.telefon, web: e.web, email: e.email },
    logo: e.logo,
    unterschriftFahrer: d.unterschriftFahrer, unterschriftKunde: d.unterschriftKunde,
    wiegenoten: wn.map((w) => {
      const f = w.fahrt ? d.fahrten[w.fahrt - 1] : null;
      const route = f && (f.ladestelle || f.baustellenOrt) ? ` (${[f.ladestelle, f.baustellenOrt].filter(Boolean).join(' – ')})` : '';
      return { buf: w.buf, text: `Wiegenote ${w.nr} von ${wn.length} · Fuhrbescheinigung Nr. ${d.nr} vom ${datum}${w.fahrt ? ` · Fahrt ${w.fahrt}${route}` : ''} · Foto vom ${uhrzeitVon(w.erstellt)} Uhr` };
    }),
    erstellt: new Date(),
  };
}
function pdfName(nurWiegenoten, einzelNr) {
  const d = S.doc;
  const teile = [einzelNr ? `Wiegenote-${einzelNr}` : nurWiegenoten ? 'Wiegenoten' : 'Fuhrbescheinigung', d.datum, d.nr ? `Nr${d.nr}` : '', d.empfaenger].filter(Boolean).join('_');
  return `${teile.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 90)}.pdf`;
}
async function pdfErstellen(nurWiegenoten) {
  if (!S.doc) return;
  if (nurWiegenoten && !S.bilder.length) { toast('Noch keine Wiegenote fotografiert'); return; }
  allesSofortSpeichern();
  let bytes;
  try { bytes = PDF.fuhrbescheinigung(druckdaten(), { nurWiegenoten }); } catch (e) { fehler(e); return; }
  const datei = new File([bytes], pdfName(nurWiegenoten), { type: 'application/pdf' });
  window.__letztesPdf = datei; // für Tests
  await teileDatei(datei, 'PDF ist fertig');
}
// Eine einzelne Wiegenote als PDF (Fotos selbst gibt die App nicht weiter)
async function wiegenoteTeilen(bild) {
  const i = S.bilder.indexOf(bild);
  if (i < 0) return;
  let bytes;
  try {
    const daten = druckdaten();
    bytes = PDF.fuhrbescheinigung({ ...daten, wiegenoten: [daten.wiegenoten[i]] }, { nurWiegenoten: true });
  } catch (e) { fehler(e); return; }
  const datei = new File([bytes], pdfName(true, i + 1), { type: 'application/pdf' });
  window.__letztesPdf = datei; // für Tests
  await teileDatei(datei, 'PDF ist fertig');
}
function kannTeilen(datei) {
  try { return !!(navigator.canShare && navigator.canShare({ files: [datei] })); } catch (_) { return false; }
}
async function teileDatei(datei, titel) {
  if (kannTeilen(datei)) {
    try { await navigator.share({ files: [datei], title: datei.name }); return; } catch (e) {
      if (e.name === 'AbortError') return;
      // z. B. wenn das Handy den Tipp „vergessen“ hat – dann mit eigenem Knopf nochmal
    }
  }
  dateiFenster(datei, titel);
}
function dateiFenster(datei, titel) {
  const url = URL.createObjectURL(datei);
  const kb = Math.max(1, Math.round(datei.size / 1024));
  const teilbar = kannTeilen(datei);
  const ov = oeffneOverlay(`<div class="ov-box">
    <h2>${esc(titel)}</h2>
    <p>${esc(datei.name)}<br><small class="hinweis">${kb} KB</small></p>
    <div class="knopfreihe senkrecht">
      ${teilbar ? '<button class="primaer" data-x="teilen">Teilen / Senden</button>' : ''}
      ${teilbar ? '' : `<a class="knopf primaer" href="${url}" download="${esc(datei.name)}">Herunterladen</a>
      <a class="knopf" href="${url}" target="_blank" rel="noopener">Ansehen</a>`}
      <button data-x="zu">Schließen</button>
    </div></div>`);
  ov.onclick = async (e) => {
    const x = e.target.closest('[data-x]');
    if (!x) return;
    if (x.dataset.x === 'teilen') {
      try { await navigator.share({ files: [datei], title: datei.name }); } catch (err) { if (err.name !== 'AbortError') fehler(err); }
      return;
    }
    schliesseOverlay();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
}

/* ================= Datensicherung ================= */
function bufZuB64(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ZuBuf(b64) {
  const s = atob(b64);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b.buffer;
}
async function sicherungErstellen() {
  await allesSofortSpeichern();
  const daten = { app: 'fuhrbescheinigung', version: 1, erstellt: new Date().toISOString(), einstellungen: S.einst, dokumente: await DB.alle('docs'), bilder: await DB.alle('bilder') };
  const json = JSON.stringify(daten, (k, v) => (v instanceof ArrayBuffer ? { __b64: bufZuB64(v) } : v));
  const name = `Fuhrbescheinigung-Sicherung-${heute()}.json`;
  let datei = new File([json], name, { type: 'application/json' });
  if (!kannTeilen(datei)) { const alt = new File([json], name, { type: 'text/plain' }); if (kannTeilen(alt)) datei = alt; }
  await teileDatei(datei, 'Sicherung ist fertig');
}
async function sicherungEinlesen(datei) {
  let d;
  try {
    d = JSON.parse(await datei.text(), (k, v) => (v && typeof v === 'object' && typeof v.__b64 === 'string' ? b64ZuBuf(v.__b64) : v));
  } catch (_) { toast('Das ist keine gültige Sicherung.'); return; }
  // Firmendaten-Datei (Firmenkopf, Logo, Fahrzeug) – ersetzt nur diese Einstellungen
  if (d && d.app === 'fuhrbescheinigung' && d.art === 'firmendaten' && d.einstellungen) {
    if (!confirm(`Firmendaten von ${d.name || 'der Firma'} übernehmen?\n\nFirmenkopf, Logo, Kennzeichen und Fahrzeugart werden ersetzt. Deine Unterschrift und deine Fuhrbescheinigungen bleiben, wie sie sind.`)) return;
    ['firma', 'strasse', 'ort', 'telefon', 'web', 'email', 'logo', 'motorwagen', 'anhaenger', 'fahrzeugart']
      .forEach((k) => { if (k in d.einstellungen) S.einst[k] = d.einstellungen[k]; });
    S.einst.vorbelegungErledigt = true;
    await einstSpeichern(true);
    toast(`Firmendaten von ${d.name || 'der Firma'} übernommen`);
    zeige(S.tab);
    return;
  }
  if (!d || d.app !== 'fuhrbescheinigung' || !Array.isArray(d.dokumente)) { toast('Das ist keine Sicherung dieser App.'); return; }
  if (!confirm(`Sicherung vom ${new Date(d.erstellt).toLocaleString('de-DE')} einspielen?\n\n${d.dokumente.length} Fuhrbescheinigung(en) und ${(d.bilder || []).length} Wiegenote(n). Gleiche Einträge werden ersetzt, alles andere bleibt.`)) return;
  zeigeLaden('Sicherung wird eingespielt …');
  try {
    for (const x of d.dokumente) await DB.put('docs', x);
    for (const b of d.bilder || []) await DB.put('bilder', b);
    versteckeLaden();
    if (d.einstellungen && confirm('Auch die Einstellungen übernehmen (Firmenkopf, Kennzeichen, Unterschrift)?')) {
      S.einst = { ...STANDARD_EINST, ...d.einstellungen };
      await einstSpeichern(true);
    }
    if (S.doc) { S.doc = (await DB.get('docs', S.doc.id)) || S.doc; await ladeBilder(); }
    await ladeVorschlaege();
    toast('Sicherung eingespielt');
    zeige(S.tab);
  } catch (e) { fehler(e); }
}

/* ================= Dateien (Kamera, Fotos, Logo, Sicherung) ================= */
async function bilderHinzufuegen(dateien, fahrtId) {
  if (!S.doc) { toast('Bitte erst eine Fuhrbescheinigung anlegen'); return; }
  zeigeLaden(dateien.length > 1 ? `${dateien.length} Fotos werden verarbeitet …` : 'Foto wird verarbeitet …');
  try {
    for (const datei of dateien) {
      const b = await bildAufbereiten(datei, { max: 2000, scan: S.einst.scanModus, qualitaet: 0.8 });
      const eintrag = { id: uid(), docId: S.doc.id, fahrtId: fahrtId || null, erstellt: Date.now(), buf: b.buf, w: b.w, h: b.h };
      await DB.put('bilder', eintrag);
      S.bilder.push(eintrag);
    }
    S.doc.wiegenoten = S.bilder.length;
    await speichern(true);
    versteckeLaden();
    const nr = fahrtId ? fahrtNummer(fahrtId) : null;
    toast(`${dateien.length > 1 ? `${dateien.length} Wiegenoten` : 'Wiegenote'} als PDF gespeichert${nr ? ` (Fahrt ${nr})` : ''}`);
  } catch (e) { fehler(e); }
  versteckeLaden();
  renderAktuell();
}
/* ================= Vorbelegung (Firmendaten aus vorbelegung.js) ================= */
let VB = null;
function skriptLaden(src) {
  return new Promise((ok, fehl) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = ok;
    s.onerror = () => fehl(new Error(`${src} nicht geladen`));
    document.head.appendChild(s);
  });
}
// Falls das Handy noch eine alte Startseite ohne vorbelegung.js im Speicher hat: selbst nachladen
async function vorbelegungLaden() {
  if (typeof VORBELEGUNG === 'undefined') {
    try { await mitZeitlimit(skriptLaden(`vorbelegung.js?v=${VERSION}`), 4000, 'vorbelegung.js lädt nicht'); } catch (e) { melden(e.message); }
  }
  VB = typeof VORBELEGUNG === 'object' ? VORBELEGUNG : null;
}
const FIRMENFELDER = ['firma', 'strasse', 'ort', 'telefon', 'web', 'email'];
const FAHRZEUGFELDER = ['motorwagen', 'anhaenger', 'fahrzeugart'];
async function vorbelegungLogo() {
  if (!VB || !VB.logo) return null;
  const antwort = await mitZeitlimit(fetch(VB.logo), 5000, 'Logo lädt nicht');
  if (!antwort.ok) throw new Error('Logo nicht gefunden');
  const buf = await antwort.arrayBuffer();
  const info = PDF.jpegInfo(new Uint8Array(buf));
  return { buf, w: info.breite, h: info.hoehe };
}
// Einmalig: leere Felder der Einstellungen aus der Vorbelegung füllen
async function vorbelegungAnwenden() {
  if (!VB || S.einst.vorbelegungErledigt) return;
  [...FIRMENFELDER, ...FAHRZEUGFELDER].forEach((k) => { if (!S.einst[k] && VB[k]) S.einst[k] = VB[k]; });
  if (!S.einst.logo) { try { S.einst.logo = await vorbelegungLogo(); } catch (e) { melden(`Logo: ${e.message}`); } }
  S.einst.vorbelegungErledigt = true;
  await einstSpeichern(true);
}
// Knopf in den Einstellungen: Firmenkopf (und Logo) wieder einsetzen
async function firmendatenEinsetzen() {
  if (!VB) return;
  if (!confirm(`Firmenkopf von ${VB.name} einsetzen?\nFirma, Adresse, Telefon, Internet, E-Mail und Logo werden ersetzt.`)) return;
  FIRMENFELDER.forEach((k) => { S.einst[k] = VB[k] || ''; });
  try { S.einst.logo = await vorbelegungLogo(); } catch (e) { fehler(e); }
  await einstSpeichern(true);
  renderEinstellungen();
  toast(`Firmenkopf von ${VB.name} eingesetzt`);
}

async function logoSetzen(datei) {
  try {
    const b = await bildAufbereiten(datei, { max: 800, scan: false, qualitaet: 0.9 });
    S.einst.logo = b;
    await einstSpeichern(true);
    renderEinstellungen();
  } catch (e) { fehler(e); }
}

/* ================= Start ================= */
function binden() {
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => zeige(b.dataset.tab)));
  const a = $('#ansicht');
  a.addEventListener('click', (e) => {
    const el = e.target.closest('[data-aktion]');
    if (!el || el.disabled) return;
    const f = aktionen[el.dataset.aktion];
    if (!f) return;
    e.preventDefault();
    Promise.resolve().then(() => f(el, e)).catch(fehler);
  });
  a.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.feld && t.type !== 'radio' && t.type !== 'checkbox') feldGeaendert(t, false);
  });
  a.addEventListener('change', (e) => { if (e.target.dataset.feld) feldGeaendert(e.target, true); });

  const dateienAus = (input) => { const f = Array.from(input.files || []); input.value = ''; return f; };
  $('#kamera-eingabe').addEventListener('change', (e) => { const f = dateienAus(e.target); if (f.length) bilderHinzufuegen(f, S.bildFahrt); });
  $('#foto-eingabe').addEventListener('change', (e) => { const f = dateienAus(e.target); if (f.length) bilderHinzufuegen(f, S.bildFahrt); });
  $('#logo-eingabe').addEventListener('change', (e) => { const f = dateienAus(e.target); if (f.length) logoSetzen(f[0]); });
  $('#sicherung-eingabe').addEventListener('change', (e) => { const f = dateienAus(e.target); if (f.length) sicherungEinlesen(f[0]); });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') allesSofortSpeichern();
    else teilAktualisieren();
  });
  window.addEventListener('pagehide', () => { allesSofortSpeichern(); });
  setInterval(() => { const u = $('#uhr'); if (u) u.textContent = `${jetzt()} Uhr`; }, 10000);
  window.addEventListener('error', (e) => { melden(`Fehler: ${e.message}`); fehler(e.error || e.message); });
  window.addEventListener('unhandledrejection', (e) => { melden(`Fehler: ${e.reason && e.reason.message ? e.reason.message : e.reason}`); fehler(e.reason); });
}

function startFehler(e) {
  const text = e && e.message ? e.message : String(e);
  melden(`FEHLER beim Start: ${text}`);
  const a = $('#ansicht');
  if (a) {
    a.innerHTML = `<section class="karte"><h2>Die App startet nicht</h2>
      <p class="hinweis">${esc(text)}</p>
      <p class="hinweis">Bitte einmal neu laden. Hilft das nicht, gib Claude Bescheid – der Mac hat die Meldung mitgeschrieben.</p>
      <button class="riesig" onclick="location.reload()">Neu laden</button></section>`;
  }
}

async function start() {
  melden(`App ${VERSION} startet · ${IST_APP ? 'Home-Bildschirm' : 'Safari'} · ${navigator.userAgent}`);
  // Hat sich das Handy noch eine alte Startseite gemerkt? Dann einmal neu laden.
  if (!document.querySelector('script[src^="app.js?v="]')) {
    let schonVersucht = false;
    try { schonVersucht = sessionStorage.getItem('neuGeladen') === '1'; sessionStorage.setItem('neuGeladen', '1'); } catch (_) { /* egal */ }
    if (!schonVersucht) { melden('Alte Startseite gemerkt – lade neu'); location.reload(); return; }
  }
  const waechter = setTimeout(() => startFehler(new Error(`Der Start hängt beim Schritt „${startSchritt}“.`)), 9000);
  try {
    binden();
    schritt('Speicher öffnen');
    await DB.oeffnen();
    schritt('Einstellungen laden');
    S.einst = { ...STANDARD_EINST, ...((await DB.get('kv', 'einstellungen')) || {}) };
    schritt('Firmendaten');
    await vorbelegungLaden();
    await vorbelegungAnwenden();
    schritt('Fuhrbescheinigung laden');
    const aktId = await DB.get('kv', 'aktuell');
    const doc = aktId ? await DB.get('docs', aktId) : null;
    await oeffneBescheinigung(doc || null);
    await ladeVorschlaege();
    schritt('Anzeigen');
    zeige('aktuell');
    clearTimeout(waechter);
    window.appGestartet = true;
    melden('Start fertig');
  } catch (e) {
    clearTimeout(waechter);
    startFehler(e);
    return;
  }

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const lokal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if ('serviceWorker' in navigator && window.isSecureContext && (!lokal || /[?&]sw\b/.test(location.search))) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Offline-Speicher nicht aktiv', e));
  }
}

start();
