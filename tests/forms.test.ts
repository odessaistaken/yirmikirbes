import { describe, expect, it } from "vitest";
import { contactSchema, inquirySchema, loginSchema, registerSchema } from "@/lib/validation/forms";

function errorsOf(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return Object.fromEntries((result.error?.issues ?? []).map((i) => [i.path.join("."), i.message]));
}

const validInquiry = {
  name: "Ayşe Yılmaz",
  company: "Tatlı Kafe",
  email: "ayse@example.com",
  phone: "0532 123 45 67",
};

describe("talep formu (inquirySchema)", () => {
  it("geçerli talebi kabul eder; adet ve mesaj opsiyoneldir", () => {
    expect(inquirySchema.safeParse(validInquiry).success).toBe(true);
    expect(inquirySchema.safeParse({ ...validInquiry, quantity: "10 koli", message: "Merhaba" }).success).toBe(true);
  });

  it("eksik/hatalı alanlar için Türkçe hata mesajı verir", () => {
    const r = inquirySchema.safeParse({ name: "A", company: "", email: "gecersiz", phone: "123" });
    expect(r.success).toBe(false);
    expect(errorsOf(r)).toEqual({
      name: "Ad en az 2 karakter olmalıdır",
      company: "Firma adı gereklidir",
      email: "Geçerli bir e-posta girin",
      phone: "Geçerli bir telefon girin",
    });
  });
});

describe("iletişim formu (contactSchema)", () => {
  const valid = { ...validInquiry, subject: "Fiyat", message: "Toptan fiyat listesi rica ediyorum." };

  it("geçerli mesajı kabul eder", () => {
    expect(contactSchema.safeParse(valid).success).toBe(true);
  });

  it("konu zorunlu, mesaj en az 20 karakter", () => {
    const r = contactSchema.safeParse({ ...valid, subject: "", message: "kısa" });
    expect(errorsOf(r)).toEqual({
      subject: "Talep konusu seçiniz",
      message: "En az 20 karakter giriniz",
    });
  });
});

describe("giriş formu (loginSchema)", () => {
  it("e-posta ve en az 6 karakterli şifre ister", () => {
    expect(loginSchema.safeParse({ email: "a@b.co", password: "123456" }).success).toBe(true);
    expect(errorsOf(loginSchema.safeParse({ email: "a@b", password: "123" }))).toEqual({
      email: "Geçerli bir e-posta girin",
      password: "Şifre en az 6 karakter olmalıdır",
    });
  });
});

describe("kayıt formu (registerSchema)", () => {
  const valid = { ...validInquiry, password: "gizli123", confirmPassword: "gizli123" };

  it("eşleşen şifrelerle kabul eder", () => {
    expect(registerSchema.safeParse(valid).success).toBe(true);
  });

  it("şifreler eşleşmezse confirmPassword alanında hata verir", () => {
    const r = registerSchema.safeParse({ ...valid, confirmPassword: "baska123" });
    expect(errorsOf(r)).toEqual({ confirmPassword: "Şifreler eşleşmiyor" });
  });
});
