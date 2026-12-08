import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Category, Product } from "@/lib/types";

vi.mock("@/lib/firestore-collections", () => ({
  getActiveCategories: vi.fn(),
  getProducts: vi.fn(),
  addProduct: vi.fn(),
  updateProduct: vi.fn(),
  deleteProduct: vi.fn(),
  cloneProduct: vi.fn(),
}));

import { getActiveCategories, getProducts } from "@/lib/firestore-collections";
import { getCatalogCategories, getCatalogProducts } from "@/lib/catalog-service";
import { getCategoryRank, sortCategories } from "@/lib/category-order";
import { CATEGORIES, PRODUCTS } from "@/lib/mock-data";

const mockedCategories = vi.mocked(getActiveCategories);
const mockedProducts = vi.mocked(getProducts);

function product(over: Partial<Product>): Product {
  return {
    id: "p",
    name: "Ürün",
    code: "X-1",
    codeGroup: "",
    categoryId: "",
    categoryName: "",
    categorySlug: "",
    price: 0,
    vatRate: 20,
    order: 1,
    description: "",
    imageUrl: "",
    isActive: true,
    tags: [],
    ...over,
  };
}

function category(over: Partial<Category>): Category {
  return { id: "c", name: "Kategori", slug: "kategori", imageUrl: "", order: 1, isActive: true, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("getCatalogCategories", () => {
  it("Firestore kategorilerini pasifleri eleyip marka sırasına göre döner", async () => {
    mockedCategories.mockResolvedValue([
      category({ id: "k", name: "Kruvasan", slug: "kruvasan" }),
      category({ id: "x", name: "Gizli", slug: "gizli", isActive: false }),
      category({ id: "cat-8", name: "Pastalar", slug: "pastalar" }),
    ]);

    const cats = await getCatalogCategories();
    expect(cats.map((c) => c.slug)).toEqual(["pastalar", "kruvasan"]);
  });

  it("Firestore boş dönerse mock kategorilere düşer", async () => {
    mockedCategories.mockResolvedValue([]);
    const cats = await getCatalogCategories();
    expect(cats.length).toBe(CATEGORIES.filter((c) => c.isActive !== false).length);
    expect(cats.every((c) => c.isActive !== false)).toBe(true);
  });

  it("Firestore hata verirse mock kategorilere düşer", async () => {
    mockedCategories.mockRejectedValue(new Error("offline"));
    const cats = await getCatalogCategories();
    expect(cats.length).toBeGreaterThan(0);
    expect(cats[0].slug).toBe("pastalar");
  });
});

describe("getCatalogProducts", () => {
  it("pasif ürünleri listelemez ve kategori sırasına göre dizer", async () => {
    mockedProducts.mockResolvedValue([
      product({ id: "1", name: "Sade Kruvasan", categoryId: "cat-kruvasan", categorySlug: "kruvasan" }),
      product({ id: "2", name: "Pasif", isActive: false, categorySlug: "kruvasan" }),
      product({ id: "3", name: "Linzer", categoryId: "cat-9", categorySlug: "taze-butik-pastalar" }),
    ]);

    const prods = await getCatalogProducts();
    expect(prods.map((p) => p.id)).toEqual(["3", "1"]);
  });

  it("Firestore erişilemezse mock ürün listesine düşer", async () => {
    mockedProducts.mockRejectedValue(new Error("offline"));
    const prods = await getCatalogProducts();
    expect(prods).toHaveLength(PRODUCTS.length);
  });
});

describe("category-order", () => {
  it("bilinmeyen kategoriler en sona gider", () => {
    expect(getCategoryRank(null)).toBe(9999);
    const sorted = sortCategories([
      category({ id: "z", name: "Zzz Bilinmeyen", slug: "zzz" }),
      category({ id: "cat-8", name: "Pastalar", slug: "pastalar" }),
    ]);
    expect(sorted[0].slug).toBe("pastalar");
  });
});
