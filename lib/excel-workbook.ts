/**
 * Bir Excel/CSV dosyasının TÜM sayfalarını, gömülü resimleriyle birlikte,
 * içe aktarılmaya hazır kayıtlara çevirir. Tarayıcıda ve Node'da (testler)
 * aynı şekilde çalışır.
 */

import { extractExcelEmbeddedImages, pickRowImage, type ImageAnchor } from "./excel-image-extractor";
import {
  headerKey,
  insertImageColumn,
  parseSheetGrid,
  readWorkbook,
  sheetToGrid,
  type CellValue,
} from "./excel-parse";

export interface ParsedExcelData {
  fileName: string;
  sheetName: string;
  sheetNames: string[];
  columns: string[];
  rows: Record<string, unknown>[];
  extractedImagesCount?: number;
  /** Dipnot satırları (ürün olarak alınmadı) */
  notes?: string[];
  /** Hiçbir tabloya yerleşmeyen dolu hücreler — 0 olmalı */
  unassignedCells?: { ref: string; value: CellValue }[];
  /** Dosyada bulunan ama hiçbir ürün satırına eşleşmeyen resim sayısı */
  unmatchedImages?: number;
}

export const IMAGE_COLUMN = "Görsel";
const IMAGE_KEYS = new Set(["görsel", "gorsel", "resim", "image", "imageurl", "fotoğraf", "foto"].map(headerKey));

export type ImageResizer = (src: string) => Promise<string>;

/** "1-...", "2-...", "10-..." dosyalarını doğal sırayla dizer. */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "tr", { numeric: true, sensitivity: "base" });
}

export async function parseExcelFile(
  buffer: ArrayBuffer | Uint8Array,
  fileName: string,
  resize: ImageResizer = async (s) => s
): Promise<ParsedExcelData[]> {
  const wb = readWorkbook(buffer, fileName);
  const isXlsx = /\.(xlsx|xlsm)$/i.test(fileName);
  const results: ParsedExcelData[] = [];

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;

    let anchors: ImageAnchor[] = [];
    let inCellRefs = new Set<string>();
    if (isXlsx) {
      try {
        const img = await extractExcelEmbeddedImages(buffer, sheetName);
        anchors = img.anchors;
        inCellRefs = img.inCellRefs;
      } catch (err) {
        console.warn(`"${sheetName}" sayfasındaki resimler okunamadı:`, err);
      }
    }

    const grid = sheetToGrid(ws, inCellRefs);
    // Dikey birleştirilmiş bir hücreye konan resim, birleştirmenin tüm satırlarına aittir
    for (const a of [...anchors]) {
      const m = grid.merges.find(
        (g) => a.row >= g.s.r && a.row <= g.e.r && a.col >= g.s.c && a.col <= g.e.c
      );
      if (!m) continue;
      for (let r = m.s.r; r <= m.e.r; r++) if (r !== a.row) anchors.push({ ...a, row: r });
    }
    const parsed = parseSheetGrid(grid);
    const imageCol = parsed.columns.find((c) => IMAGE_KEYS.has(headerKey(c)));
    const imageKey = imageCol ?? IMAGE_COLUMN;

    const usedImages = new Set<string>();
    let imageCount = 0;
    const rows: Record<string, unknown>[] = [];
    for (const row of parsed.rows) {
      const data: Record<string, unknown> = { ...row.data };
      const src = pickRowImage(anchors, row.sourceRow, row.colStart, row.colEnd);
      if (src) {
        usedImages.add(src);
        const existing = data[imageKey];
        const target =
          existing === undefined || existing === "" ? imageKey : `${IMAGE_COLUMN} (Excel)`;
        data[target] = await resize(src);
        imageCount++;
      }
      rows.push(data);
    }

    let columns = imageCol ? parsed.columns : insertImageColumn(parsed.columns, imageCount > 0);
    if (rows.some((r) => `${IMAGE_COLUMN} (Excel)` in r) && !columns.includes(`${IMAGE_COLUMN} (Excel)`)) {
      columns = [...columns, `${IMAGE_COLUMN} (Excel)`];
    }

    results.push({
      fileName,
      sheetName,
      sheetNames: wb.SheetNames,
      columns,
      rows,
      extractedImagesCount: imageCount,
      notes: parsed.notes,
      unassignedCells: parsed.unassigned,
      unmatchedImages: new Set(anchors.map((a) => a.src).filter((s) => !usedImages.has(s))).size,
    });
  }

  return results;
}
