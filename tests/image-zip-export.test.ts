import { describe, it, expect } from "vitest";
import { safeFileName, guessExtension, uniquePath } from "@/lib/image-zip-export";

describe("image-zip-export yardımcıları", () => {
  it("Türkçe karakterleri sadeleştirip güvenli dosya adı üretir", () => {
    expect(safeFileName("Çikolatalı Şurup / 1L")).toBe("Cikolatali Surup 1L");
    expect(safeFileName("  ")).toBe("urun");
    expect(safeFileName("..gizli")).toBe("gizli");
  });

  it("uzantıyı MIME, data URL veya yoldan çıkarır", () => {
    expect(guessExtension("/resimler/a.JPEG")).toBe("jpg");
    expect(guessExtension("https://x/y.webp?alt=media&token=1")).toBe("webp");
    expect(guessExtension("data:image/png;base64,AAA")).toBe("png");
    expect(guessExtension("https://x/y", "image/webp")).toBe("webp");
    expect(guessExtension("https://x/y")).toBe("jpg");
  });

  it("aynı ad için numaralı benzersiz yol üretir", () => {
    const used = new Set<string>();
    expect(uniquePath("Kat/Urun", "jpg", used)).toBe("Kat/Urun.jpg");
    expect(uniquePath("Kat/urun", "jpg", used)).toBe("Kat/urun (2).jpg");
  });
});
