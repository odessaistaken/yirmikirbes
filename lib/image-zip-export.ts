/**
 * Katalog görsellerini orijinal kalitesiyle (yeniden sıkıştırmadan) tek bir
 * ZIP dosyası olarak indirir. Görseller kategori klasörlerine, ürün adıyla
 * kaydedilir. Görsel baytları olduğu gibi kopyalanır; Next.js'in küçültülmüş
 * önizleme sürümleri değil, saklanan dosyanın kendisi indirilir.
 */

import JSZip from "jszip";

export interface ImageZipItem {
  url: string;
  name: string;
  folder?: string;
  code?: string;
}

export interface ImageZipResult {
  added: number;
  failed: { name: string; url: string }[];
}

const TR_MAP: Record<string, string> = {
  ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u",
  Ç: "C", Ğ: "G", İ: "I", Ö: "O", Ş: "S", Ü: "U",
};

const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

/** Dosya/klasör adı olarak güvenli, Türkçe karakterleri sadeleştirilmiş metin. */
export function safeFileName(input: string | undefined, fallback = "urun"): string {
  const s = (input || "")
    .replace(/[çğıöşüÇĞİÖŞÜ]/g, (ch) => TR_MAP[ch] || ch)
    .replace(/[^A-Za-z0-9 ._()-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 90)
    .trim();
  return s || fallback;
}

/** MIME tipinden ya da URL'den dosya uzantısı çıkarır. */
export function guessExtension(url: string, mime?: string | null): string {
  const m = (mime || "").split(";")[0].trim().toLowerCase();
  if (m && MIME_EXT[m]) return MIME_EXT[m];
  if (url.startsWith("data:")) {
    const dm = url.slice(5, url.indexOf(";")).toLowerCase();
    if (MIME_EXT[dm]) return MIME_EXT[dm];
  }
  const path = url.split(/[?#]/)[0];
  const match = path.match(/\.([a-zA-Z0-9]{2,5})$/);
  if (match) {
    const ext = match[1].toLowerCase();
    return ext === "jpeg" ? "jpg" : ext;
  }
  return "jpg";
}

/** Aynı ada sahip dosyalar için " (2)", " (3)" ekleyerek benzersiz yol üretir. */
export function uniquePath(base: string, ext: string, used: Set<string>): string {
  let candidate = `${base}.${ext}`;
  let i = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base} (${i}).${ext}`;
    i++;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/**
 * Verilen görselleri indirip ZIP'e ekler ve tarayıcıda indirme başlatır.
 * İndirilemeyen görseller atlanır ve sonuçta listelenir.
 */
export async function downloadImagesAsZip(
  items: ImageZipItem[],
  zipName: string,
  onProgress?: (done: number, total: number) => void
): Promise<ImageZipResult> {
  const zip = new JSZip();
  const used = new Set<string>();
  const failed: ImageZipResult["failed"] = [];
  const valid = items.filter((it) => it.url && !it.url.endsWith("/resimler/logo.png"));
  let done = 0;
  let added = 0;

  const queue = [...valid];
  const worker = async () => {
    while (queue.length) {
      const item = queue.shift()!;
      try {
        const blob = await fetchBlob(item.url);
        const ext = guessExtension(item.url, blob.type);
        const folder = item.folder ? `${safeFileName(item.folder, "Diger")}/` : "";
        const base =
          folder + safeFileName(item.name) + (item.code ? ` - ${safeFileName(item.code, "")}` : "");
        // STORE: görseller zaten sıkıştırılmış; yeniden sıkıştırma kaliteyi değil sadece süreyi etkiler.
        zip.file(uniquePath(base.replace(/ - $/, ""), ext, used), blob, { compression: "STORE" });
        added++;
      } catch {
        failed.push({ name: item.name, url: item.url.startsWith("data:") ? "(gömülü görsel)" : item.url });
      }
      done++;
      onProgress?.(done, valid.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, valid.length || 1) }, worker));

  if (failed.length) {
    zip.file(
      "_indirilemeyenler.txt",
      failed.map((f) => `${f.name}\t${f.url}`).join("\n")
    );
  }

  const content = await zip.generateAsync({ type: "blob", compression: "STORE" });
  const href = URL.createObjectURL(content);
  const a = document.createElement("a");
  a.href = href;
  a.download = zipName.endsWith(".zip") ? zipName : `${zipName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);

  return { added, failed };
}
