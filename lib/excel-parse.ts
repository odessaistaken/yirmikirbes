/**
 * Excel sayfası ayrıştırma — saf (yan etkisiz) yardımcılar.
 *
 * Gerçek ürün listeleri düz bir tablo değildir:
 *  - Aynı sayfada yan yana iki (veya daha fazla) tablo olabilir.
 *  - Bir tablonun altında yeni başlık satırıyla ikinci bir tablo başlayabilir.
 *  - Tablolar arasında birleştirilmiş hücrelerde bölüm başlıkları bulunur
 *    ("FİLTRE KAHVE", "DA VİNCİ PÜRELER" gibi).
 *  - Hiç başlık satırı olmayan listeler olabilir (MONTE CRİSTO).
 *
 * Bu modül sayfayı mutlak hücre koordinatlarıyla (A1 = 0,0) okur, her tabloyu
 * ayrı ayrı bulur ve ürünleri dosyadaki okuma sırasıyla (önce üstteki tablo
 * bandı, aynı banttaki tablolar soldan sağa, her tabloda yukarıdan aşağı)
 * tek bir listeye dizer. Hiçbir hücre sessizce atılmaz: hiçbir tabloya
 * yerleşmeyen dolu hücreler `unassigned` olarak raporlanır.
 */

import * as XLSX from "xlsx";

// ── Temel türler ───────────────────────────────────────────────────────────────

export type CellValue = string | number | boolean;

export interface CellRange {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

export interface SheetGrid {
  /** Mutlak koordinatlı hücre değerleri; boş hücre = "" */
  cells: CellValue[][];
  merges: CellRange[];
}

export interface ParsedRow {
  /** Satırın Excel'deki 0 tabanlı mutlak satır numarası */
  sourceRow: number;
  /** Satırın ait olduğu tablonun sütun aralığı (resim eşleştirmesi için) */
  colStart: number;
  colEnd: number;
  data: Record<string, CellValue>;
}

export interface ParsedTableInfo {
  headerRow: number | null;
  colStart: number;
  colEnd: number;
  section: string;
  rowCount: number;
}

export interface ParsedSheet {
  columns: string[];
  rows: ParsedRow[];
  tables: ParsedTableInfo[];
  /** Dipnot satırları (***, Not:, Uyarı: ...) — ürün olarak alınmaz */
  notes: string[];
  /** Hiçbir tabloya yerleşmeyen dolu hücreler (A1 adresi → değer) */
  unassigned: { ref: string; value: CellValue }[];
}

export const SECTION_COLUMN = "Bölüm";
export const NAME_COLUMN = "ÜRÜN ADI";

// ── Metin yardımcıları ─────────────────────────────────────────────────────────

/** Türkçe kurallarına uygun küçük harf (İ→i, I→ı) + boşluk sadeleştirme. */
export function trLower(s: string): string {
  return s.toLocaleLowerCase("tr").replace(/\s+/g, " ").trim();
}

/** Sütun adlarını birleştirmek için anahtar (büyük/küçük harf ve boşluk farkı yok). */
export function headerKey(s: string): string {
  return trLower(s);
}

export const HEADER_KEYWORDS = [
  "ürün", "urun", "adı", "adi", "fiyat", "kdv", "miktar",
  "koli", "kutu", "dilim", "gramaj", "kod", "barkod", "stok",
  "kategori", "açıklama", "aciklama", "detay", "no", "tutar", "birim",
  "name", "price", "sku", "category", "code", "desc", "şurup", "surup", "sos", "püre", "pure",
  "hazırlanış", "adet", "gr", "kg", "lt", "ml", "cinsi", "oran", "içi", "isim", "ad", "sıra",
  "görsel", "resim", "marka", "grup", "açıklaması", "boyut", "ebat", "renk", "model",
];

const NOTE_PREFIXES = ["***", "not:", "not :", "uyarı:", "uyari:", "açıklama:", "aciklama:"];

function isNoteText(s: string): boolean {
  const l = trLower(s);
  return NOTE_PREFIXES.some((p) => l.startsWith(p));
}

function isNumeric(v: CellValue): boolean {
  if (typeof v === "number") return true;
  if (typeof v !== "string") return false;
  const s = v.trim();
  return s !== "" && !isNaN(Number(s));
}

function isEmpty(v: CellValue | undefined): boolean {
  return v === undefined || v === "" || (typeof v === "string" && v.trim() === "");
}

/** Hücre metni başlık anahtar kelimesi içeriyor mu? (kelime başı eşleşmesi) */
function matchesKeyword(text: string): boolean {
  const words = trLower(text).split(/[^0-9a-zçğıöşüâîû]+/i).filter(Boolean);
  for (const kw of HEADER_KEYWORDS) {
    for (const w of words) {
      if (kw.length <= 2 ? w === kw : w.startsWith(kw)) return true;
    }
  }
  return false;
}

/** Bir satır parçasının başlık satırı olma olasılığını puanlar (yüksek = daha olası). */
export function scoreHeaderRow(row: unknown[]): number {
  const filled = row.filter((c) => c !== null && c !== undefined && String(c).trim() !== "");
  if (filled.length === 0) return -100;
  if (isNoteText(String(filled[0]))) return -100;

  let score = 0;
  for (const c of filled) {
    const s = String(c).trim();
    if (isNumeric(s)) {
      score -= 8;
      continue;
    }
    score += matchesKeyword(s) ? 10 : 1;
  }
  return score;
}

const NAME_HEADER_KEYS = new Set(
  [
    "ürün adı", "urun adi", "ürünadı", "urunadi", "ürün ismi", "urun ismi", "ürün", "urun",
    "ad", "adı", "adi", "isim", "name", "title", "product", "product name", "ürün açıklaması",
    "malzeme adı", "stok adı", "stok adi",
  ].map(headerKey)
);

// ── Çalışma kitabı → hücre ızgarası ────────────────────────────────────────────

/**
 * SheetJS hücresini kayıpsız bir değere çevirir.
 * - Sayılar sayı olarak kalır (fiyat/KDV hesaplanabilir).
 * - Tarih biçimli sayılar ekranda görünen metne çevrilir (45231 yerine 01.12.2023).
 * - Baştaki sıfırlar biçimle gösteriliyorsa (00123) metin korunur.
 */
export function cellToValue(cell: XLSX.CellObject | undefined): CellValue {
  if (!cell) return "";
  switch (cell.t) {
    case "s":
      return String(cell.v ?? "").trim();
    case "n": {
      const z = typeof cell.z === "string" ? cell.z : "";
      const shown = () => {
        if (cell.w) return cell.w.trim();
        try {
          return XLSX.SSF.format(z, cell.v as number).trim();
        } catch {
          return String(cell.v);
        }
      };
      if (z && z !== "General" && XLSX.SSF.is_date(z)) return formatExcelDate(cell.v as number, z) ?? shown();
      if (z && /^0{2,}$/.test(z.trim())) return shown();
      return typeof cell.v === "number" ? cell.v : Number(cell.v);
    }
    case "b":
      return Boolean(cell.v);
    case "d":
      if (cell.w) return cell.w.trim();
      return cell.v instanceof Date ? cell.v.toISOString().slice(0, 10) : String(cell.v ?? "");
    case "e":
      return (cell.w ?? "").trim();
    case "z":
      return "";
    default:
      return cell.v === undefined || cell.v === null ? "" : String(cell.v).trim();
  }
}

/** Excel tarih seri numarasını Türkçe biçimde yazar (15.03.2023, gerekirse 14:30). */
function formatExcelDate(serial: number, z: string): string | null {
  if (typeof serial !== "number" || !isFinite(serial)) return null;
  const d = XLSX.SSF.parse_date_code(serial);
  if (!d) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  const hasDate = /[dy]/i.test(z.replace(/\[[^\]]*\]/g, "")) || serial >= 1;
  const hasTime = /h|s/i.test(z.replace(/\[[^\]]*\]/g, ""));
  const date = `${p(d.d)}.${p(d.m)}.${d.y}`;
  const time = `${p(d.H)}:${p(d.M)}`;
  if (hasDate && hasTime) return `${date} ${time}`;
  if (hasTime) return time;
  return date;
}

/**
 * Sayfayı A1'den başlayan mutlak koordinatlı ızgaraya çevirir.
 * `blankCells` içindeki adresler (hücre içi resimler gibi) boş sayılır.
 */
export function sheetToGrid(ws: XLSX.WorkSheet, blankCells?: Set<string>): SheetGrid {
  let maxR = -1;
  let maxC = -1;
  const entries: [number, number, CellValue][] = [];
  for (const key of Object.keys(ws)) {
    if (key[0] === "!") continue;
    const addr = XLSX.utils.decode_cell(key);
    if (addr.r < 0 || addr.c < 0) continue;
    const value = blankCells?.has(key) ? "" : cellToValue(ws[key] as XLSX.CellObject);
    if (isEmpty(value)) continue;
    entries.push([addr.r, addr.c, value]);
    if (addr.r > maxR) maxR = addr.r;
    if (addr.c > maxC) maxC = addr.c;
  }
  const cells: CellValue[][] = [];
  for (let r = 0; r <= maxR; r++) cells.push(new Array(maxC + 1).fill(""));
  for (const [r, c, v] of entries) cells[r][c] = v;
  const merges = ((ws["!merges"] as CellRange[] | undefined) || []).map((m) => ({
    s: { r: m.s.r, c: m.s.c },
    e: { r: m.e.r, c: m.e.c },
  }));
  return { cells, merges };
}

/** Basit bir dizi-dizisinden ızgara üretir (testler ve CSV benzeri girdiler için). */
export function gridFromRows(rows: unknown[][], merges: CellRange[] = []): SheetGrid {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const cells = rows.map((r) => {
    const out: CellValue[] = new Array(width).fill("");
    r.forEach((v, i) => {
      if (v === null || v === undefined) return;
      out[i] = typeof v === "string" ? v.trim() : (v as CellValue);
    });
    return out;
  });
  return { cells, merges };
}

// ── Ana ayrıştırıcı ────────────────────────────────────────────────────────────

interface Segment {
  row: number;
  c0: number;
  c1: number;
}

interface TableDef {
  headerRow: number | null;
  /** Çekirdek sütun aralığı (başlık satırının kapsadığı) */
  c0: number;
  c1: number;
  /** Veri satırları aralığı (dahil) */
  r0: number;
  r1: number;
  /** Tablodaki sütunlar (mutlak sütun no → başlık adı) */
  cols: { c: number; name: string }[];
  section: string;
}

export function parseSheetGrid(grid: SheetGrid): ParsedSheet {
  const { cells, merges } = grid;
  const H = cells.length;
  const W = Math.max(0, ...cells.map((r) => r.length));
  const val = (r: number, c: number): CellValue => (r >= 0 && r < H && c >= 0 ? cells[r][c] ?? "" : "");

  // Birleştirilmiş hücre haritası: (r,c) → kapsayan birleştirme
  const mergeAt = new Map<string, CellRange>();
  for (const m of merges) {
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) mergeAt.set(`${r}_${c}`, m);
    }
  }
  /** Hücre dolu mu (aynı satırda yatay birleştirmeyle kaplanmışsa da dolu sayılır) */
  const filledH = (r: number, c: number): boolean => {
    if (!isEmpty(val(r, c))) return true;
    const m = mergeAt.get(`${r}_${c}`);
    return !!m && m.s.r === r && !isEmpty(val(m.s.r, m.s.c));
  };

  const used = new Set<string>();
  const markUsed = (r: number, c: number) => used.add(`${r}_${c}`);

  // 1) Başlık parçalarını bul
  const nextNonEmptyRowHasNumber = (r: number, c0: number, c1: number): boolean => {
    for (let rr = r + 1; rr < Math.min(H, r + 4); rr++) {
      let any = false;
      for (let c = c0; c <= c1; c++) {
        const v = val(rr, c);
        if (!isEmpty(v)) {
          any = true;
          if (isNumeric(v)) return true;
        }
      }
      if (any) return false;
    }
    return false;
  };

  const segments: Segment[] = [];
  for (let r = 0; r < H; r++) {
    let c = 0;
    while (c < W) {
      if (!filledH(r, c)) {
        c++;
        continue;
      }
      const a = c;
      while (c < W && filledH(r, c)) c++;
      const b = c - 1;
      const texts: CellValue[] = [];
      for (let x = a; x <= b; x++) if (!isEmpty(val(r, x))) texts.push(val(r, x));
      if (texts.length < 2) continue;
      if (texts.some((t) => typeof t !== "string" || isNumeric(t))) continue;
      if (isNoteText(String(texts[0]))) continue;
      const kw = texts.filter((t) => matchesKeyword(String(t))).length;
      if (kw >= 2 || (kw >= 1 && nextNonEmptyRowHasNumber(r, a, b))) {
        segments.push({ row: r, c0: a, c1: b });
      }
    }
  }

  const tables: TableDef[] = [];

  if (segments.length > 0) {
    segments.sort((x, y) => x.row - y.row || x.c0 - y.c0);
    for (const s of segments) {
      // Tablo, aynı sütunlarla çakışan bir sonraki başlığa kadar sürer
      let r1 = H - 1;
      for (const t of segments) {
        if (t.row > s.row && t.c0 <= s.c1 && t.c1 >= s.c0) {
          r1 = Math.min(r1, t.row - 1);
        }
      }
      tables.push({ headerRow: s.row, c0: s.c0, c1: s.c1, r0: s.row + 1, r1, cols: [], section: "" });
    }
  } else {
    // Başlıksız sayfa: tamamen boş sütunlarla ayrılmış blokları tablo kabul et
    const colHasData = (c: number) => cells.some((row) => !isEmpty(row[c]));
    let c = 0;
    while (c < W) {
      if (!colHasData(c)) {
        c++;
        continue;
      }
      const a = c;
      while (c < W && colHasData(c)) c++;
      tables.push({ headerRow: null, c0: a, c1: c - 1, r0: 0, r1: H - 1, cols: [], section: "" });
    }
  }

  // Bir sütunun başka bir tablonun çekirdeğine ait olup olmadığı (satır aralığı çakışıyorsa)
  const ownedByOther = (t: TableDef, c: number, r: number): boolean =>
    tables.some(
      (o) =>
        o !== t &&
        c >= o.c0 &&
        c <= o.c1 &&
        r >= (o.headerRow ?? o.r0) &&
        r <= o.r1
    );

  /** Tablonun bandındaki (sol 2 sütun dahil) dolu hücreler; birleştirme sol-üst değerini de sayar */
  const bandCells = (t: TableDef, r: number): { c: number; v: CellValue; merged: boolean }[] => {
    const out: { c: number; v: CellValue; merged: boolean }[] = [];
    const seen = new Set<string>();
    for (let c = Math.max(0, t.c0 - 2); c <= t.c1; c++) {
      if (c < t.c0 && ownedByOther(t, c, r)) continue;
      const m = mergeAt.get(`${r}_${c}`);
      if (m && m.s.r === r) {
        // Soldaki komşu tablonun başlığına ait birleştirmeyi bu tabloya katma
        const overlapsCore = m.e.c >= t.c0 && m.s.c <= t.c1;
        if (!overlapsCore && m.s.c < t.c0 - 2) continue;
        const k = `${m.s.r}_${m.s.c}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const v = val(m.s.r, m.s.c);
        if (!isEmpty(v)) out.push({ c: m.s.c, v, merged: m.e.c > m.s.c });
        continue;
      }
      const v = val(r, c);
      if (!isEmpty(v)) out.push({ c, v, merged: false });
    }
    return out;
  };

  // 2) Her tablonun sütunlarını, bölüm adını ve veri satırlarını çöz
  for (const t of tables) {
    // Sol tarafta başlıksız ama dolu sıra-no sütunu varsa tabloya kat (örn. WAFFLE "1,2,3...")
    const dataRows = (c: number) => {
      let n = 0;
      let filled = 0;
      for (let r = t.r0; r <= t.r1; r++) {
        let rowAny = false;
        for (let x = t.c0; x <= t.c1; x++) if (!isEmpty(val(r, x))) rowAny = true;
        if (!rowAny) continue;
        n++;
        if (!isEmpty(val(r, c))) filled++;
      }
      return { n, filled };
    };

    let startCol = t.c0;
    if (t.headerRow !== null) {
      for (const x of [t.c0 - 1, t.c0 - 2]) {
        if (x < 0 || ownedByOther(t, x, t.r0)) break;
        const hasHeader = !isEmpty(val(t.headerRow, x)) && !mergeAt.has(`${t.headerRow}_${x}`);
        const { n, filled } = dataRows(x);
        if (hasHeader || (n > 0 && filled / n >= 0.5)) startCol = x;
        else if (filled > 0) startCol = x; // dağınık veri de kaybolmasın
      }
    }

    // Sütun adları
    const colsRaw: { c: number; name: string }[] = [];
    for (let c = startCol; c <= t.c1; c++) {
      const h = t.headerRow !== null ? val(t.headerRow, c) : "";
      let hasData = false;
      for (let r = t.r0; r <= t.r1; r++) if (!isEmpty(val(r, c))) hasData = true;
      if (isEmpty(h) && !hasData) continue;
      colsRaw.push({ c, name: isEmpty(h) ? "" : String(h).trim() });
    }

    // Ürün adı sütunu: başlığı ad-benzeri olan, yoksa en çok farklı metin değeri olan sütun
    let nameCol = colsRaw.find((x) => x.name && NAME_HEADER_KEYS.has(headerKey(x.name)));
    let headerSection = "";
    if (!nameCol) {
      let best: { c: number; name: string } | undefined;
      let bestDistinct = 0;
      for (const col of colsRaw) {
        const vals = new Set<string>();
        let textCount = 0;
        let total = 0;
        for (let r = t.r0; r <= t.r1; r++) {
          const v = val(r, col.c);
          if (isEmpty(v)) continue;
          total++;
          if (typeof v === "string" && !isNumeric(v)) {
            textCount++;
            vals.add(trLower(v));
          }
        }
        if (total === 0 || textCount / total < 0.6) continue;
        if (vals.size > bestDistinct) {
          bestDistinct = vals.size;
          best = col;
        }
      }
      nameCol = best;
      if (nameCol) {
        // Örn. "DA VİNCİ ŞURUP" / "PREMİXED (500 ML)": başlık aslında grup adıdır
        if (nameCol.name && !matchesGenericHeader(nameCol.name)) headerSection = nameCol.name;
        nameCol.name = NAME_COLUMN;
      }
    }

    // Kalan isimsiz sütunlar
    const usedNames = new Set<string>();
    t.cols = colsRaw.map((col, i) => {
      let name = col.name;
      if (!name) {
        name = t.headerRow === null ? inferHeaderlessName(cells, col.c, t.r0, t.r1, usedNames) : "";
        if (!name) {
          const seq = isSequential(cells, col.c, t.r0, t.r1);
          name = seq ? "No" : `Sütun_${i + 1}`;
        }
      }
      let unique = name;
      let k = 2;
      while (usedNames.has(headerKey(unique))) unique = `${name}_${k++}`;
      usedNames.add(headerKey(unique));
      return { c: col.c, name: unique };
    });

    if (t.headerRow !== null) {
      for (let c = t.c0; c <= t.c1; c++) markUsed(t.headerRow, c);
      for (let c = startCol; c < t.c0; c++) if (!isEmpty(val(t.headerRow, c))) markUsed(t.headerRow, c);
    }
    t.c0 = startCol;

    // Başlığın üstündeki bölüm başlığı (en fazla 3 satır yukarı, ilk dolu satırda durur)
    let titleAbove = "";
    const top = t.headerRow ?? t.r0;
    for (let r = top - 1; r >= Math.max(0, top - 3); r--) {
      const bc = bandCells(t, r);
      if (bc.length === 0) continue;
      if (bc.length === 1 && typeof bc[0].v === "string" && !isNumeric(bc[0].v) && !isNoteText(bc[0].v)) {
        titleAbove = String(bc[0].v);
        markUsed(r, bc[0].c);
      }
      break;
    }
    t.section = [titleAbove, headerSection].filter(Boolean).join(" / ") || "";
  }

  // 3) Satırları okuma sırasıyla üret
  const order = [...tables].sort(
    (a, b) => (a.headerRow ?? a.r0) - (b.headerRow ?? b.r0) || a.c0 - b.c0
  );
  const rows: ParsedRow[] = [];
  const notes: string[] = [];
  const tableInfos: ParsedTableInfo[] = [];

  for (const t of order) {
    let section = t.section;
    let count = 0;
    for (let r = t.r0; r <= t.r1; r++) {
      const bc = bandCells(t, r);
      const inCols = t.cols.filter((col) => !isEmpty(val(r, col.c)));
      if (bc.length === 0 && inCols.length === 0) continue;

      // Tek hücreli satır: dipnot mu, bölüm başlığı mı?
      if (bc.length === 1 && inCols.length <= 1 && typeof bc[0].v === "string") {
        const text = bc[0].v;
        if (isNoteText(text)) {
          notes.push(text);
          markUsed(r, bc[0].c);
          continue;
        }
        const nameColDef = t.cols.find((c) => c.name === NAME_COLUMN || NAME_HEADER_KEYS.has(headerKey(c.name)));
        const isTitle =
          bc[0].merged || // birleştirilmiş başlık hücresi
          !t.cols.some((col) => col.c === bc[0].c) || // tablo sütunları dışında
          (t.headerRow === null && r === t.r0 && t.cols.length > 1) || // başlıksız bloğun ilk satırı
          (t.cols.length > 2 && nameColDef !== undefined && bc[0].c !== nameColDef.c && !isNumeric(text));
        if (isTitle) {
          section = text;
          markUsed(r, bc[0].c);
          continue;
        }
      }
      if (inCols.length === 0) continue;

      const data: Record<string, CellValue> = {};
      if (section) data[SECTION_COLUMN] = section;
      for (const col of t.cols) {
        data[col.name] = val(r, col.c);
        markUsed(r, col.c);
      }
      rows.push({ sourceRow: r, colStart: Math.max(0, t.c0 - 2), colEnd: t.c1, data });
      count++;
    }
    tableInfos.push({ headerRow: t.headerRow, colStart: t.c0, colEnd: t.c1, section: t.section, rowCount: count });
  }

  // 4) Sütunları birleştir (aynı başlık = aynı sütun), ilk görülme sırasıyla
  const columns: string[] = [];
  const keyToName = new Map<string, string>();
  const anySection = rows.some((r) => SECTION_COLUMN in r.data);
  if (anySection) {
    columns.push(SECTION_COLUMN);
    keyToName.set(headerKey(SECTION_COLUMN), SECTION_COLUMN);
  }
  for (const t of order) {
    for (const col of t.cols) {
      const k = headerKey(col.name);
      if (!keyToName.has(k)) {
        keyToName.set(k, col.name);
        columns.push(col.name);
      }
    }
  }
  for (const row of rows) {
    const normalized: Record<string, CellValue> = {};
    for (const name of columns) normalized[name] = "";
    for (const [k, v] of Object.entries(row.data)) normalized[keyToName.get(headerKey(k)) ?? k] = v;
    row.data = normalized;
  }

  // 5) Hiçbir yere yerleşmeyen dolu hücreler
  const unassigned: { ref: string; value: CellValue }[] = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const v = val(r, c);
      if (!isEmpty(v) && !used.has(`${r}_${c}`)) {
        unassigned.push({ ref: XLSX.utils.encode_cell({ r, c }), value: v });
      }
    }
  }

  return { columns, rows, tables: tableInfos, notes, unassigned };
}

function matchesGenericHeader(name: string): boolean {
  return NAME_HEADER_KEYS.has(headerKey(name));
}

function isSequential(cells: CellValue[][], c: number, r0: number, r1: number): boolean {
  const nums: number[] = [];
  for (let r = r0; r <= r1; r++) {
    const v = cells[r]?.[c];
    if (isEmpty(v)) continue;
    if (!isNumeric(v as CellValue)) return false;
    nums.push(Number(v));
  }
  // 1,2,3… gibi birer artan tam sayılar
  return nums.length > 0 && nums.every((n, i) => Number.isInteger(n) && n > 0 && (i === 0 || n === nums[i - 1] + 1));
}

/** Başlıksız tablolarda sütunun içeriğinden anlamlı bir ad çıkarır. */
function inferHeaderlessName(
  cells: CellValue[][],
  c: number,
  r0: number,
  r1: number,
  usedNames: Set<string>
): string {
  const vals: CellValue[] = [];
  for (let r = r0; r <= r1; r++) {
    const v = cells[r]?.[c];
    if (!isEmpty(v)) vals.push(v as CellValue);
  }
  if (vals.length < 2) return "";
  const unit = /^\d+([.,]\d+)?\s*(ml|gr|g|kg|lt|l|litre|cl|adet|cc)\.?$/i;
  const nums = vals.filter(isNumeric).map(Number);
  const candidates: string[] = [];
  if (vals.every((v) => typeof v === "string" && unit.test(v.trim()))) candidates.push("MİKTAR");
  else if (nums.length === vals.length && nums.every((n) => n > 0 && n < 1)) candidates.push("KDV ORANI");
  else if (nums.length === vals.length && nums.every((n) => n >= 1) && !nums.every(Number.isInteger)) candidates.push("FİYAT");
  else if (nums.length === vals.length && nums.some((n) => n >= 10)) candidates.push("FİYAT");
  for (const cand of candidates) if (!usedNames.has(headerKey(cand))) return cand;
  return "";
}

// ── Eski API (geriye dönük uyumluluk) ─────────────────────────────────────────

export interface SheetTableRow {
  sourceIndex: number;
  data: Record<string, unknown>;
}

export interface SheetTable {
  columns: string[];
  rows: SheetTableRow[];
}

/**
 * sheet_to_json(header:1) çıktısından tablo üretir. Yeni kodda
 * `parseSheetGrid(sheetToGrid(ws))` kullanın: birleştirilmiş hücreleri ve mutlak
 * satır numaralarını yalnızca o bilir.
 */
export function buildSheetTable(rawRows: unknown[][]): SheetTable {
  if (rawRows.length === 0) return { columns: [], rows: [] };
  const parsed = parseSheetGrid(gridFromRows(rawRows));
  return {
    columns: parsed.columns,
    rows: parsed.rows.map((r) => ({ sourceIndex: r.sourceRow, data: r.data })),
  };
}

/** Resim bulunduysa "Görsel" sütununu "No" sütunundan sonra (yoksa başa) ekler. */
export function insertImageColumn(columns: string[], hasImages: boolean): string[] {
  let finalColumns = [...columns];
  if (hasImages && !finalColumns.some((c) => headerKey(c) === headerKey("Görsel"))) {
    const noIdx = finalColumns.findIndex((c) => /^no$/i.test(c.trim()));
    if (noIdx !== -1) {
      finalColumns.splice(noIdx + 1, 0, "Görsel");
    } else {
      const sectionIdx = finalColumns.indexOf(SECTION_COLUMN);
      finalColumns.splice(sectionIdx + 1, 0, "Görsel");
    }
  }
  return finalColumns;
}

// ── Dosya okuma ───────────────────────────────────────────────────────────────

/** CSV için kodlamayı (UTF-8 / Windows-1254) tespit edip metne çevirir. */
export function decodeCsv(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1254").decode(bytes);
  }
}

/** Excel / CSV dosyasını, biçim bilgisini koruyarak okur. */
export function readWorkbook(buf: ArrayBuffer | Uint8Array, fileName: string): XLSX.WorkBook {
  if (/\.csv$/i.test(fileName)) {
    // raw: metinler olduğu gibi kalsın (baştaki sıfırlar, 1.250,00 gibi yazımlar)
    return XLSX.read(decodeCsv(buf), { type: "string", raw: true });
  }
  return XLSX.read(buf, { type: "array", cellNF: true, cellDates: false });
}
