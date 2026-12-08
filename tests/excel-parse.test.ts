import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { buildSheetTable, insertImageColumn, scoreHeaderRow } from "@/lib/excel-parse";
import { detectRowFields } from "@/lib/excel-import-service";

function readFirstSheet(fileName: string): unknown[][] {
  const buf = readFileSync(path.join(__dirname, "..", "public", "excel", fileName));
  const wb = XLSX.read(buf);
  return XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], {
    header: 1,
    defval: "",
  });
}

describe("scoreHeaderRow", () => {
  it("başlık kelimeleri içeren satırı yüksek puanlar", () => {
    expect(scoreHeaderRow(["ÜRÜN ADI", "MİKTAR", "SATIŞ FİYATI"])).toBeGreaterThan(0);
    expect(scoreHeaderRow(["urun adi", "miktar", "fiyat"])).toBe(30);
  });

  it("sayısal veri satırını cezalandırır", () => {
    expect(scoreHeaderRow(["LİNZER", 9, 1305, 145])).toBeLessThan(0);
  });

  it("boş ve dipnot satırlarını eler", () => {
    expect(scoreHeaderRow(["", null, undefined])).toBe(-100);
    expect(scoreHeaderRow(["***BUZDOLABINDA SAKLAYINIZ"])).toBe(-100);
    expect(scoreHeaderRow(["Not: fiyatlara KDV dahildir"])).toBe(-100);
  });
});

describe("buildSheetTable", () => {
  it("boş girdide boş tablo döner", () => {
    expect(buildSheetTable([])).toEqual({ columns: [], rows: [] });
  });

  it("başlığı bulur, boş sütunları ve dipnotları atar, değerleri kırpar", () => {
    const raw: unknown[][] = [
      ["", "", "", ""],
      ["", "ÜRÜN ADI", "FİYAT", ""],
      ["", "  Çilekli Pasta ", 120, ""],
      ["", "", "", ""],
      ["", "Limonlu Pasta", 95, ""],
      ["", "***BUZDOLABINDA SAKLAYINIZ", "", ""],
    ];
    const { columns, rows } = buildSheetTable(raw);
    expect(columns).toEqual(["ÜRÜN ADI", "FİYAT"]);
    expect(rows).toEqual([
      { sourceIndex: 2, data: { "ÜRÜN ADI": "Çilekli Pasta", FİYAT: 120 } },
      { sourceIndex: 4, data: { "ÜRÜN ADI": "Limonlu Pasta", FİYAT: 95 } },
    ]);
  });

  it("tekrar eden başlıkları benzersizleştirir (iki sütunlu fiyat listeleri)", () => {
    const raw: unknown[][] = [
      ["ÜRÜN ADI", "FİYAT", "", "ÜRÜN ADI", "FİYAT"],
      ["A", 1, "", "B", 2],
    ];
    expect(buildSheetTable(raw).columns).toEqual(["ÜRÜN ADI", "FİYAT", "ÜRÜN ADI_2", "FİYAT_2"]);
  });

  it("başlık yoksa isimsiz sütunlara No / Sütun_N adı verir", () => {
    const raw: unknown[][] = [
      [1, 2.5, 3],
      [2, 4.5, 6],
    ];
    const { columns, rows } = buildSheetTable(raw);
    expect(columns).toEqual(["No", "Sütun_2", "Sütun_3"]);
    expect(rows).toHaveLength(2);
    expect(rows[0].sourceIndex).toBe(0);
  });
});

describe("insertImageColumn", () => {
  it("resim yoksa sütunlara dokunmaz", () => {
    expect(insertImageColumn(["No", "Ad"], false)).toEqual(["No", "Ad"]);
  });
  it("Görsel'i No sütunundan sonra, yoksa başa ekler", () => {
    expect(insertImageColumn(["No", "Ad"], true)).toEqual(["No", "Görsel", "Ad"]);
    expect(insertImageColumn(["Ad", "Fiyat"], true)).toEqual(["Görsel", "Ad", "Fiyat"]);
    expect(insertImageColumn(["Görsel", "Ad"], true)).toEqual(["Görsel", "Ad"]);
  });
});

describe("gerçek Excel dosyaları", () => {
  it("Butik Pastalar: başlık satırını ve ürünleri doğru okur", () => {
    const { columns, rows } = buildSheetTable(readFirstSheet("2-BUTİK PASTALAR.xlsx"));
    expect(columns).toContain("ÜRÜN ADI");
    expect(columns).toContain("KUTU SATIŞ FİYATI");
    expect(columns).toContain("ÜRÜN ADI_2");
    expect(rows[0].data["ÜRÜN ADI"]).toBe("LİNZER ÇİKOLATALI");
    expect(rows[0].data["KUTU SATIŞ FİYATI"]).toBe(1305);

    const detected = detectRowFields(rows[0].data, columns);
    expect(detected.title).toBe("LİNZER ÇİKOLATALI");
    expect(detected.price).toBe(1305);
  });

  it("DaVinci: boş üst satırları atlayıp başlığı bulur", () => {
    const { columns, rows } = buildSheetTable(readFirstSheet("3-DAVİNCİ ŞURUP PÜRE SOS.xlsx"));
    expect(columns).toEqual(
      expect.arrayContaining(["DA VİNCİ ŞURUP", "MİKTAR", "SATIŞ FİYATI", "KDV ORANI", "DA VİNCİ ŞURUP_2"])
    );
    expect(rows[0].sourceIndex).toBe(3);

    const detected = detectRowFields(rows[0].data, columns);
    expect(detected.title).toBe("ACI PORTAKAL (BITTER ORANGE)");
    expect(detected.price).toBe(668);
  });

  it("tüm örnek dosyalar hatasız ayrıştırılır ve satır üretir", () => {
    const dir = path.join(__dirname, "..", "public", "excel");
    const files = readdirSync(dir).filter((f: string) => f.endsWith(".xlsx"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const { columns, rows } = buildSheetTable(readFirstSheet(f));
      expect(columns.length, f).toBeGreaterThan(0);
      expect(rows.length, f).toBeGreaterThan(0);
      expect(new Set(columns.map((c) => c.toLowerCase())).size, f).toBe(columns.length);
    }
  });
});

describe("detectRowFields", () => {
  it("Türkçe sütun adlarından alanları eşler", () => {
    const row = {
      "Ürün Kodu": "PT-01",
      "Ürün Adı": "Frambuazlı Cheesecake",
      Kategori: "Butik Pastalar",
      Fiyat: 240,
      Açıklama: "Taze frambuaz",
      Görsel: "https://example.com/a.jpg",
    };
    const d = detectRowFields(row);
    expect(d).toMatchObject({
      title: "Frambuazlı Cheesecake",
      code: "PT-01",
      category: "Butik Pastalar",
      price: 240,
      description: "Taze frambuaz",
      imageUrl: "https://example.com/a.jpg",
    });
    expect(d.keys.titleKey).toBe("Ürün Adı");
  });

  it("görsel sütunu adı yoksa URL değerinden tanır", () => {
    const d = detectRowFields({ Ad: "Kruvasan", Link: "/resimler/kruvasan.webp" });
    expect(d.imageUrl).toBe("/resimler/kruvasan.webp");
    expect(d.keys.imageKey).toBe("Link");
  });

  it("başlık bulunamazsa varsayılan ad ve anahtarlar kullanılır", () => {
    const d = detectRowFields({ x: 1, y: 2 });
    expect(d.title).toBe("İsimsiz Ürün");
    expect(d.keys.priceKey).toBe("Fiyat");
  });
});
