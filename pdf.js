'use strict';
/*
 * PDF: erzeugt die Fuhrbescheinigung als PDF – ohne fremde Bibliotheken, damit alles offline läuft.
 * Kann Text (Helvetica, Courier), Linien, Kästchen und JPEG-Bilder (Wiegenoten, Unterschriften, Logo).
 * Maße im Code in Millimetern, Ursprung oben links.
 */
const PDF = (() => {
  const PT = 72 / 25.4; // 1 mm in PDF-Punkten
  const zahl = (n) => { const r = Math.round(n * 100) / 100; return Object.is(r, -0) ? '0' : String(r); };
  const pad2 = (n) => String(n).padStart(2, '0');

  // Zeichen außerhalb von Latin-1, die WinAnsi trotzdem kennt
  const WIN = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88,
    0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93,
    0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
    0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };

  function pdfText(str) {
    let out = '';
    for (const ch of String(str)) {
      const c = ch.codePointAt(0);
      let b;
      if (c >= 0x20 && c < 0x7F) b = c;
      else if (c >= 0xA0 && c <= 0xFF) b = c;
      else if (WIN[c]) b = WIN[c];
      else if (c === 0x09 || c === 0x0A || c === 0x0D || c === 0x2009 || c === 0x202F) b = 0x20;
      else b = 0x3F; // „?" für Zeichen, die die Standardschrift nicht hat
      if (b === 0x28 || b === 0x29 || b === 0x5C) out += '\\';
      out += String.fromCharCode(b);
    }
    return out;
  }
  function bytesAus(str) {
    const a = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) a[i] = str.charCodeAt(i) & 0xFF;
    return a;
  }

  // Textbreite in mm (Helvetica hat praktisch dieselben Maße wie Arial)
  let messCtx = null;
  function breite(text, groesse, art = 'normal') {
    text = String(text ?? '');
    if (art === 'mono') return (text.length * 0.6 * groesse) / PT;
    if (!messCtx) messCtx = document.createElement('canvas').getContext('2d');
    messCtx.font = `${art === 'fett' ? 'bold ' : ''}100px Helvetica, Arial, sans-serif`;
    return (messCtx.measureText(text).width * groesse) / 100 / PT;
  }
  function kuerzen(text, maxB, groesse, art) {
    text = String(text ?? '');
    if (breite(text, groesse, art) <= maxB) return text;
    let t = text;
    while (t.length > 1 && breite(t + '…', groesse, art) > maxB) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  }
  function umbrechen(text, maxB, groesse, art) {
    const woerter = String(text ?? '').split(/\s+/).filter(Boolean);
    const zeilen = [];
    let z = '';
    for (const w of woerter) {
      const t = z ? `${z} ${w}` : w;
      if (!z || breite(t, groesse, art) <= maxB) z = t;
      else { zeilen.push(z); z = w; }
    }
    if (z) zeilen.push(z);
    return zeilen;
  }

  // Größe und Farbkanäle aus einem JPEG lesen
  function jpegInfo(bytes) {
    if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) throw new Error('Bild ist kein JPEG');
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xFF) { i++; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xFF) { i++; continue; }
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) { i += 2; continue; }
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
        return { hoehe: (bytes[i + 5] << 8) | bytes[i + 6], breite: (bytes[i + 7] << 8) | bytes[i + 8], komponenten: bytes[i + 9] };
      }
      i += 2 + len;
    }
    throw new Error('Bildgröße nicht lesbar');
  }

  class Dokument {
    constructor(titel) { this.titel = titel || ''; this.seiten = []; this.bilder = []; this.bildMap = new Map(); }
    neueSeite(b, h) { this.s = { b, h, ops: [] }; this.seiten.push(this.s); }
    X(x) { return zahl(x * PT); }
    Y(y) { return zahl((this.s.h - y) * PT); }
    linie(x1, y1, x2, y2, staerke = 0.5, grau = 0) {
      this.s.ops.push(`${zahl(grau)} G ${zahl(staerke)} w ${this.X(x1)} ${this.Y(y1)} m ${this.X(x2)} ${this.Y(y2)} l S`);
    }
    rechteck(x, y, b, h, staerke = 0.5) {
      this.s.ops.push(`0 G ${zahl(staerke)} w ${this.X(x)} ${this.Y(y + h)} ${zahl(b * PT)} ${zahl(h * PT)} re S`);
    }
    text(t, x, y, o = {}) {
      t = String(t ?? '');
      if (!t) return;
      const g = o.groesse || 9;
      const art = o.art || 'normal';
      let xx = x;
      if (o.ausrichtung === 'rechts') xx = x - breite(t, g, art);
      else if (o.ausrichtung === 'mitte') xx = x - breite(t, g, art) / 2;
      const font = art === 'fett' ? 'F2' : art === 'mono' ? 'F3' : 'F1';
      this.s.ops.push(`BT ${zahl(o.grau || 0)} g /${font} ${zahl(g)} Tf ${this.X(xx)} ${this.Y(y)} Td (${pdfText(t)}) Tj ET`);
    }
    bild(buf, x, y, b, h) {
      let e = this.bildMap.get(buf);
      if (!e) {
        const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        e = { name: `Im${this.bilder.length + 1}`, bytes, ...jpegInfo(bytes) };
        this.bilder.push(e);
        this.bildMap.set(buf, e);
      }
      this.s.ops.push(`q ${zahl(b * PT)} 0 0 ${zahl(h * PT)} ${this.X(x)} ${this.Y(y + h)} cm /${e.name} Do Q`);
    }

    speichern() {
      const objekte = [];
      const neu = () => { objekte.push(null); return objekte.length; };
      const setze = (nr, ...teile) => { objekte[nr - 1] = teile; };
      const katalog = neu(), wurzel = neu(), f1 = neu(), f2 = neu(), f3 = neu(), info = neu();
      const bildNr = this.bilder.map(() => neu());
      const seitenNr = this.seiten.map(() => ({ seite: neu(), inhalt: neu() }));

      setze(katalog, `<< /Type /Catalog /Pages ${wurzel} 0 R >>`);
      setze(wurzel, `<< /Type /Pages /Kids [${seitenNr.map((s) => `${s.seite} 0 R`).join(' ')}] /Count ${seitenNr.length} >>`);
      setze(f1, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
      setze(f2, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
      setze(f3, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
      const d = new Date();
      const datum = `D:${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
      setze(info, `<< /Title (${pdfText(this.titel)}) /Producer (Fuhrbescheinigung-App) /CreationDate (${datum}) >>`);

      this.bilder.forEach((b, i) => {
        const farbe = b.komponenten === 1 ? '/DeviceGray' : b.komponenten === 4 ? '/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]' : '/DeviceRGB';
        setze(bildNr[i],
          `<< /Type /XObject /Subtype /Image /Width ${b.breite} /Height ${b.hoehe} /ColorSpace ${farbe} /BitsPerComponent 8 /Filter /DCTDecode /Length ${b.bytes.length} >>\nstream\n`,
          b.bytes, '\nendstream');
      });
      const xobj = this.bilder.length ? ` /XObject << ${this.bilder.map((b, i) => `/${b.name} ${bildNr[i]} 0 R`).join(' ')} >>` : '';
      this.seiten.forEach((s, i) => {
        const inhalt = bytesAus(s.ops.join('\n'));
        setze(seitenNr[i].seite,
          `<< /Type /Page /Parent ${wurzel} 0 R /MediaBox [0 0 ${zahl(s.b * PT)} ${zahl(s.h * PT)}] ` +
          `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >>${xobj} >> /Contents ${seitenNr[i].inhalt} 0 R >>`);
        setze(seitenNr[i].inhalt, `<< /Length ${inhalt.length} >>\nstream\n`, inhalt, '\nendstream');
      });

      const teile = [];
      let laenge = 0;
      const add = (x) => { const a = typeof x === 'string' ? bytesAus(x) : x; teile.push(a); laenge += a.length; };
      const offsets = [];
      add('%PDF-1.4\n%âãÏÓ\n');
      objekte.forEach((obj, i) => {
        offsets.push(laenge);
        add(`${i + 1} 0 obj\n`);
        obj.forEach(add);
        add('\nendobj\n');
      });
      const xref = laenge;
      add(`xref\n0 ${objekte.length + 1}\n0000000000 65535 f \n`);
      offsets.forEach((o) => add(`${String(o).padStart(10, '0')} 00000 n \n`));
      add(`trailer\n<< /Size ${objekte.length + 1} /Root ${katalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

      const out = new Uint8Array(laenge);
      let p = 0;
      teile.forEach((a) => { out.set(a, p); p += a.length; });
      return out;
    }
  }

  /* ---------- Layout der Fuhrbescheinigung (A4 quer, wie der Papierblock) ---------- */
  const SPALTEN = [
    { key: 'baustellenNr', kopf: ['Baustellen-', 'Nr.'], b: 18 },
    { key: 'baustellenOrt', kopf: ['Baustellen-Ort'], b: 40 },
    { key: 'ladestelle', kopf: ['Ladestelle'], b: 36 },
    { key: 'transportgut', kopf: ['Transportgut'], b: 24 },
    { key: 'lieferscheinNr', kopf: ['Lieferschein-Nr.'], b: 25 },
    { key: 'menge', kopf: ['Menge', 'm³/t'], b: 18 },
    { key: 'ladAn', kopf: ['Ankunft'], b: 15, gruppe: 'Ladestelle', mitte: true },
    { key: 'ladAb', kopf: ['Abfahrt'], b: 15, gruppe: 'Ladestelle', mitte: true },
    { key: 'bauAn', kopf: ['Ankunft'], b: 15, gruppe: 'Baustelle', mitte: true },
    { key: 'bauAb', kopf: ['Abfahrt'], b: 15, gruppe: 'Baustelle', mitte: true },
    { key: 'km', kopf: ['km'], b: 12, mitte: true },
    { key: 'bemerkungen', kopf: ['Bemerkungen'], b: 44 },
  ];
  const ZEILEN_PRO_BLATT = 16;
  const ARTEN = [['3-Achser-Thermo', '4-Achser-Thermo', 'Sattel-Thermo'], ['3-Achser', '4-Achser', 'Zug / Sattel']];

  function zelle(dok, text, x, y, b, h, o = {}) {
    text = String(text ?? '').trim();
    if (!text) return;
    const rand = 1.2, maxB = b - 2 * rand, mitte = y + h / 2;
    const g1 = o.groesse || 8.5;
    const xPos = o.mitte ? x + b / 2 : x + rand;
    const ausr = o.mitte ? 'mitte' : 'links';
    if (breite(text, g1) <= maxB) { dok.text(text, xPos, mitte + g1 * 0.127, { groesse: g1, ausrichtung: ausr }); return; }
    const g2 = 6.5;
    let zeilen = umbrechen(text, maxB, g2);
    if (zeilen.length > 2) zeilen = [zeilen[0], zeilen.slice(1).join(' ')];
    zeilen = zeilen.map((z) => kuerzen(z, maxB, g2));
    if (zeilen.length === 1) { dok.text(zeilen[0], xPos, mitte + g2 * 0.127, { groesse: g2, ausrichtung: ausr }); return; }
    dok.text(zeilen[0], xPos, mitte - 0.5, { groesse: g2, ausrichtung: ausr });
    dok.text(zeilen[1], xPos, mitte + 2.15, { groesse: g2, ausrichtung: ausr });
  }

  function formularSeite(dok, d, fahrten, blatt, blaetter) {
    dok.neueSeite(297, 210);
    const L = 10, R = 287;

    // Empfänger
    dok.text('Empfänger:', L, 11.5, { groesse: 10, art: 'fett' });
    const empf = umbrechen(d.empfaenger || '', 98, 12);
    if (empf[0]) dok.text(kuerzen(empf[0], 98, 12), L + 1, 18.8, { groesse: 12 });
    if (empf.length > 1) dok.text(kuerzen(empf.slice(1).join(' '), 98, 12), L + 1, 28.8, { groesse: 12 });
    dok.linie(L, 20, 110, 20, 0.5);
    dok.linie(L, 30, 110, 30, 0.5);

    // Nummer oben rechts
    dok.rechteck(249, 6.5, 38, 9.5, 0.6);
    dok.text(d.nr || '', 268, 13.6, { groesse: 14, art: 'mono', ausrichtung: 'mitte' });

    // Firmenkopf
    const fi = d.firma || {};
    [fi.name, fi.strasse, fi.ort].filter(Boolean)
      .forEach((t, i) => dok.text(kuerzen(t, 47, 10), 140, 26.5 + i * 5.3, { groesse: 10 }));
    [fi.telefon && `Büro: ${fi.telefon}`, fi.web && `Web: ${fi.web}`, fi.email && `E-Mail: ${fi.email}`].filter(Boolean)
      .forEach((t, i) => dok.text(kuerzen(t, d.logo ? 41 : 96, 10), 189, 26.5 + i * 5.3, { groesse: 10 }));
    if (d.logo) {
      const bb = 54, bh = 21, by = 17;
      const s = Math.min(bb / d.logo.w, bh / d.logo.h);
      const w = d.logo.w * s, h = d.logo.h * s;
      dok.bild(d.logo.buf, R - w, by + (bh - h) / 2, w, h);
    }
    dok.linie(L, 41, R, 41, 0.4);

    // Titel
    dok.text('Fuhrbescheinigung', L, 49, { groesse: 20, art: 'fett' });

    // Kennzeichen
    dok.rechteck(L, 51, 100, 11.5, 0.6);
    dok.linie(60, 51, 60, 62.5, 0.6);
    dok.text('Motorwagen / Kennzeichen', L + 1.5, 54, { groesse: 7 });
    dok.text('Anhänger / Kennzeichen', 61.5, 54, { groesse: 7 });
    dok.text(kuerzen(d.motorwagen, 46, 13), L + 2.5, 60.6, { groesse: 13 });
    dok.text(kuerzen(d.anhaenger, 46, 13), 62.5, 60.6, { groesse: 13 });

    // Fahrzeugart
    ARTEN.forEach((reihe, r) => reihe.forEach((art, c) => {
      const x = 114 + c * 28.6, y = 51.6 + r * 6.2;
      dok.rechteck(x, y, 3.4, 3.4, 0.5);
      if (d.fahrzeugart === art) {
        dok.linie(x + 0.6, y + 0.6, x + 2.8, y + 2.8, 0.9);
        dok.linie(x + 2.8, y + 0.6, x + 0.6, y + 2.8, 0.9);
      }
      dok.text(art, x + 4.6, y + 2.8, { groesse: 8 });
    }));

    // Arbeitszeit, Pausen, Datum, Stunden
    const feld = (x1, x2, y, wert) => {
      dok.linie(x1, y + 0.8, x2, y + 0.8, 0.4);
      if (wert) dok.text(kuerzen(wert, x2 - x1 - 1, 10), (x1 + x2) / 2, y, { groesse: 10, ausrichtung: 'mitte' });
    };
    const zeile = (label, y, von, bis) => {
      dok.text(label, 213, y, { groesse: 8, ausrichtung: 'rechts' });
      feld(214, 229, y, von);
      dok.text('bis:', 231, y, { groesse: 8 });
      feld(236, 250, y, bis);
    };
    const p = d.pausen || [];
    zeile('Arbeitszeit von:', 47.5, d.arbeitVon, d.arbeitBis);
    zeile('Pause von:', 54.5, ...(p[0] || ['', '']));
    zeile('Pause von:', 60.5, ...(p[1] || ['', '']));
    dok.text('Datum:', 263, 54.5, { groesse: 8, ausrichtung: 'rechts' });
    feld(264, R, 54.5, d.datum);
    dok.text('Stunden:', 263, 60.5, { groesse: 8, ausrichtung: 'rechts' });
    feld(264, R, 60.5, d.stunden);

    // Tabelle
    const T = 64, KH = 9, ZH = 6.625;
    const xs = [];
    SPALTEN.reduce((x, s) => { xs.push(x); return x + s.b; }, L);
    const unten = T + KH + ZEILEN_PRO_BLATT * ZH;
    dok.linie(L, T, R, T, 0.6);
    SPALTEN.forEach((s, i) => {
      if (s.gruppe) dok.text(s.kopf[0], xs[i] + s.b / 2, T + 7.7, { groesse: 7, art: 'fett', ausrichtung: 'mitte' });
      else s.kopf.forEach((k, j) => dok.text(k, xs[i] + 1.2, T + 3.4 + j * 3.2, { groesse: 7, art: 'fett' }));
    });
    ['Ladestelle', 'Baustelle'].forEach((g) => {
      const i = SPALTEN.findIndex((s) => s.gruppe === g);
      const b = SPALTEN[i].b + SPALTEN[i + 1].b;
      dok.text(g, xs[i] + b / 2, T + 3.4, { groesse: 7, art: 'fett', ausrichtung: 'mitte' });
      dok.linie(xs[i], T + 4.6, xs[i] + b, T + 4.6, 0.4);
    });
    dok.linie(L, T + KH, R, T + KH, 0.6);
    for (let r = 0; r < ZEILEN_PRO_BLATT; r++) {
      const y = T + KH + r * ZH;
      const f = fahrten[r];
      if (f) SPALTEN.forEach((s, i) => zelle(dok, f[s.key], xs[i], y, s.b, ZH, { mitte: s.mitte, groesse: s.gruppe ? 9 : 8.5 }));
      dok.linie(L, y + ZH, R, y + ZH, 0.3, 0.25);
    }
    SPALTEN.forEach((s, i) => {
      if (i === 0) return;
      const innen = s.gruppe && SPALTEN[i - 1].gruppe === s.gruppe;
      dok.linie(xs[i], innen ? T + 4.6 : T, xs[i], unten, 0.4);
    });

    // Unterschriften
    dok.text('Die richtige Übernahme der obigen Ware bestätigt:', L, 185.5, { groesse: 9, art: 'fett' });
    const unterschrift = (u, x) => {
      if (!u) return;
      const s = Math.min(70 / u.w, 12.5 / u.h);
      const w = u.w * s, h = u.h * s;
      dok.bild(u.buf, x + 3, 200 - h, w, h);
    };
    unterschrift(d.unterschriftFahrer, L);
    unterschrift(d.unterschriftKunde, 150);
    dok.linie(L, 200.5, 95, 200.5, 0.5);
    dok.linie(150, 200.5, 235, 200.5, 0.5);
    dok.text('Unterschrift des Fahrers', L, 204, { groesse: 7.5 });
    dok.text('Unterschrift des Kunden', 150, 204, { groesse: 7.5 });

    const e = d.erstellt || new Date();
    const anz = (d.wiegenoten || []).length;
    const notiz = [
      blaetter > 1 ? `Blatt ${blatt} von ${blaetter}` : '',
      anz ? `Anlage: ${anz} ${anz === 1 ? 'Wiegenote' : 'Wiegenoten'}` : '',
      `erstellt ${pad2(e.getDate())}.${pad2(e.getMonth() + 1)}.${e.getFullYear()} ${pad2(e.getHours())}:${pad2(e.getMinutes())}`,
    ].filter(Boolean).join(' · ');
    dok.text(notiz, R, 204, { groesse: 6.5, grau: 0.4, ausrichtung: 'rechts' });
  }

  function wiegenoteSeite(dok, w) {
    const info = jpegInfo(new Uint8Array(w.buf));
    const quer = info.breite > info.hoehe;
    const B = quer ? 297 : 210, H = quer ? 210 : 297;
    dok.neueSeite(B, H);
    dok.text(kuerzen(w.text, B - 20, 9, 'fett'), 10, 10, { groesse: 9, art: 'fett' });
    const bx = 10, by = 14, bb = B - 20, bh = H - 22;
    const s = Math.min(bb / info.breite, bh / info.hoehe);
    const iw = info.breite * s, ih = info.hoehe * s;
    dok.bild(w.buf, bx + (bb - iw) / 2, by, iw, ih);
  }

  /** Erzeugt das PDF (Uint8Array). daten: siehe druckdaten() in app.js */
  function fuhrbescheinigung(d, opt = {}) {
    const dok = new Dokument(`${opt.nurWiegenoten ? 'Wiegenoten zur ' : ''}Fuhrbescheinigung Nr. ${d.nr} vom ${d.datum}`);
    if (!opt.nurWiegenoten) {
      const blaetter = Math.max(1, Math.ceil(d.fahrten.length / ZEILEN_PRO_BLATT));
      for (let b = 0; b < blaetter; b++) {
        formularSeite(dok, d, d.fahrten.slice(b * ZEILEN_PRO_BLATT, (b + 1) * ZEILEN_PRO_BLATT), b + 1, blaetter);
      }
    }
    (d.wiegenoten || []).forEach((w) => wiegenoteSeite(dok, w));
    return dok.speichern();
  }

  return { fuhrbescheinigung, Dokument, jpegInfo };
})();
