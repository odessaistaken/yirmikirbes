import { describe, expect, it } from "vitest";
import {
  PRODUCTS,
  getBrandProducts,
  getProductById,
  getRelatedProducts,
  searchProducts,
} from "@/lib/mock-data";

const sample = PRODUCTS.find((p) => p.isActive && p.codeGroup)!;

describe("ürün detayı (mock veri yedeği)", () => {
  it("ürün kimlikleri benzersizdir", () => {
    const ids = PRODUCTS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("her ürün detay sayfası için gerekli alanlara sahiptir", () => {
    for (const p of PRODUCTS) {
      expect(p.id, JSON.stringify(p)).toBeTruthy();
      expect(p.name.trim(), p.id).not.toBe("");
      expect(typeof p.price, p.id).toBe("number");
      expect(Array.isArray(p.tags), p.id).toBe(true);
    }
  });

  it("getProductById ürünü bulur, bilinmeyen id için undefined döner", () => {
    expect(getProductById(sample.id)).toBe(sample);
    expect(getProductById("olmayan-urun")).toBeUndefined();
  });

  it("benzer ürünler aynı kategoriden gelir, ürünün kendisini ve pasifleri içermez", () => {
    const related = getRelatedProducts(sample, 5);
    expect(related.length).toBeLessThanOrEqual(5);
    for (const r of related) {
      expect(r.id).not.toBe(sample.id);
      expect(r.isActive).toBe(true);
      expect(r.categoryId === sample.categoryId || r.categorySlug === sample.categorySlug).toBe(true);
    }
  });

  it("markanın diğer ürünleri aynı codeGroup'tan gelir", () => {
    const brand = getBrandProducts(sample.id);
    expect(brand.length).toBeLessThanOrEqual(8);
    for (const b of brand) {
      expect(b.id).not.toBe(sample.id);
      expect(b.codeGroup.toLowerCase()).toBe(sample.codeGroup.toLowerCase());
    }
    expect(getBrandProducts({ ...sample, codeGroup: "" })).toEqual([]);
  });

  it("arama ad ve kodda büyük/küçük harf duyarsız çalışır", () => {
    const hits = searchProducts(sample.code.toUpperCase());
    expect(hits.map((p) => p.id)).toContain(sample.id);
  });
});
