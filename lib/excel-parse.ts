/**
 * Excel sayfası ayrıştırma — saf (yan etkisiz) yardımcılar.
 *
 * components/admin/excel/ExcelUploader.tsx içinden ayrıldı; davranış aynıdır.
 * Girdi: XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" }) çıktısı.
 */

export const HEADER_KEYWORDS = [
  "ürün", "urun", "adı", "adi", "fiyat", "fiyati", "kdv", "miktar",
  "koli", "kutu", "dilim", "gramaj", "kod", "barkod", "stok",
  "kategori", "açıklama", "aciklama", "detay", "no", "tutar", "birim",
  "name", "price", "sku", "category", "code", "desc", "şurup", "surup", "sos", "püre", "pure", "hazırlanışı",
];

const NOTE_PREFIXES = ["***", "not:", "uyarı:", "açıklama:"];

function isNoteText(s: string): boolean {
  return NOTE_PREFIXES.some((p) => s.startsWith(p));
}

/** Bir satırın başlık satırı olma olasılığını puanlar (yüksek = daha olası). */
export function scoreHeaderRow(row: unknown[]): number {
  const filled = row.filter((c) => c !== null && c !== undefined && String(c).trim() !== "");
  if (filled.length === 0) return -100;

  const firstStr = String(filled[0]).trim().toLowerCase();
  if (isNoteText(firstStr)) return -100;

  let score = 0;
  let numericCount = 0;

  for (const c of filled) {
    const valStr = String(c).trim().toLowerCase();
    const isNum = !isNaN(Number(valStr)) && valStr !== "";
    if (isNum) {
      numericCount++;
      continue;
    }

    let matched = false;
    for (const kw of HEADER_KEYWORDS) {
      if (valStr.includes(kw)) {
        score += 10;
        matched = true;
        break;
      }
    }
    if (!matched) score += 1;
  }

  // Heavy penalty for rows containing numeric prices or quantities
  score -= numericCount * 8;
  return score;
}

export interface SheetTableRow {
  /** rawRows içindeki satır indeksi (gömülü resim eşleştirmesi için). */
  sourceIndex: number;
  data: Record<string, unknown>;
}

export interface SheetTable {
  columns: string[];
  rows: SheetTableRow[];
}

/**
 * Ham satırlardan başlığı tespit eder, boş/hayalet sütunları ve dipnot
 * satırlarını eler, benzersiz sütun adları üretir.
 */
export function buildSheetTable(rawRows: unknown[][]): SheetTable {
  if (rawRows.length === 0) return { columns: [], rows: [] };

  // 3. Akıllı Başlık (Header) Tespiti
  let bestHeaderIdx = 0;
  let bestScore = -999;
  for (let i = 0; i < Math.min(15, rawRows.length); i++) {
    const s = scoreHeaderRow(rawRows[i] || []);
    if (s > bestScore) {
      bestScore = s;
      bestHeaderIdx = i;
    }
  }

  const hasExplicitHeader = bestScore > 0;
  const rawHeaderRow = (hasExplicitHeader ? (rawRows[bestHeaderIdx] || []) : []) as unknown[];

  // Başlıktan sonra verinin başladığı satır indeksi
  let dataStartIdx = hasExplicitHeader ? bestHeaderIdx + 1 : 0;
  if (!hasExplicitHeader) {
    // Eğer 0. satır sadece 1-2 hücreli bir başlık afişiyse (örn: MONTE CRİSTO ŞURUPLAR)
    const row0Filled = (rawRows[0] || []).filter((c) => String(c ?? "").trim() !== "").length;
    if (row0Filled > 0 && row0Filled <= 2 && rawRows.length > 1) {
      dataStartIdx = 1;
    }
  }

  // 4. Veri içeren aktif sütunları tespit et (tamamen boş hayalet sütunları eler)
  const maxCols = Math.max(
    rawHeaderRow.length,
    ...rawRows.slice(dataStartIdx).map((r) => (r || []).length)
  );

  const activeColIndices: number[] = [];
  for (let c = 0; c < maxCols; c++) {
    const headerVal = String(rawHeaderRow[c] ?? "").trim();
    const hasData = rawRows.slice(dataStartIdx).some((r) => {
      const v = (r || [])[c];
      return v !== null && v !== undefined && String(v).trim() !== "";
    });
    if (hasData || headerVal) {
      activeColIndices.push(c);
    }
  }

  // 5. Temiz ve benzersiz sütun adları üret
  const columns: string[] = [];
  const seenHeaders = new Set<string>();

  activeColIndices.forEach((colIdx, position) => {
    let name = String(rawHeaderRow[colIdx] ?? "").trim();
    if (!name) {
      // İlk sütun ardışık sıra numarası mı?
      const isSequentialNumbers = rawRows.slice(dataStartIdx, dataStartIdx + 5).every((r) => {
        const v = Number((r || [])[colIdx]);
        return !isNaN(v) && v > 0;
      });
      if (position === 0 && isSequentialNumbers) {
        name = "No";
      } else {
        name = `Sütun_${position + 1}`;
      }
    }

    let uniqueName = name;
    let counter = 2;
    while (seenHeaders.has(uniqueName.toLowerCase())) {
      uniqueName = `${name}_${counter}`;
      counter++;
    }
    seenHeaders.add(uniqueName.toLowerCase());
    columns.push(uniqueName);
  });

  // 6. Veri satırlarını oluştur
  const rows: SheetTableRow[] = [];

  for (let i = dataStartIdx; i < rawRows.length; i++) {
    const r = (rawRows[i] || []) as unknown[];

    // Aktif sütunlarda veri var mı kontrol et
    const filledCells = activeColIndices.filter((c) => String(r[c] ?? "").trim() !== "");
    if (filledCells.length === 0) continue;

    // Dipnot satırlarını filtrele (örn: tek hücreli ***BUZDOLABINDA...)
    if (filledCells.length === 1) {
      const singleVal = String(r[filledCells[0]] ?? "").trim().toLowerCase();
      if (isNoteText(singleVal)) continue;
    }

    const data: Record<string, unknown> = {};
    activeColIndices.forEach((c, idx) => {
      const colName = columns[idx];
      let val = r[c] !== undefined ? r[c] : "";
      if (typeof val === "string") val = val.trim();
      data[colName] = val;
    });

    rows.push({ sourceIndex: i, data });
  }

  return { columns, rows };
}

/** Resim bulunduysa "Görsel" sütununu "No" sütunundan sonra (yoksa başa) ekler. */
export function insertImageColumn(columns: string[], hasImages: boolean): string[] {
  let finalColumns = [...columns];
  if (hasImages && !finalColumns.includes("Görsel")) {
    const noIdx = finalColumns.findIndex((c) => /^no$/i.test(c.trim()));
    if (noIdx !== -1) {
      finalColumns.splice(noIdx + 1, 0, "Görsel");
    } else {
      finalColumns = ["Görsel", ...finalColumns];
    }
  }
  return finalColumns;
}
