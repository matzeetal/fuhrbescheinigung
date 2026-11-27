'use strict';
/*
 * Sprache: versteht gesprochene oder getippte Sätze wie
 *   „Ladestelle Kieswerk Nord, Baustelle Schulstraße, Transportgut Füllsand, Menge 20 Kubik"
 * und ordnet die Teile den Feldern der Fuhrbescheinigung zu.
 * Regel: Erst den Feldnamen sagen, dann den Inhalt.
 */
const Sprache = (() => {
  const pad2 = (n) => String(n).padStart(2, '0');
  const jetztZeit = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

  // bereich: 'kopf' = Kopf der Bescheinigung, 'fahrt' = eine Zeile der Tabelle
  // ort: merkt sich, ob zuletzt von Ladestelle ('lad') oder Baustelle ('bau') die Rede war
  const FELDER = [
    { ziel: 'ladAn', art: 'zeit', bereich: 'fahrt', ort: 'lad', name: 'Ankunft Ladestelle',
      woerter: ['ankunft ladestelle', 'ladestelle ankunft', 'ankunft an der ladestelle', 'an der ladestelle angekommen', 'an ladestelle angekommen'] },
    { ziel: 'ladAb', art: 'zeit', bereich: 'fahrt', ort: 'lad', name: 'Abfahrt Ladestelle',
      woerter: ['abfahrt ladestelle', 'ladestelle abfahrt', 'abfahrt von der ladestelle', 'ladestelle abgefahren', 'von der ladestelle abgefahren'] },
    { ziel: 'bauAn', art: 'zeit', bereich: 'fahrt', ort: 'bau', name: 'Ankunft Baustelle',
      woerter: ['ankunft baustelle', 'baustelle ankunft', 'ankunft an der baustelle', 'an der baustelle angekommen', 'an baustelle angekommen'] },
    { ziel: 'bauAb', art: 'zeit', bereich: 'fahrt', ort: 'bau', name: 'Abfahrt Baustelle',
      woerter: ['abfahrt baustelle', 'baustelle abfahrt', 'abfahrt von der baustelle', 'baustelle abgefahren', 'von der baustelle abgefahren'] },
    { ziel: 'kontextAn', art: 'kontext', typ: 'An', name: 'Ankunft', woerter: ['ankunft', 'angekommen'] },
    { ziel: 'kontextAb', art: 'kontext', typ: 'Ab', name: 'Abfahrt', woerter: ['abfahrt', 'abgefahren'] },
    { ziel: 'arbeitVon', art: 'zeit', bereich: 'kopf', name: 'Arbeitsbeginn',
      woerter: ['arbeitsbeginn', 'arbeitsanfang', 'arbeitszeit von', 'dienstbeginn', 'schichtbeginn'] },
    { ziel: 'arbeitBis', art: 'zeit', bereich: 'kopf', name: 'Arbeitsende',
      woerter: ['arbeitsende', 'feierabend', 'arbeitszeit bis', 'dienstende', 'schichtende'] },
    { ziel: 'pause', art: 'pause', bereich: 'kopf', name: 'Pause', woerter: ['pause'] },
    { ziel: 'empfaenger', art: 'text', bereich: 'kopf', name: 'Empfänger',
      woerter: ['empfänger', 'empfaenger', 'kunde', 'auftraggeber'] },
    { ziel: 'motorwagen', art: 'kennzeichen', bereich: 'kopf', name: 'Motorwagen',
      woerter: ['motorwagen', 'kennzeichen', 'zugmaschine'] },
    { ziel: 'anhaenger', art: 'kennzeichen', bereich: 'kopf', name: 'Anhänger',
      woerter: ['anhänger', 'anhaenger', 'auflieger'] },
    { ziel: 'baustellenNr', art: 'roh', bereich: 'fahrt', ort: 'bau', name: 'Baustellen-Nr.',
      woerter: ['baustellennummer', 'baustellen nummer', 'baustellen nr', 'baustellennr', 'baustelle nummer', 'baustelle nr'] },
    { ziel: 'baustellenOrt', art: 'text', bereich: 'fahrt', ort: 'bau', name: 'Baustellen-Ort',
      woerter: ['baustellenort', 'baustellen ort', 'baustelle', 'entladestelle', 'abladestelle', 'abladen in', 'abladen bei', 'entladen in', 'entladen bei'] },
    { ziel: 'ladestelle', art: 'text', bereich: 'fahrt', ort: 'lad', name: 'Ladestelle',
      woerter: ['ladestelle', 'beladestelle', 'laden in', 'laden bei', 'geladen in', 'geladen bei', 'beladen in', 'beladen bei'] },
    { ziel: 'transportgut', art: 'text', bereich: 'fahrt', name: 'Transportgut',
      woerter: ['transportgut', 'material', 'ladung'] },
    { ziel: 'lieferscheinNr', art: 'roh', bereich: 'fahrt', name: 'Lieferschein-Nr.',
      woerter: ['lieferscheinnummer', 'lieferschein nummer', 'lieferschein nr', 'lieferscheinnr', 'lieferschein'] },
    { ziel: 'menge', art: 'menge', bereich: 'fahrt', name: 'Menge', woerter: ['menge'] },
    { ziel: 'km', art: 'zahl', bereich: 'fahrt', name: 'km', woerter: ['kilometer'] },
    { ziel: 'bemerkungen', art: 'text', bereich: 'fahrt', name: 'Bemerkungen', woerter: ['bemerkungen', 'bemerkung', 'notiz'] },
  ];
  const FELD = Object.fromEntries(FELDER.map((f) => [f.ziel, f]));

  const normal = (s) => s.toLowerCase().replace(/[\s-]+/g, ' ').trim();
  const NACH_WORT = new Map();
  FELDER.forEach((f) => f.woerter.forEach((w) => NACH_WORT.set(normal(w), f)));
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ALLE = [...NACH_WORT.keys()].sort((a, b) => b.length - a.length);
  const MUSTER = new RegExp(
    `(^|[^\\p{L}\\p{N}])(${ALLE.map((w) => escRe(w).replace(/ /g, '[\\s\\-]+')).join('|')})(?=$|[^\\p{L}\\p{N}])`,
    'giu'
  );

  /* ---- Zahlwörter ---- */
  const EINER = { null: 0, eins: 1, ein: 1, eine: 1, einen: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9 };
  const ZEHNER = { zehn: 10, elf: 11, 'zwölf': 12, zwoelf: 12, dreizehn: 13, vierzehn: 14, 'fünfzehn': 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19 };
  const ZIG = { zwanzig: 20, 'dreißig': 30, dreissig: 30, vierzig: 40, 'fünfzig': 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90 };
  function wortZahl(w) {
    if (w in EINER) return EINER[w];
    if (w in ZEHNER) return ZEHNER[w];
    if (w in ZIG) return ZIG[w];
    const m = w.match(/^(ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun)und(zwanzig|dreißig|dreissig|vierzig|fünfzig|sechzig|siebzig|achtzig|neunzig)$/);
    if (m) return EINER[m[1]] + ZIG[m[2]];
    if (w === 'hundert' || w === 'einhundert') return 100;
    return null;
  }
  function zahlwoerter(text) {
    return String(text).replace(/\p{L}+/gu, (w) => {
      const n = wortZahl(w.toLowerCase());
      return n == null ? w : String(n);
    });
  }

  /* ---- Uhrzeiten ---- */
  function hm(h, m) {
    h = Number(h); m = Number(m);
    if (!(h >= 0 && h <= 24 && m >= 0 && m <= 59)) return null;
    if (h === 24) h = 0;
    return `${pad2(h)}:${pad2(m)}`;
  }
  function zeitAus(text) {
    let t = zahlwoerter(String(text).toLowerCase()).replace(/\s+/g, ' ').trim();
    t = t.replace(/^(um|gegen|ca\.?|circa|etwa|so um)\s+/, '');
    if (/^(jetzt|gerade|eben|sofort)\b/.test(t)) return jetztZeit();
    let m = t.match(/(\d{1,2})\s*[:.]\s*(\d{2})/);
    if (m) return hm(m[1], m[2]);
    m = t.match(/(\d{1,2})\s*uhr\s*(\d{1,2})?/);
    if (m) return hm(m[1], m[2] || 0);
    m = t.match(/^(\d{3,4})(?!\d)/);
    if (m) { const s = m[1].padStart(4, '0'); return hm(s.slice(0, 2), s.slice(2)); }
    m = t.match(/^(\d{1,2})(?!\d)/);
    if (m) return hm(m[1], 0);
    return null;
  }

  function pauseAus(wert) {
    const t = zahlwoerter(String(wert).toLowerCase());
    if (/\bbis\b/.test(t)) {
      const [a, b] = t.split(/\bbis\b/);
      const von = zeitAus(a.replace(/^\s*von\s*/, '')), bis = zeitAus(b || '');
      if (von || bis) return { von, bis };
    }
    if (/halbe?n?\s*stunde/.test(t)) return { minuten: 30 };
    if (/dreiviertel/.test(t)) return { minuten: 45 };
    if (/viertel/.test(t)) return { minuten: 15 };
    let m = t.match(/(\d+(?:[.,]\d+)?)\s*(stunden|stunde|std|h)(?![a-zäöüß])/);
    if (m) return { minuten: Math.round(parseFloat(m[1].replace(',', '.')) * 60) };
    m = t.match(/(\d+)/);
    if (m) return { minuten: Number(m[1]) };
    return null;
  }

  /* ---- Menge, Text ---- */
  function mengeNorm(wert) {
    let t = zahlwoerter(wert);
    t = t.replace(/(\d)\s*[.,]\s*(\d)/g, '$1,$2');
    t = t.replace(/(kubikmeter|kubik|cbm|m3)(?![\p{L}\p{N}])/giu, 'm³');
    t = t.replace(/(^|[^\p{L}])(tonnen|tonne|to)(?!\p{L})/giu, '$1t');
    t = t.replace(/(\d)\s*(m³|t)(?!\p{L})/gu, '$1 $2');
    return t.replace(/\s+/g, ' ').trim();
  }
  function saeubern(w) {
    let t = String(w).replace(/\s+/g, ' ');
    t = t.replace(/^[\s,.;:!?=–—-]+/, '').replace(/[\s,.;:!?=–—-]+$/, '');
    t = t.replace(/^(ist|sind|war|waren|lautet|heißt|heisst|gleich)\s+/i, '');
    return t.trim();
  }
  const gross = (w) => (w ? w.charAt(0).toLocaleUpperCase('de-DE') + w.slice(1) : w);

  // „20 Kubik" ohne Feldnamen wird zu „Menge 20 Kubik", „35 km" zu „Kilometer 35".
  // Alles hinter „Bemerkung" bleibt unverändert.
  function vorbereiten(text) {
    const bm = text.search(/(^|[^\p{L}])(bemerkungen|bemerkung|notiz)(?=$|[^\p{L}])/iu);
    let vorne = bm >= 0 ? text.slice(0, bm) : text;
    const hinten = bm >= 0 ? text.slice(bm) : '';
    // „zwölf Tonnen" → „12 Tonnen"
    vorne = vorne.replace(/(\p{L}+)(\s*)(kubikmeter|kubik|cbm|tonnen|tonne|kilometer)(?=$|[^\p{L}\p{N}])/giu, (alles, w, sp, einheit) => {
      const n = wortZahl(w.toLowerCase());
      return n == null ? alles : `${n}${sp}${einheit}`;
    });
    vorne = vorne.replace(/(\d+(?:[.,]\d+)?)\s*(kubikmeter|kubik|cbm|m³|m3|tonnen|tonne)(?=$|[^\p{L}\p{N}])/giu, ' Menge $1 $2 ');
    vorne = vorne.replace(/(\d+(?:[.,]\d+)?)\s*(kilometer|km)(?=$|[^\p{L}\p{N}])/giu, ' Kilometer $1 ');
    return vorne + hinten;
  }

  /**
   * Wertet einen Satz aus.
   * Ergebnis: { kopf: {...}, fahrt: {...}, pause: {minuten}|{von,bis}|null, liste: [[Feldname, Wert]], rest: 'nicht Erkanntes' }
   */
  function auswerten(eingabe) {
    const text = vorbereiten(String(eingabe || ''));
    const erg = { kopf: {}, fahrt: {}, pause: null, liste: [], rest: '' };
    const treffer = [];
    MUSTER.lastIndex = 0;
    let m;
    while ((m = MUSTER.exec(text)) !== null) {
      const start = m.index + m[1].length;
      treffer.push({ start, ende: start + m[2].length, feld: NACH_WORT.get(normal(m[2])) });
    }
    // Nach „Bemerkung" gehört alles Weitere zur Bemerkung.
    const bi = treffer.findIndex((t) => t.feld.ziel === 'bemerkungen');
    if (bi >= 0) treffer.length = bi + 1;

    const rest = [];
    const vorne = saeubern(text.slice(0, treffer.length ? treffer[0].start : text.length));
    if (vorne) rest.push(vorne);

    const setze = (f, wert) => {
      (f.bereich === 'kopf' ? erg.kopf : erg.fahrt)[f.ziel] = wert;
      erg.liste.push([f.name, wert]);
    };

    let ort = null;
    treffer.forEach((t, i) => {
      const bis = i + 1 < treffer.length ? treffer[i + 1].start : text.length;
      const wert = saeubern(text.slice(t.ende, bis));
      let f = t.feld;
      if (f.art === 'kontext') {
        if (!ort) { const ganz = saeubern(text.slice(t.start, bis)); if (ganz) rest.push(ganz); return; }
        f = FELD[ort + f.typ]; // z. B. 'bau' + 'An' = bauAn
      }
      if (f.ort) ort = f.ort;
      if (!wert && f.art !== 'zeit') return;
      switch (f.art) {
        case 'zeit': {
          const z = wert ? zeitAus(wert) : jetztZeit();
          if (!z) { rest.push(`${f.name} ${wert}`); return; }
          setze(f, z);
          break;
        }
        case 'pause': {
          const p = pauseAus(wert);
          if (!p) { rest.push(`Pause ${wert}`); return; }
          erg.pause = p;
          erg.liste.push(['Pause', p.minuten != null ? `${p.minuten} min` : `${p.von || '?'} bis ${p.bis || '?'}`]);
          break;
        }
        case 'menge': {
          const mg = mengeNorm(wert);
          const teil = mg.match(/^(\d+(?:,\d+)?\s*(?:m³|t))\s+(.+)$/u); // „20 m³ Füllsand": Rest nicht in die Menge
          if (teil) { setze(f, teil[1]); rest.push(teil[2]); } else setze(f, mg);
          break;
        }
        case 'zahl': {
          const z = zahlwoerter(wert).match(/\d+(?:[.,]\d+)?/);
          if (!z) { rest.push(`${f.name} ${wert}`); return; }
          setze(f, z[0].replace('.', ','));
          break;
        }
        case 'kennzeichen': setze(f, wert.toUpperCase()); break;
        case 'roh': setze(f, wert); break;
        default: setze(f, gross(wert));
      }
    });
    erg.rest = rest.join(' ').replace(/\s+/g, ' ').trim();
    return erg;
  }

  return { auswerten, zeitAus, mengeNorm };
})();
