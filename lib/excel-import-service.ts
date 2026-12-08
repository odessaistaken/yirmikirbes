/**
 * Excel Veri Yönetimi — Firestore Servisi
 *
 * Bu servis YALNIZCA admin panelindeki Excel yükleme modülüne aittir.
 * Müşteri kataloğu, sunum kataloğu veya ürün koleksiyonları ile
 * HİÇBİR ilişkisi yoktur.
 *
 * Firestore Koleksiyonu: "excelImports"
 */

import {
  collection,
  getDocs,
  getDoc,
  deleteDoc,
  updateDoc,
  setDoc,
  writeBatch,
  deleteField,
  doc,
  query,
  orderBy,
  Timestamp,
  serverTimestamp,
  type Firestore,
} from "firebase/firestore";

// ── Types ──────────────────────────────────────────────────────────────────────

export interface ExcelImportRecord {
  id: string;
  fileName: string;
  sheetName: string;
  importedAt: Timestamp;
  updatedAt?: Timestamp;
  rowCount: number;
  columns: string[];
  rows: Record<string, unknown>[];
  /** Aynı toplu yüklemede içe aktarılan kayıtlar */
  batchId?: string;
  /** Toplu yüklemedeki sıra (dosya/sayfa sırası) */
  batchIndex?: number;
}

export interface NewExcelImport {
  fileName: string;
  sheetName: string;
  rowCount: number;
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface DetectedRowData {
  id: string | number;
  title: string;
  imageUrl: string;
  price: string | number;
  category: string;
  code: string;
  description: string;
  rawRow: Record<string, unknown>;
  // Resolved field names so we know which keys in rawRow to update
  keys: {
    titleKey: string;
    imageKey: string;
    priceKey: string;
    categoryKey: string;
    codeKey: string;
    descriptionKey: string;
  };
}

// ── Collection name — completely separate from catalog ─────────────────────────
const COLLECTION = "excelImports";

// ── Helper: Intelligently detect product fields from dynamic Excel row ──────────

function normalizeKey(str: string): string {
  return str
    .replace(/İ/g, "i")
    .replace(/I/g, "ı")
    .trim()
    .toLowerCase();
}

export function detectRowFields(
  row: Record<string, unknown>,
  columns: string[] = []
): DetectedRowData {
  const rowKeys = Object.keys(row);
  const allKeys = columns.length > 0 ? columns : rowKeys;

  // Helper matcher with Turkish character normalization
  const findKey = (patterns: (string | RegExp)[]): string => {
    for (const pat of patterns) {
      for (const k of allKeys) {
        const lower = normalizeKey(k);
        if (typeof pat === "string") {
          const patLower = normalizeKey(pat);
          if (lower === patLower) return k;
        } else if (pat.test(lower)) {
          return k;
        }
      }
    }
    return "";
  };

  // 1. Image Key detection
  let imageKey = findKey([
    "görsel",
    "gorsel",
    "resim",
    "image",
    "imageurl",
    "img",
    "foto",
    "fotograf",
    "fotoğraf",
    "resimyolu",
    "resim_yolu",
    "gorsel_yolu",
    "picture",
    "thumbnail",
    /image/i,
    /g[öo]rsel/i,
    /resim/i,
    /foto/i,
  ]);

  // If no explicit image column name found, check if any column value looks like an image URL/path/base64
  if (!imageKey) {
    for (const k of rowKeys) {
      const val = String(row[k] ?? "").trim();
      if (
        val.startsWith("data:image/") ||
        ((val.startsWith("http://") ||
          val.startsWith("https://") ||
          val.startsWith("/resimler/") ||
          val.startsWith("/")) &&
          /\.(png|jpe?g|webp|svg|gif|avif)(\?.*)?$/i.test(val))
      ) {
        imageKey = k;
        break;
      }
    }
  }

  // 2. Title / Name Key
  let titleKey = findKey([
    "ürün adı",
    "urun adi",
    "ürünadı",
    "urunadi",
    "ürün",
    "urun",
    "başlık",
    "baslik",
    "name",
    "title",
    "ad",
    "isim",
    "lezzet",
    "çeşit",
    "çeşidi",
    "premixed",
    "pumps",
    "da vinci şurup",
    "da vinci surup",
    "monte cristo",
    "nonno şurup",
    "nonno surup",
    "callei",
    /ad[ıi]?$/i,
    /isim$/i,
    /ürün/i,
    /urun/i,
  ]);

  // Fallback: If no explicit title key, find the first text column with meaningful string values
  if (!titleKey) {
    for (const k of allKeys) {
      const kLower = normalizeKey(k);
      // Skip numeric, price, code, unit, image columns
      if (
        /^(no|sira|sıra|kod|sku|fiyat|price|kdv|miktar|gr|gramaj|koli|kutu|görsel|resim)/i.test(kLower)
      ) {
        continue;
      }
      const val = String(row[k] ?? "").trim();
      if (val && isNaN(Number(val)) && val.length > 2 && !val.startsWith("http")) {
        titleKey = k;
        break;
      }
    }
  }

  // 3. Price Key
  const priceKey = findKey([
    "kutu satış fiyatı",
    "kutu satis fiyati",
    "koli fiyatı",
    "koli fiyati",
    "adet fiyat",
    "adet fiyatı",
    "adet fiyati",
    "satış fiyatı",
    "satis fiyati",
    "birim fiyat",
    "birim fiyatı",
    "birim fiyati",
    "kdv dahil fiyat",
    "fiyat",
    "fiyatı",
    "fiyati",
    "price",
    "tutar",
    "ücret",
    /fiyat/i,
    /price/i,
  ]);

  // 4. Category Key
  const categoryKey = findKey([
    "kategori",
    "kategori adı",
    "kategoriadi",
    "ürün ana grubu",
    "urun ana grubu",
    "ana grup",
    "category",
    "grup",
    "tür",
    "bölüm",
    /kategori/i,
    /category/i,
  ]);

  // 5. Code / SKU Key
  const codeKey = findKey([
    "ürün kodu",
    "urunkodu",
    "stok kodu",
    "stokkodu",
    "barkod",
    "barcode",
    "kod",
    "code",
    "sku",
    "no",
    /kod/i,
    /sku/i,
  ]);

  // 6. Description Key
  const descriptionKey = findKey([
    "hazırlanışı",
    "hazirlanisi",
    "açıklama",
    "aciklama",
    "detay",
    "description",
    "özellik",
    "bilgi",
    /açıklama/i,
    /aciklama/i,
    /desc/i,
  ]);

  let title = titleKey ? String(row[titleKey] ?? "").trim() : "";
  if (!title) {
    // Check common fallbacks
    for (const fallbackKey of ["Ürün Adı", "name", "title", "ÜRÜN ADI"]) {
      if (row[fallbackKey]) {
        title = String(row[fallbackKey]).trim();
        break;
      }
    }
    if (!title && allKeys.length > 0) {
      // Pick first non-empty text value in the row
      for (const k of allKeys) {
        const val = String(row[k] ?? "").trim();
        if (val && isNaN(Number(val)) && !val.startsWith("data:") && !val.startsWith("http")) {
          title = val;
          break;
        }
      }
    }
  }
  if (!title) title = "İsimsiz Ürün";

  const imageUrl = imageKey ? String(row[imageKey] ?? "").trim() : "";
  const price = priceKey ? (row[priceKey] as string | number) : "";
  const category = categoryKey ? String(row[categoryKey] ?? "").trim() : "";
  const code = codeKey ? String(row[codeKey] ?? "").trim() : "";
  const description = descriptionKey ? String(row[descriptionKey] ?? "").trim() : "";

  return {
    id: (row["id"] as string | number) || code || title || Math.random(),
    title,
    imageUrl,
    price,
    category,
    code,
    description,
    rawRow: row,
    keys: {
      titleKey: titleKey || allKeys[0] || "Ürün Adı",
      imageKey: imageKey || "Görsel",
      priceKey: priceKey || "Fiyat",
      categoryKey: categoryKey || "Kategori",
      codeKey: codeKey || "Ürün Kodu",
      descriptionKey: descriptionKey || "Açıklama",
    },
  };
}

// ── Service Functions ──────────────────────────────────────────────────────────
//
// Satırlar ana belgede DEĞİL, "excelImports/{id}/rowChunks/{0000}" alt
// koleksiyonunda parça parça saklanır. Firestore'un belge başına 1 MB sınırı
// yüzünden resimli büyük dosyalar eskiden hiç kaydedilemiyordu. Her parça
// `index` alanı taşır ve satırlar parça sırası + parça içi dizi sırasıyla,
// yani Excel'deki sırayla, birebir geri okunur.

const CHUNKS = "rowChunks";
/** Bir parçanın hedef boyutu (bayt, yaklaşık). Firestore sınırı 1 MiB. */
const CHUNK_BYTES = 700_000;

function estimateBytes(value: unknown): number {
  // UTF-8 boyutunu yaklaşık hesapla (Türkçe karakterler 2 bayt)
  const json = JSON.stringify(value) ?? "";
  let extra = 0;
  for (let i = 0; i < json.length; i++) if (json.charCodeAt(i) > 127) extra++;
  return json.length + extra;
}

/** Satırları sırayı bozmadan ~700 KB'lık parçalara böler. */
export function chunkRows(
  rows: Record<string, unknown>[],
  maxBytes = CHUNK_BYTES
): Record<string, unknown>[][] {
  const chunks: Record<string, unknown>[][] = [];
  let current: Record<string, unknown>[] = [];
  let size = 0;
  for (const row of rows) {
    const b = estimateBytes(row) + 16;
    if (current.length > 0 && size + b > maxBytes) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += b;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Firestore'un kabul etmediği değerleri (undefined, NaN, iç içe dizi) temizler. */
function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const key = k.trim() === "" ? "Sütun" : /^__.*__$/.test(k) ? `_${k}_` : k;
    if (v === undefined || v === null) out[key] = "";
    else if (typeof v === "number" && !Number.isFinite(v)) out[key] = String(v);
    else if (v instanceof Date) out[key] = v.toISOString();
    else if (typeof v === "object") out[key] = JSON.stringify(v);
    else out[key] = v;
  }
  return out;
}

interface StoredRecordMeta extends Omit<ExcelImportRecord, "id" | "rows"> {
  rows?: Record<string, unknown>[];
  chunkCount?: number;
  chunkRowCounts?: number[];
}

async function loadRows(db: Firestore, id: string, meta: StoredRecordMeta): Promise<Record<string, unknown>[]> {
  // Eski kayıtlar: satırlar doğrudan ana belgede
  if (Array.isArray(meta.rows) && !meta.chunkCount) return meta.rows;
  const snap = await getDocs(query(collection(db, COLLECTION, id, CHUNKS), orderBy("index", "asc")));
  const rows: Record<string, unknown>[] = [];
  for (const d of snap.docs) {
    const chunkRows = (d.data().rows as Record<string, unknown>[]) || [];
    rows.push(...chunkRows);
  }
  return rows;
}

function toRecord(id: string, meta: StoredRecordMeta, rows: Record<string, unknown>[]): ExcelImportRecord {
  const { chunkCount: _c, chunkRowCounts: _r, rows: _rows, ...rest } = meta;
  void _c;
  void _r;
  void _rows;
  return { id, ...(rest as Omit<ExcelImportRecord, "id" | "rows">), rows };
}

async function writeChunks(
  db: Firestore,
  recordId: string,
  rows: Record<string, unknown>[]
): Promise<number[]> {
  const chunks = chunkRows(rows.map(sanitizeRow));
  // Her parça ayrı istek: tek bir toplu istek 10 MB sınırını aşabilir.
  for (let i = 0; i < chunks.length; i++) {
    await setDoc(doc(db, COLLECTION, recordId, CHUNKS, String(i).padStart(4, "0")), {
      index: i,
      rows: chunks[i],
    });
  }
  return chunks.map((c) => c.length);
}

async function deleteChunks(db: Firestore, recordId: string, fromIndex = 0): Promise<void> {
  const snap = await getDocs(collection(db, COLLECTION, recordId, CHUNKS));
  const toDelete = snap.docs.filter((d) => Number(d.data().index) >= fromIndex);
  for (let i = 0; i < toDelete.length; i += 400) {
    const batch = writeBatch(db);
    toDelete.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

/** Toplu yüklemede aynı anda içe aktarılan dosyalar kendi sıralarıyla listelenir. */
function compareRecords(a: ExcelImportRecord, b: ExcelImportRecord): number {
  const ta = a.importedAt?.toMillis?.() ?? 0;
  const tb = b.importedAt?.toMillis?.() ?? 0;
  if (a.batchId && a.batchId === b.batchId) return (a.batchIndex ?? 0) - (b.batchIndex ?? 0);
  return tb - ta;
}

/**
 * Tüm Excel import kayıtlarını en yeniden eskiye doğru getirir.
 */
export async function getAllExcelImports(
  db: Firestore
): Promise<ExcelImportRecord[]> {
  const q = query(collection(db, COLLECTION), orderBy("importedAt", "desc"));
  const snap = await getDocs(q);
  const records = await Promise.all(
    snap.docs.map(async (d) => {
      const meta = d.data() as StoredRecordMeta;
      return toRecord(d.id, meta, await loadRows(db, d.id, meta));
    })
  );
  return records.sort(compareRecords);
}

/**
 * Tek bir Excel import kaydını ID'ye göre getirir.
 */
export async function getExcelImportById(
  db: Firestore,
  id: string
): Promise<ExcelImportRecord | null> {
  const ref = doc(db, COLLECTION, id);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  const meta = snap.data() as StoredRecordMeta;
  return toRecord(snap.id, meta, await loadRows(db, snap.id, meta));
}

/**
 * Yeni bir Excel import kaydı oluşturur.
 * Önce satır parçaları yazılır, ana belge en son yazılır: yarıda kalan bir
 * yükleme listede eksik veriyle görünmez.
 */
export async function createExcelImport(
  db: Firestore,
  data: NewExcelImport,
  options: { importedAt?: Timestamp; batchId?: string; batchIndex?: number } = {}
): Promise<string> {
  const ref = doc(collection(db, COLLECTION));
  try {
    const chunkRowCounts = await writeChunks(db, ref.id, data.rows);
    await setDoc(ref, {
      fileName: data.fileName,
      sheetName: data.sheetName,
      rowCount: data.rows.length,
      columns: data.columns,
      importedAt: options.importedAt ?? Timestamp.now(),
      ...(options.batchId ? { batchId: options.batchId, batchIndex: options.batchIndex ?? 0 } : {}),
      chunkCount: chunkRowCounts.length,
      chunkRowCounts,
    });
  } catch (err) {
    await deleteChunks(db, ref.id).catch(() => undefined);
    throw err;
  }
  return ref.id;
}

/**
 * Belirtilen ID'li Excel import kaydındaki tüm satırları günceller.
 */
export async function updateExcelImportRows(
  db: Firestore,
  recordId: string,
  newRows: Record<string, unknown>[]
): Promise<void> {
  const ref = doc(db, COLLECTION, recordId);
  const chunkRowCounts = await writeChunks(db, recordId, newRows);
  await updateDoc(ref, {
    rows: deleteField(),
    rowCount: newRows.length,
    chunkCount: chunkRowCounts.length,
    chunkRowCounts,
    updatedAt: serverTimestamp(),
  });
  await deleteChunks(db, recordId, chunkRowCounts.length);
}

/**
 * Belirtilen ID'li kayıttaki tek bir satırı günceller (satır sırası değişmez).
 */
export async function updateExcelImportRow(
  db: Firestore,
  recordId: string,
  rowIndex: number,
  updatedRow: Record<string, unknown>
): Promise<void> {
  const ref = doc(db, COLLECTION, recordId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("İçe aktarım kaydı bulunamadı.");
  const meta = snap.data() as StoredRecordMeta;

  if (!meta.chunkCount || !meta.chunkRowCounts) {
    // Eski (tek belgeli) kayıt: parçalı yapıya taşıyarak güncelle
    const rows = [...(meta.rows || [])];
    if (rowIndex < 0 || rowIndex >= rows.length) throw new Error("Geçersiz satır indeksi.");
    rows[rowIndex] = updatedRow;
    await updateExcelImportRows(db, recordId, rows);
    return;
  }

  let offset = 0;
  for (let i = 0; i < meta.chunkRowCounts.length; i++) {
    const count = meta.chunkRowCounts[i];
    if (rowIndex < offset + count) {
      const chunkRef = doc(db, COLLECTION, recordId, CHUNKS, String(i).padStart(4, "0"));
      const chunkSnap = await getDoc(chunkRef);
      const rows = [...((chunkSnap.data()?.rows as Record<string, unknown>[]) || [])];
      rows[rowIndex - offset] = sanitizeRow(updatedRow);
      if (estimateBytes(rows) > 950_000) {
        // Parça sınırı aşılıyor (örn. büyük resim): tüm satırları yeniden parçala
        const all = await loadRows(db, recordId, meta);
        all[rowIndex] = updatedRow;
        await updateExcelImportRows(db, recordId, all);
        return;
      }
      await setDoc(chunkRef, { index: i, rows });
      await updateDoc(ref, { updatedAt: serverTimestamp() });
      return;
    }
    offset += count;
  }
  throw new Error("Geçersiz satır indeksi.");
}

/**
 * Belirtilen ID'li Excel import kaydını (satır parçalarıyla birlikte) siler.
 */
export async function deleteExcelImport(
  db: Firestore,
  id: string
): Promise<void> {
  await deleteChunks(db, id);
  await deleteDoc(doc(db, COLLECTION, id));
}
