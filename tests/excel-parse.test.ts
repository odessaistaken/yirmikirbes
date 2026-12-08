import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  buildSheetTable,
  decodeCsv,
  gridFromRows,
  insertImageColumn,
  parseSheetGrid,
  readWorkbook,
  scoreHeaderRow,
  sheetToGrid,
} from "@/lib/excel-parse";
import { extractExcelEmbeddedImages, fixDataUriMime, prepareImageForStorage } from "@/lib/excel-image-extractor";
import { naturalCompare, parseExcelFile, type ParsedExcelData } from "@/lib/excel-workbook";
import { chunkRows, detectRowFields } from "@/lib/excel-import-service";

const EXCEL_DIR = path.join(__dirname, "..", "public", "excel");

function readFile(fileName: string): Buffer {
  return readFileSync(path.join(EXCEL_DIR, fileName));
}

async function parseOne(fileName: string): Promise<ParsedExcelData> {
  const res = await parseExcelFile(readFile(fileName), fileName);
  expect(res).toHaveLength(1);
  return res[0];
}

const names = (d: ParsedExcelData) => d.rows.map((r) => r["ÜRÜN ADI"]);

describe("scoreHeaderRow", () => {
  it("başlık kelimeleri içeren satırı yüksek puanlar (büyük İ dahil)", () => {
    expect(scoreHeaderRow(["ÜRÜN ADI", "MİKTAR", "SATIŞ FİYATI"])).toBe(30);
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

describe("parseSheetGrid", () => {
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
    const parsed = parseSheetGrid(gridFromRows(raw));
    expect(parsed.columns).toEqual(["ÜRÜN ADI", "FİYAT"]);
    expect(parsed.rows.map((r) => [r.sourceRow, r.data])).toEqual([
      [2, { "ÜRÜN ADI": "Çilekli Pasta", FİYAT: 120 }],
      [4, { "ÜRÜN ADI": "Limonlu Pasta", FİYAT: 95 }],
    ]);
    expect(parsed.notes).toEqual(["***BUZDOLABINDA SAKLAYINIZ"]);
    expect(parsed.unassigned).toEqual([]);
  });

  it("yan yana iki tabloyu ayrı ürünler olarak, önce soldaki sonra sağdaki sırayla okur", () => {
    const raw: unknown[][] = [
      ["ÜRÜN ADI", "FİYAT", "", "ÜRÜN ADI", "FİYAT"],
      ["A", 1, "", "C", 3],
      ["B", 2, "", "D", 4],
    ];
    const parsed = parseSheetGrid(gridFromRows(raw));
    expect(parsed.columns).toEqual(["ÜRÜN ADI", "FİYAT"]);
    expect(parsed.rows.map((r) => r.data)).toEqual([
      { "ÜRÜN ADI": "A", FİYAT: 1 },
      { "ÜRÜN ADI": "B", FİYAT: 2 },
      { "ÜRÜN ADI": "C", FİYAT: 3 },
      { "ÜRÜN ADI": "D", FİYAT: 4 },
    ]);
  });

  it("birleştirilmiş ara başlıkları ürün değil bölüm olarak taşır", () => {
    const raw: unknown[][] = [
      ["ÜRÜN ADI", "MİKTAR", "FİYAT"],
      ["Espresso", "1000 GR", 1050],
      ["FİLTRE KAHVE", "", ""],
      ["Platinum", "1000 GR", 900],
    ];
    const merges = [{ s: { r: 2, c: 0 }, e: { r: 2, c: 2 } }];
    const parsed = parseSheetGrid(gridFromRows(raw, merges));
    expect(parsed.columns).toEqual(["Bölüm", "ÜRÜN ADI", "MİKTAR", "FİYAT"]);
    expect(parsed.rows.map((r) => [r.data["Bölüm"], r.data["ÜRÜN ADI"]])).toEqual([
      ["", "Espresso"],
      ["FİLTRE KAHVE", "Platinum"],
    ]);
  });

  it("birleştirilmemiş tek hücreli satırı (fiyatı olmayan ürün) kaybetmez", () => {
    const raw: unknown[][] = [
      ["ÜRÜN ADI", "MİKTAR", "FİYAT"],
      ["Espresso", "1000 GR", 1050],
      ["Yeni Ürün", "", ""],
    ];
    const parsed = parseSheetGrid(gridFromRows(raw));
    expect(parsed.rows.map((r) => r.data["ÜRÜN ADI"])).toEqual(["Espresso", "Yeni Ürün"]);
  });

  it("başlıksız blokta sıra numarasını No, diğerlerini içeriğe göre adlandırır", () => {
    const raw: unknown[][] = [
      [1, "Ananas", "700 ML", 300, 0.01],
      [2, "Badem", "700 ML", 310, 0.01],
    ];
    const parsed = parseSheetGrid(gridFromRows(raw));
    expect(parsed.columns).toEqual(["No", "ÜRÜN ADI", "MİKTAR", "FİYAT", "KDV ORANI"]);
    expect(parsed.rows).toHaveLength(2);
  });
});

describe("insertImageColumn", () => {
  it("resim yoksa sütunlara dokunmaz", () => {
    expect(insertImageColumn(["No", "Ad"], false)).toEqual(["No", "Ad"]);
  });
  it("Görsel'i No sütunundan sonra, yoksa Bölüm'den sonra/başa ekler", () => {
    expect(insertImageColumn(["No", "Ad"], true)).toEqual(["No", "Görsel", "Ad"]);
    expect(insertImageColumn(["Ad", "Fiyat"], true)).toEqual(["Görsel", "Ad", "Fiyat"]);
    expect(insertImageColumn(["Bölüm", "Ad"], true)).toEqual(["Bölüm", "Görsel", "Ad"]);
    expect(insertImageColumn(["Görsel", "Ad"], true)).toEqual(["Görsel", "Ad"]);
  });
});

describe("hücre değerleri", () => {
  it("tarih biçimli hücreleri görünen metin olarak, baştaki sıfırları koruyarak okur", () => {
    const ws = XLSX.utils.aoa_to_sheet([["ÜRÜN ADI", "BARKOD", "TARİH"], ["X", 123, 45000]]);
    ws["B2"].z = "00000";
    ws["C2"].z = "dd.mm.yyyy";
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "S");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    const read = readWorkbook(buf, "t.xlsx");
    const grid = sheetToGrid(read.Sheets["S"]);
    expect(grid.cells[1]).toEqual(["X", "00123", "15.03.2023"]);
  });

  it("Windows-1254 (Türkçe) kodlu CSV'yi bozmadan okur", () => {
    const bytes = new Uint8Array([0xdc, 0x52, 0xdc, 0x4e]); // "ÜRÜN" windows-1254
    expect(decodeCsv(bytes)).toBe("ÜRÜN");
    const utf8 = new TextEncoder().encode("﻿ÇİLEK");
    expect(decodeCsv(utf8)).toBe("ÇİLEK");
  });

  it("CSV'de metinleri olduğu gibi korur (0123 → 0123)", async () => {
    const csv = new TextEncoder().encode("ÜRÜN ADI;KOD;FİYAT\nÇilek;0123;1.250,50\n");
    const [d] = await parseExcelFile(csv, "liste.csv");
    expect(d.rows).toEqual([{ "ÜRÜN ADI": "Çilek", KOD: "0123", FİYAT: "1.250,50" }]);
  });
});

describe("gerçek Excel dosyaları (public/excel)", () => {
  const files = readdirSync(EXCEL_DIR).filter((f) => f.endsWith(".xlsx"));

  it("13 dosyanın hepsinde her dolu hücre bir ürüne, başlığa veya dipnota yerleşir", async () => {
    expect(files.length).toBe(13);
    const counts: Record<string, number> = {};
    for (const f of files) {
      const res = await parseExcelFile(readFile(f), f);
      for (const d of res) {
        expect(d.unassignedCells, `${f} › ${d.sheetName}`).toEqual([]);
        expect(new Set(d.columns.map((c) => c.toLocaleLowerCase("tr"))).size, f).toBe(d.columns.length);
        counts[f] = d.rows.length;
      }
    }
    expect(counts).toEqual({
      "1-DONUK PASTALAR.xlsx": 51,
      "2-BUTİK PASTALAR.xlsx": 35,
      "3-DAVİNCİ ŞURUP PÜRE SOS.xlsx": 70,
      "4-NONNO ŞURUP PÜRE.xlsx": 65,
      "5-EASY MİX KOKTEYL.xlsx": 124,
      "6-KAHVE MİLKSHAKE.xlsx": 40,
      "7-WAFFLE-ÇİKOLATA.xlsx": 56,
      "8-KRUVASAN.xlsx": 7,
      "9-SANDİVİÇLER.xlsx": 24,
      "10-KONSANTRE İÇECEKLER.xlsx": 5,
      "11- KEKLER.xlsx": 7,
      "12-BİTKİ ÇAYLARI.xlsx": 12,
      "MONTE CRİSTO.xlsx": 76,
    });
  });

  it("Donuk Pastalar: sıra korunur ve resimler bir satır kaymaz", async () => {
    const d = await parseOne("1-DONUK PASTALAR.xlsx");
    expect(d.rows.map((r) => r["NO"])).toEqual(Array.from({ length: 51 }, (_, i) => i + 1));
    expect(names(d).slice(0, 3)).toEqual(["FRAMBUAZLI CHEESCAKE", "LİMONLU CHEESCAKE", "LOTUS CHEESCAKE"]);

    const img = await extractExcelEmbeddedImages(readFile("1-DONUK PASTALAR.xlsx"), "Sayfa1");
    // Excel'de 4. satır (0 tabanlı 3) = ilk ürün
    const firstProductImage = img.anchors.filter((a) => a.row === 3).pop()!.src;
    expect(d.rows[0]["Görsel"]).toBe(firstProductImage);
    expect(d.extractedImagesCount).toBe(51);
  });

  it("Butik Pastalar: sağdaki CHEESCAKE ve CUP tabloları kaybolmaz, okuma sırasıyla gelir", async () => {
    const d = await parseOne("2-BUTİK PASTALAR.xlsx");
    const n = names(d);
    expect(n[0]).toBe("LİNZER ÇİKOLATALI");
    const cheese = n.indexOf("CHEESCAKE ORMAN");
    expect(cheese).toBe(20); // soldaki 20 üründen hemen sonra
    expect(d.rows[cheese]["Bölüm"]).toBe("CHEESCAKE GRUBU");
    expect(d.rows[cheese]["KUTU SATIŞ FİYATI"]).toBe(2240);

    const detected = detectRowFields(d.rows[0], d.columns);
    expect(detected.title).toBe("LİNZER ÇİKOLATALI");
    expect(detected.price).toBe(1305);
  });

  it("DaVinci: 6 tablo, ürün adı başlığı grup adı olarak taşınır, yan yana resimler karışmaz", async () => {
    const d = await parseOne("3-DAVİNCİ ŞURUP PÜRE SOS.xlsx");
    expect(d.columns).toEqual(["Bölüm", "Görsel", "ÜRÜN ADI", "MİKTAR", "SATIŞ FİYATI", "KDV ORANI"]);
    const n = names(d);
    expect(n[0]).toBe("ACI PORTAKAL (BITTER ORANGE)");
    expect(n[17]).toBe("NANE (MİNT)"); // sağ sütundaki şuruplar soldakilerden sonra
    expect(d.rows[17]["Bölüm"]).toBe("DA VİNCİ ŞURUP");
    expect(d.rows[0]["Görsel"]).not.toBe(d.rows[17]["Görsel"]);
    expect(new Set(d.rows.map((r) => r["Bölüm"]))).toEqual(
      new Set([
        "DA VİNCİ ŞURUP",
        "DA VİNCİ BAR SOSLAR",
        "MDG - KRATER PÜRELER  (DAVİNCİNİN EKONEMİK  ÜRÜNLERİ )                                                      ADET İLE SATIYORUZ",
        "DA VİNCİ PÜRELER",
        "DA VİNCİ DİĞER ÜRÜNLER",
      ])
    );
    expect(n[n.length - 1]).toBe("SOS STANDI");
    expect(d.rows.every((r) => r["Görsel"])).toBe(true);
  });

  it("Kahve: ara başlıklar bölüm olur, ikinci tablo ve dipnot doğru ayrılır", async () => {
    const d = await parseOne("6-KAHVE MİLKSHAKE.xlsx");
    const bySection = (s: string) => d.rows.filter((r) => r["Bölüm"] === s).map((r) => r["ÜRÜN ADI"]);
    expect(bySection("FİLTRE KAHVE")).toEqual(["PLATİNUM", "PREMİUM", "MOENA", "NONNO"]);
    expect(bySection("FRAPPE")).toEqual(["KLASİK"]);
    expect(names(d).slice(-2)).toEqual(["SPREY KREMA***", "LOKUM ÇİKOLATA KAPLI NARLI"]);
    expect(d.rows[d.rows.length - 1]["KOLİ FİYATI"]).toBe(2940);
    expect(d.notes).toEqual(["***MİLKSHAKE KULANANLARA SORULMALI"]);
  });

  it("Waffle: başlıksız sıra no sütunu, alt tablolar ve dikey birleştirilmiş resim", async () => {
    const d = await parseOne("7-WAFFLE-ÇİKOLATA.xlsx");
    expect(d.rows.slice(0, 9).map((r) => r["No"])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const sel = d.rows.find((r) => r["ÜRÜN ADI"] === "SÜTLÜ")!;
    expect(sel["Bölüm"]).toBe("CALLEİ ŞELALE SÜTLÜ- FÖNDÜ-CHORRU");
    expect(sel["CİNSİ"]).toBe("TENEKE");
    const gioretto = d.rows.find((r) => r["ÜRÜN ADI"] === "GİORETTO")!;
    expect(gioretto["Görsel"]).toBeTruthy();
    expect(names(d).at(-1)).toBe("VERMİCELLİ KARIŞIK");
  });

  it("Monte Cristo: başlık satırı olmayan dosyada sütunlar anlamlı adlandırılır", async () => {
    const d = await parseOne("MONTE CRİSTO.xlsx");
    expect(d.columns).toEqual(["Bölüm", "ÜRÜN ADI", "MİKTAR", "FİYAT", "KDV ORANI"]);
    expect(d.rows[0]).toEqual({
      Bölüm: "MONTE CRİSTO ŞURUPLAR",
      "ÜRÜN ADI": "ANANAS",
      MİKTAR: "700 ML",
      FİYAT: 300,
      "KDV ORANI": 0.01,
    });
    expect(names(d)[47]).toBe("KARPUZ"); // sağ blok
    expect(detectRowFields(d.rows[0], d.columns).price).toBe(300);
  });

  it("Nonno: sağdaki tablonun başlığı soldakine karışmaz", async () => {
    const d = await parseOne("4-NONNO ŞURUP PÜRE.xlsx");
    expect(d.rows[0]["Bölüm"]).toBe("NONNO ŞURUP");
    expect(d.rows[40]["Bölüm"]).toBe("NONNO PÜRE");
    expect(d.rows[40]["ÜRÜN ADI"]).toBe("ANANAS");
    expect(d.rows[40]["MİKTAR"]).toBe("750 GR");
  });
});

describe("çoklu sayfa ve dosya sırası", () => {
  it("bir dosyadaki tüm sayfaları sırasıyla okur", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["ÜRÜN ADI", "FİYAT"], ["A", 1]]), "Birinci");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["ÜRÜN ADI", "FİYAT"], ["B", 2]]), "İkinci");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    const res = await parseExcelFile(buf, "iki.xlsx");
    expect(res.map((r) => [r.sheetName, r.rows[0]["ÜRÜN ADI"]])).toEqual([
      ["Birinci", "A"],
      ["İkinci", "B"],
    ]);
  });

  it("dosyaları doğal sırayla dizer (2 < 10)", () => {
    const list = ["10-KONSANTRE.xlsx", "2-BUTİK.xlsx", "1-DONUK.xlsx", "11- KEKLER.xlsx"];
    expect([...list].sort(naturalCompare)).toEqual([
      "1-DONUK.xlsx",
      "2-BUTİK.xlsx",
      "10-KONSANTRE.xlsx",
      "11- KEKLER.xlsx",
    ]);
  });
});

describe("hücre içine yerleştirilmiş resimler", () => {
  async function buildWorkbookZip(): Promise<JSZip> {
    const ws = XLSX.utils.aoa_to_sheet([["ÜRÜN ADI", "GÖRSEL", "FİYAT"], ["Çilek", "", 10]]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Ürünler");
    return JSZip.loadAsync(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
  }
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );

  it("Excel 365 'Hücreye Yerleştir' (richData) resmini doğru hücreye bağlar", async () => {
    const zip = await buildWorkbookZip();
    const sheetPath = "xl/worksheets/sheet1.xml";
    let sheet = await zip.file(sheetPath)!.async("string");
    sheet = sheet.replace(/<c r="B2"[^>]*?(\/>|>.*?<\/c>)/, '<c r="B2" t="e" vm="1"><v>#VALUE!</v></c>');
    if (!sheet.includes('r="B2"')) sheet = sheet.replace('<c r="C2"', '<c r="B2" t="e" vm="1"><v>#VALUE!</v></c><c r="C2"');
    zip.file(sheetPath, sheet);
    zip.file("xl/media/image1.png", PNG);
    zip.file(
      "xl/richData/rdrichvalue.xml",
      '<rvData xmlns="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata" count="1"><rv s="0"><v>0</v><v>5</v></rv></rvData>'
    );
    zip.file(
      "xl/richData/rdrichvaluestructure.xml",
      '<rvStructures count="1"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/></s></rvStructures>'
    );
    zip.file(
      "xl/richData/richValueRel.xml",
      '<richValueRels xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><rel r:id="rId1"/></richValueRels>'
    );
    zip.file(
      "xl/richData/_rels/richValueRel.xml.rels",
      '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>'
    );
    const buf = await zip.generateAsync({ type: "uint8array" });

    const img = await extractExcelEmbeddedImages(buf, "Ürünler");
    expect(img.anchors).toHaveLength(1);
    expect(img.anchors[0]).toMatchObject({ row: 1, col: 1, inCell: true });

    const [d] = await parseExcelFile(buf, "hucre.xlsx");
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0]["ÜRÜN ADI"]).toBe("Çilek");
    expect(String(d.rows[0]["GÖRSEL"])).toMatch(/^data:image\/png;base64,/);
    expect(d.columns).toEqual(["ÜRÜN ADI", "GÖRSEL", "FİYAT"]);
  });

  it("başka sayfanın resimlerini bu sayfaya karıştırmaz", async () => {
    const img = await extractExcelEmbeddedImages(readFile("1-DONUK PASTALAR.xlsx"), "Olmayan Sayfa");
    expect(img.anchors).toEqual([]);
  });
});

describe("resim kalitesi", () => {
  it("Excel'deki orijinal resim bayt bayt korunur (küçültme/yeniden sıkıştırma yok)", async () => {
    const d = await parseOne("2-BUTİK PASTALAR.xlsx");
    const zip = await JSZip.loadAsync(readFile("2-BUTİK PASTALAR.xlsx"));
    const originals = new Set<string>();
    for (const name of Object.keys(zip.files).filter((n) => n.startsWith("xl/media/"))) {
      originals.add(await zip.file(name)!.async("base64"));
    }
    for (const row of d.rows) {
      const stored = await prepareImageForStorage(String(row["Görsel"]));
      expect(originals.has(stored.split(",")[1])).toBe(true);
    }
  });

  it("uzantısı yanlış resimlerin türünü içerikten düzeltir", () => {
    expect(fixDataUriMime("data:image/jpeg;base64,UklGRhAAAABXRUJQ")).toBe("data:image/webp;base64,UklGRhAAAABXRUJQ");
    expect(fixDataUriMime("data:image/png;base64,/9j/4AAQ")).toBe("data:image/jpeg;base64,/9j/4AAQ");
  });
});

describe("Firestore parçalama", () => {
  it("satırları sırayı bozmadan boyut sınırına göre böler", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ i, img: "x".repeat(30_000) }));
    const chunks = chunkRows(rows, 100_000);
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.flat().map((r) => r.i)).toEqual(rows.map((r) => r.i));
    expect(chunks.every((c) => JSON.stringify(c).length < 100_000 || c.length === 1)).toBe(true);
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

  it("Bölüm sütununu kategori olarak kullanır", () => {
    const d = detectRowFields({ Bölüm: "FİLTRE KAHVE", "ÜRÜN ADI": "MOENA", FİYAT: 850 });
    expect(d.category).toBe("FİLTRE KAHVE");
    expect(d.title).toBe("MOENA");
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
