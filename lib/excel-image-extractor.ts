/**
 * Excel Gömülü Resim (Embedded Image) Çıkarma Servisi
 *
 * .xlsx (OpenXML) dosyasını JSZip ile açar ve şu resim türlerini, bulundukları
 * hücrenin MUTLAK satır/sütun koordinatıyla (A1 = 0,0) döndürür:
 *  1. Hücre üzerine yerleştirilmiş (floating) resimler — xl/drawings/drawingN.xml
 *  2. Excel 365 "Hücreye Yerleştir" resimleri — xl/richData/*
 *  3. WPS Office DISPIMG hücre resimleri — xl/cellimages.xml
 *
 * Yalnızca istenen sayfanın resimleri döner; başka sayfaların resimleri asla
 * karışmaz.
 */

import JSZip from "jszip";

export interface ImageAnchor {
  /** 0 tabanlı mutlak satır */
  row: number;
  /** 0 tabanlı mutlak sütun */
  col: number;
  /** data:image/...;base64,... */
  src: string;
  /** Resim hücrenin içine mi yerleştirilmiş (değeri #VALUE! / DISPIMG olan hücre) */
  inCell: boolean;
}

export interface ExtractedExcelImages {
  anchors: ImageAnchor[];
  /** Hücre içi resimlerin A1 adresleri — bu hücrelerin metin değeri yok sayılmalı */
  inCellRefs: Set<string>;
  /** Geriye dönük uyumluluk: satır → son resim */
  imagesByRow: Record<number, string>;
  /** Geriye dönük uyumluluk: "satır_sütun" → resim */
  imagesByCell: Record<string, string>;
}

function getMimeType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() || "jpeg";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    case "bmp":
      return "image/bmp";
    default:
      return "image/jpeg";
  }
}

/**
 * Base64 verisinin ilk baytlarından gerçek resim türünü bulur. Excel bazen
 * WEBP/PNG verisini .jpeg uzantısıyla saklar; yanlış MIME bazı tarayıcılarda
 * resmin hiç görünmemesine yol açar.
 */
export function sniffImageMime(base64: string): string | null {
  const head = base64.slice(0, 24);
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("iVBORw0KGgo")) return "image/png";
  if (head.startsWith("R0lGOD")) return "image/gif";
  if (head.startsWith("UklGR")) return "image/webp";
  if (head.startsWith("Qk")) return "image/bmp";
  if (head.startsWith("PHN2Zy") || head.startsWith("PD94bWw")) return "image/svg+xml";
  return null;
}

/** data URI'nin MIME türünü içeriğe göre düzeltir (veriye dokunmaz). */
export function fixDataUriMime(dataUri: string): string {
  const m = /^data:([^;,]+);base64,/.exec(dataUri);
  if (!m) return dataUri;
  const payload = dataUri.slice(m[0].length);
  const real = sniffImageMime(payload);
  return real && real !== m[1] ? `data:${real};base64,${payload}` : dataUri;
}

/**
 * Firestore'da tek bir resim için ayrılan en büyük boyut (data URI karakteri).
 * Bir belge en fazla 1 MiB olabildiği için satırın diğer alanlarına da yer kalır.
 */
export const MAX_STORED_IMAGE_CHARS = 800_000;

/**
 * Resmi EN YÜKSEK kalitede saklamaya hazırlar:
 *  - Sığıyorsa Excel'deki orijinal dosya bayt bayt aynen korunur (yeniden
 *    sıkıştırma, küçültme yok).
 *  - Yalnızca Firestore sınırını aşan çok büyük resimler, sınıra sığana kadar
 *    yüksek kaliteyle (0.92) ve olabildiğince büyük boyutta yeniden kodlanır.
 */
export async function prepareImageForStorage(
  dataUri: string,
  maxChars = MAX_STORED_IMAGE_CHARS
): Promise<string> {
  if (!dataUri.startsWith("data:image")) return dataUri;
  const original = fixDataUriMime(dataUri);
  if (original.length <= maxChars) return original;
  if (typeof window === "undefined") return original;

  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = original;
  });
  if (!img || !img.naturalWidth) return original;

  const keepAlpha = /^data:image\/(png|gif|webp)/.test(original);
  let scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
  let best = original;
  for (let attempt = 0; attempt < 12; attempt++) {
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    let out = "";
    if (keepAlpha) {
      ctx.drawImage(img, 0, 0, w, h);
      out = canvas.toDataURL("image/webp", 0.92);
      if (!out.startsWith("data:image/webp")) out = "";
    }
    if (!out) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      out = canvas.toDataURL("image/jpeg", 0.92);
    }
    best = out;
    if (out.length <= maxChars) return out;
    scale *= 0.85;
  }
  return best;
}

/**
 * @deprecated Kaliteyi düşürür; yeni kodda prepareImageForStorage kullanın.
 */
export async function resizeImageBase64(base64Str: string): Promise<string> {
  return prepareImageForStorage(base64Str);
}

// ── XML yardımcıları ──────────────────────────────────────────────────────────

function xmlUnescape(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`));
  return m ? xmlUnescape(m[2] ?? m[3] ?? "") : null;
}

/** "../media/image1.png" gibi göreli bir hedefi, kaynak dosyanın klasörüne göre çözer. */
function resolvePath(baseFile: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseFile.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

function relsPathFor(file: string): string {
  const parts = file.split("/");
  const name = parts.pop();
  return [...parts, "_rels", `${name}.rels`].join("/");
}

async function readRels(zip: JSZip, file: string): Promise<{ id: string; target: string; type: string }[]> {
  const text = await zip.file(relsPathFor(file))?.async("string");
  if (!text) return [];
  const out: { id: string; target: string; type: string }[] = [];
  for (const tag of text.match(/<Relationship\b[^>]*>/g) || []) {
    const id = attr(tag, "Id");
    const target = attr(tag, "Target");
    if (!id || !target || attr(tag, "TargetMode") === "External") continue;
    out.push({ id, target: resolvePath(file, target), type: attr(tag, "Type") || "" });
  }
  return out;
}

function decodeCellRef(ref: string): { r: number; c: number } | null {
  const m = /^\$?([A-Z]+)\$?(\d+)$/i.exec(ref);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: parseInt(m[2], 10) - 1, c: c - 1 };
}

/** Çalışma sayfasının ZIP içindeki yolunu bulur (ad → xl/worksheets/sheetN.xml). */
async function findSheetPath(zip: JSZip, sheetName: string | undefined): Promise<string | null> {
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  if (!wbXml) return null;
  const sheets = (wbXml.match(/<(?:\w+:)?sheet\b[^>]*>/g) || []).map((tag) => ({
    name: attr(tag, "name") ?? "",
    rid: attr(tag, "r:id") ?? (tag.match(/\s\w+:id\s*=\s*"([^"]+)"/)?.[1] || ""),
  }));
  const target = sheetName === undefined ? sheets[0] : sheets.find((s) => s.name === sheetName);
  if (!target) return null;
  const rels = await readRels(zip, "xl/workbook.xml");
  return rels.find((r) => r.id === target.rid)?.target ?? null;
}

/**
 * Bir .xlsx dosyasından, belirtilen sayfaya ait tüm resimleri çıkarır.
 * @param fileBuffer Excel dosyasının ArrayBuffer'ı
 * @param targetSheetName Sayfa adı (verilmezse ilk sayfa)
 */
export async function extractExcelEmbeddedImages(
  fileBuffer: ArrayBuffer | Uint8Array,
  targetSheetName?: string
): Promise<ExtractedExcelImages> {
  const anchors: ImageAnchor[] = [];
  const inCellRefs = new Set<string>();
  const mediaCache = new Map<string, string>();

  const zip = await JSZip.loadAsync(fileBuffer);

  const media = async (path: string): Promise<string | null> => {
    if (mediaCache.has(path)) return mediaCache.get(path)!;
    const f = zip.file(path);
    if (!f) return null;
    const b64 = await f.async("base64");
    const uri = `data:${sniffImageMime(b64) ?? getMimeType(path)};base64,${b64}`;
    mediaCache.set(path, uri);
    return uri;
  };

  const sheetPath = await findSheetPath(zip, targetSheetName);
  if (!sheetPath) return finalize(anchors, inCellRefs);
  const sheetXml = (await zip.file(sheetPath)?.async("string")) || "";
  const sheetRels = await readRels(zip, sheetPath);

  // 1) Floating resimler (yalnızca bu sayfanın çizim dosyası)
  for (const rel of sheetRels.filter((r) => /\/drawing$/.test(r.type) || /drawings\/drawing\d+\.xml$/i.test(r.target))) {
    const drawText = await zip.file(rel.target)?.async("string");
    if (!drawText) continue;
    const drawRels = await readRels(zip, rel.target);
    const relMap = new Map(drawRels.map((r) => [r.id, r.target]));

    const anchorRegex =
      /<(?:xdr:)?(twoCellAnchor|oneCellAnchor)\b[^>]*>([\s\S]*?)<\/(?:xdr:)?\1>/g;
    let am: RegExpExecArray | null;
    while ((am = anchorRegex.exec(drawText)) !== null) {
      const content = am[2];
      const from = content.match(
        /<(?:xdr:)?from>\s*<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>[\s\S]*?<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/
      );
      // Bir anchor içinde (grup) birden fazla resim olabilir; ilkini al
      const blip = content.match(/<a:blip\b[^>]*\sr:embed\s*=\s*"([^"]+)"/);
      if (!from || !blip) continue;
      const path = relMap.get(blip[1]);
      const src = path ? await media(path) : null;
      if (!src) continue;
      anchors.push({ row: parseInt(from[2], 10), col: parseInt(from[1], 10), src, inCell: false });
    }
  }

  // 2) Excel 365 "Hücreye Yerleştir" (richData): <c r="B3" vm="1">
  const vmCells: { ref: string; vm: number }[] = [];
  for (const tag of sheetXml.match(/<c\b[^>]*\svm\s*=\s*"\d+"[^>]*>/g) || []) {
    const ref = attr(tag, "r");
    const vm = Number(attr(tag, "vm"));
    if (ref && vm > 0) vmCells.push({ ref, vm });
  }
  if (vmCells.length > 0) {
    const richImages = await loadRichDataImages(zip, media);
    for (const { ref, vm } of vmCells) {
      const src = richImages.get(vm);
      const pos = decodeCellRef(ref);
      if (src && pos) {
        anchors.push({ row: pos.r, col: pos.c, src, inCell: true });
        inCellRefs.add(ref.replace(/\$/g, "").toUpperCase());
      }
    }
  }

  // 3) WPS DISPIMG("ID_xxx",1) hücre resimleri
  if (/DISPIMG/i.test(sheetXml)) {
    const byName = await loadWpsCellImages(zip, media);
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(sheetXml)) !== null) {
      const id = xmlUnescape(cm[2]).match(/DISPIMG\(\s*"([^"]+)"/i)?.[1];
      if (!id) continue;
      const ref = attr(`<c ${cm[1]}>`, "r");
      const pos = ref ? decodeCellRef(ref) : null;
      const src = byName.get(id);
      if (src && pos && ref) {
        anchors.push({ row: pos.r, col: pos.c, src, inCell: true });
        inCellRefs.add(ref.replace(/\$/g, "").toUpperCase());
      }
    }
  }

  return finalize(anchors, inCellRefs);
}

function finalize(anchors: ImageAnchor[], inCellRefs: Set<string>): ExtractedExcelImages {
  const imagesByRow: Record<number, string> = {};
  const imagesByCell: Record<string, string> = {};
  for (const a of anchors) {
    imagesByRow[a.row] = a.src;
    imagesByCell[`${a.row}_${a.col}`] = a.src;
  }
  return { anchors, inCellRefs, imagesByRow, imagesByCell };
}

/** richData: vm (1 tabanlı) → resim */
async function loadRichDataImages(
  zip: JSZip,
  media: (p: string) => Promise<string | null>
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  const rvPath = Object.keys(zip.files).find((f) => /^xl\/richData\/rdrichvalue\.xml$/i.test(f));
  const relPath = Object.keys(zip.files).find((f) => /^xl\/richData\/richValueRel\.xml$/i.test(f));
  if (!rvPath || !relPath) return result;

  const rvXml = (await zip.file(rvPath)?.async("string")) || "";
  const relXml = (await zip.file(relPath)?.async("string")) || "";
  const structPath = Object.keys(zip.files).find((f) => /^xl\/richData\/rdrichvaluestructure\.xml$/i.test(f));
  const structXml = structPath ? (await zip.file(structPath)?.async("string")) || "" : "";

  // Yapı tanımları: her yapı için _rvRel:LocalImageIdentifier anahtarının sırası
  const structs: number[] = [];
  for (const s of structXml.match(/<s\b[^>]*>[\s\S]*?<\/s>/g) || []) {
    const keys = (s.match(/<k\b[^>]*>/g) || []).map((k) => attr(k, "n"));
    structs.push(Math.max(0, keys.indexOf("_rvRel:LocalImageIdentifier")));
  }

  const relIds = (relXml.match(/<rel\b[^>]*>/g) || []).map((t) => attr(t, "r:id") || "");
  const rels = await readRels(zip, relPath);
  const relTarget = new Map(rels.map((r) => [r.id, r.target]));

  // metadata.xml: vm → rich value index. Çoğu dosyada vm = index + 1.
  const metaXml = (await zip.file("xl/metadata.xml")?.async("string")) || "";
  const futureRv = (metaXml.match(/<xlrd:rvb\b[^>]*>/g) || []).map((t) => Number(attr(t, "i")));
  const valueBlocks = metaXml.match(/<valueMetadata\b[\s\S]*?<\/valueMetadata>/)?.[0] || "";
  const vmToRv: number[] = [];
  for (const bk of valueBlocks.match(/<bk>[\s\S]*?<\/bk>/g) || []) {
    const rc = bk.match(/<rc\b[^>]*>/)?.[0];
    const v = rc ? Number(attr(rc, "v")) : NaN;
    vmToRv.push(!isNaN(v) && futureRv[v] !== undefined ? futureRv[v] : vmToRv.length);
  }

  const rvs = rvXml.match(/<rv\b[^>]*>[\s\S]*?<\/rv>/g) || [];
  const rvToImage = async (rvIndex: number): Promise<string | null> => {
    const rv = rvs[rvIndex];
    if (!rv) return null;
    const s = Number(attr(rv.match(/<rv\b[^>]*>/)![0], "s") ?? 0);
    const values = (rv.match(/<v\b[^>]*>([\s\S]*?)<\/v>/g) || []).map((v) => v.replace(/<[^>]+>/g, ""));
    const relIndex = Number(values[structs[s] ?? 0]);
    const target = relTarget.get(relIds[relIndex]);
    return target ? media(target) : null;
  };

  const maxVm = Math.max(vmToRv.length, rvs.length);
  for (let vm = 1; vm <= maxVm; vm++) {
    const rvIndex = vmToRv[vm - 1] ?? vm - 1;
    const src = await rvToImage(rvIndex);
    if (src) result.set(vm, src);
  }
  return result;
}

/** WPS: cellimages.xml içindeki ad (ID_...) → resim */
async function loadWpsCellImages(
  zip: JSZip,
  media: (p: string) => Promise<string | null>
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const path = Object.keys(zip.files).find((f) => /^xl\/cellimages\.xml$/i.test(f));
  if (!path) return result;
  const xml = (await zip.file(path)?.async("string")) || "";
  const rels = await readRels(zip, path);
  const relMap = new Map(rels.map((r) => [r.id, r.target]));
  for (const block of xml.match(/<(?:\w+:)?cellImage\b[\s\S]*?<\/(?:\w+:)?cellImage>/g) || []) {
    const cNvPr = block.match(/<(?:\w+:)?cNvPr\b[^>]*>/)?.[0];
    const name = cNvPr ? attr(cNvPr, "name") : null;
    const embed = block.match(/<a:blip\b[^>]*\sr:embed\s*=\s*"([^"]+)"/)?.[1];
    const target = embed ? relMap.get(embed) : undefined;
    if (!name || !target) continue;
    const src = await media(target);
    if (src) result.set(name, src);
  }
  return result;
}

/**
 * Bir ürün satırı için resmi seçer: aynı satırda ve satırın tablo bandı
 * içindeki (sol kenardaki resim sütunu dahil) son resim. Yan yana tablolarda
 * soldaki ürünün resmi sağdakine (ve tersi) asla geçmez.
 */
export function pickRowImage(
  anchors: ImageAnchor[],
  row: number,
  colStart: number,
  colEnd: number
): string | null {
  let found: string | null = null;
  for (const a of anchors) {
    if (a.row === row && a.col >= colStart && a.col <= colEnd) found = a.src;
  }
  return found;
}
