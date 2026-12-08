/**
 * Form doğrulama şemaları (zod).
 *
 * Sayfa/bileşen dosyalarından ayrıldı ki hem formlarda kullanılsın
 * hem de birim testleriyle doğrulanabilsin.
 */
import { z } from "zod";

/** "Fiyat Sorunuz" talep formu — components/InquiryModal.tsx */
export const inquirySchema = z.object({
  name: z.string().min(2, "Ad en az 2 karakter olmalıdır"),
  company: z.string().min(2, "Firma adı gereklidir"),
  email: z.string().email("Geçerli bir e-posta girin"),
  phone: z.string().min(10, "Geçerli bir telefon girin"),
  quantity: z.string().optional(),
  message: z.string().optional(),
});
export type InquiryFormData = z.infer<typeof inquirySchema>;

/** İletişim formu — app/iletisim/page.tsx */
export const contactSchema = z.object({
  name: z.string().min(2, "En az 2 karakter giriniz"),
  company: z.string().min(2, "Firma adı zorunludur"),
  email: z.string().email("Geçerli bir e-posta adresi giriniz"),
  phone: z.string().min(10, "Geçerli bir telefon numarası giriniz"),
  subject: z.string().min(1, "Talep konusu seçiniz"),
  message: z.string().min(20, "En az 20 karakter giriniz"),
});
export type ContactFormData = z.infer<typeof contactSchema>;

/** Giriş formu — app/giris/page.tsx */
export const loginSchema = z.object({
  email: z.string().email("Geçerli bir e-posta girin"),
  password: z.string().min(6, "Şifre en az 6 karakter olmalıdır"),
});
export type LoginFormData = z.infer<typeof loginSchema>;

/** Kayıt formu — app/kayit/page.tsx */
export const registerSchema = z
  .object({
    name: z.string().min(2, "Ad en az 2 karakter olmalıdır"),
    company: z.string().min(2, "Firma adı gereklidir"),
    phone: z.string().min(10, "Geçerli bir telefon girin"),
    email: z.string().email("Geçerli bir e-posta girin"),
    password: z.string().min(6, "Şifre en az 6 karakter olmalıdır"),
    confirmPassword: z.string(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "Şifreler eşleşmiyor",
    path: ["confirmPassword"],
  });
export type RegisterFormData = z.infer<typeof registerSchema>;
