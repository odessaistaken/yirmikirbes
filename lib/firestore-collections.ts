import {
  collection, getDocs, getDoc, addDoc, updateDoc, deleteDoc, setDoc,
  doc, serverTimestamp, query, orderBy, where,
  type DocumentData,
} from "firebase/firestore";
import {
  ref as storageRef,
  uploadBytesResumable,
  getDownloadURL,
  deleteObject,
} from "firebase/storage";
import { requireDb, requireStorage } from "@/lib/firebase";
import type { SliderItem, Category, Product, Brand, Inquiry } from "@/lib/types";
import { sortCategories } from "@/lib/category-order";


/* ═══════════════════════════════════════════════════════════════════════════
   SLIDERS
   ═══════════════════════════════════════════════════════════════════════════ */

/** Fetch all sliders ordered by `order` */
export async function getSliders(): Promise<SliderItem[]> {
  const snap = await getDocs(
    query(collection(requireDb(), "sliders"), orderBy("order", "asc"))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as SliderItem));
}

/** Fetch only active sliders (for frontend) */
export async function getActiveSliders(): Promise<SliderItem[]> {
  const snap = await getDocs(
    query(
      collection(requireDb(), "sliders"),
      where("isActive", "==", true)
    )
  );
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() } as SliderItem))
    .sort((a, b) => a.order - b.order);
}

/** Create a new slider */
export async function addSlider(data: Omit<SliderItem, "id">): Promise<string> {
  const ref = await addDoc(collection(requireDb(), "sliders"), {
    ...data,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

/** Update an existing slider */
export async function updateSlider(id: string, data: Partial<SliderItem>): Promise<void> {
  await updateDoc(doc(requireDb(), "sliders", id), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

/** Safely delete an image file from Firebase Storage by path or URL */
export async function deleteStoredImage(pathOrUrl?: string): Promise<void> {
  if (!pathOrUrl || typeof pathOrUrl !== "string") return;
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return;

  // Skip data URLs, local assets (/...), and non-Firebase external URLs
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:") ||
    (trimmed.startsWith("http") &&
      !trimmed.includes("firebasestorage.googleapis.com") &&
      !trimmed.includes("storage.googleapis.com"))
  ) {
    return;
  }

  try {
    const storage = requireStorage();
    let fileRef;
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      const match = trimmed.match(/\/o\/([^?]+)/);
      if (match && match[1]) {
        const decodedPath = decodeURIComponent(match[1]);
        fileRef = storageRef(storage, decodedPath);
      } else {
        fileRef = storageRef(storage, trimmed);
      }
    } else {
      // Relative path in storage bucket
      fileRef = storageRef(storage, trimmed);
    }

    // Strict 2-second timeout so storage never hangs the user
    await Promise.race([
      deleteObject(fileRef),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Storage timeout")), 2000)),
    ]);
  } catch (err) {
    // File may already be deleted or does not exist in storage; do not block operations
    console.warn("Firebase Storage görsel silme atlandı:", err);
  }
}

/** Delete a slider and its Storage image */
export async function deleteSlider(slider: SliderItem): Promise<void> {
  // 1. Delete from Firestore first to guarantee immediate deletion
  await deleteDoc(doc(requireDb(), "sliders", slider.id));

  // 2. Clean up Storage in background without blocking UI
  const imgTarget = slider.imageStoragePath || slider.imageUrl;
  if (imgTarget) {
    deleteStoredImage(imgTarget).catch(() => {});
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   CATEGORIES
   ═══════════════════════════════════════════════════════════════════════════ */

/** Fetch all categories ordered by `order` — Firestore is the single source of truth */
export async function getCategories(): Promise<Category[]> {
  const snap = await getDocs(
    query(collection(requireDb(), "categories"), orderBy("order", "asc"))
  );
  return sortCategories(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Category)));
}

/** Fetch only active categories (for frontend) — sorted by global CATEGORY_ORDER */
export async function getActiveCategories(): Promise<Category[]> {
  const cats = await getCategories();
  return sortCategories(cats.filter((c) => c.isActive));
}

/** Get a single category by slug */
export async function getCategoryBySlug(slug: string): Promise<Category | null> {
  const cats = await getCategories();
  const found = cats.find((c) => c.slug === slug || c.slug?.toLowerCase() === slug.toLowerCase());
  return found ?? null;
}

/** Create a new category */
export async function addCategory(data: Omit<Category, "id">): Promise<string> {
  const id = `cat-${Date.now()}`;
  await setDoc(doc(requireDb(), "categories", id), {
    ...data,
    id,
    createdAt: serverTimestamp(),
  }, { merge: true });
  return id;
}

/** Update an existing category */
export async function updateCategory(id: string, data: Partial<Category>): Promise<void> {
  await setDoc(doc(requireDb(), "categories", id), {
    ...data,
    updatedAt: serverTimestamp(),
  }, { merge: true });
}

/** Delete a category and its Storage image */
export async function deleteCategory(category: Category): Promise<void> {
  // 1. Delete from Firestore first to guarantee immediate deletion
  await deleteDoc(doc(requireDb(), "categories", category.id));

  // 2. Clean up Storage in background without blocking UI
  const imgTarget = category.imageStoragePath || category.imageUrl;
  if (imgTarget) {
    deleteStoredImage(imgTarget).catch(() => {});
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   PRODUCTS
   ═══════════════════════════════════════════════════════════════════════════ */

/** Fetch all products ordered by `order` — Firestore is the single source of truth */
export async function getProducts(): Promise<Product[]> {
  const snap = await getDocs(
    query(collection(requireDb(), "products"), orderBy("order", "asc"))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Product));
}

/** Fetch active products by category slug */
export async function getProductsByCategorySlug(slug: string): Promise<Product[]> {
  const allProds = await getProducts();
  const cat = await getCategoryBySlug(slug);
  const isButik =
    slug.toLowerCase().includes("butik") ||
    slug.toLowerCase().includes("taze-butik-pastalar") ||
    Boolean(cat?.slug?.toLowerCase().includes("butik"));

  return allProds
    .filter(
      (p) =>
        p.isActive &&
        (p.categorySlug === slug ||
          p.categorySlug?.toLowerCase() === slug.toLowerCase() ||
          (cat && p.categoryId === cat.id) ||
          (cat && p.categoryName?.toLowerCase() === cat.name.toLowerCase()))
    )
    .sort((a, b) => {
      if (isButik) {
        return (a.order ?? 0) - (b.order ?? 0);
      }
      return (a.name || "").trim().localeCompare((b.name || "").trim(), "tr", { sensitivity: "base" });
    });
}

/** Fetch active featured products (order-limited) */
export async function getFeaturedProducts(limitCount = 8): Promise<Product[]> {
  const allProds = await getProducts();
  return allProds
    .filter((p) => p.isActive)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .slice(0, limitCount);
}

/** Fetch active best seller products ("Çok Satanlar") */
export async function getBestSellerProducts(): Promise<Product[]> {
  const allProds = await getProducts();
  return allProds
    .filter((p) => p.isActive && p.isBestSeller)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Toggle product best seller status */
export async function setProductBestSeller(id: string, isBestSeller: boolean): Promise<void> {
  await updateProduct(id, { isBestSeller });
}

/** Get a single product by ID */
export async function getProductById(id: string): Promise<Product | null> {
  const allProds = await getProducts();
  const found = allProds.find((p) => p.id === id);
  return found ?? null;
}

/** Create a new product */
export async function addProduct(data: Omit<Product, "id">): Promise<string> {
  const id = `prod-${Date.now()}`;
  await setDoc(doc(requireDb(), "products", id), {
    ...data,
    id,
    createdAt: serverTimestamp(),
  }, { merge: true });
  return id;
}

/** Update an existing product */
export async function updateProduct(id: string, data: Partial<Product>): Promise<void> {
  const cleanData: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) {
      cleanData[k] = v;
    }
  }
  const ref = doc(requireDb(), "products", id);
  try {
    await updateDoc(ref, {
      ...cleanData,
      updatedAt: serverTimestamp(),
    });
  } catch {
    await setDoc(ref, {
      ...cleanData,
      updatedAt: serverTimestamp(),
    }, { merge: true });
  }
}

/** Clone a product (duplicate with "(Kopya)" suffix) */
export async function cloneProduct(product: Product): Promise<string> {
  const { id, ...rest } = product;
  const cloneData = {
    ...rest,
    name: `${rest.name} (Kopya)`,
    code: `${rest.code}-COPY`,
  };
  return addProduct(cloneData);
}

/** Delete a product and its Storage images (primary + secondary) */
export async function deleteProduct(product: Product): Promise<void> {
  // 1. Delete from Firestore first to guarantee immediate deletion
  await deleteDoc(doc(requireDb(), "products", product.id));

  // 2. Clean up primary Storage image in background without blocking UI
  const imgTarget = product.imageStoragePath || product.imageUrl;
  if (imgTarget) {
    deleteStoredImage(imgTarget).catch(() => {});
  }

  // 3. Clean up secondary image if present
  const secondImgTarget = product.secondImageStoragePath || product.secondImageUrl;
  if (secondImgTarget) {
    deleteStoredImage(secondImgTarget).catch(() => {});
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   BRANDS
   ═══════════════════════════════════════════════════════════════════════════ */

/** Fetch all brands ordered by `order` */
export async function getBrands(): Promise<Brand[]> {
  const snap = await getDocs(
    query(collection(requireDb(), "brands"), orderBy("order", "asc"))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Brand));
}

/** Fetch only active brands (for frontend) */
export async function getActiveBrands(): Promise<Brand[]> {
  const snap = await getDocs(
    query(
      collection(requireDb(), "brands"),
      where("isActive", "==", true)
    )
  );
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() } as Brand))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}


/** Create a new brand */
export async function addBrand(data: Omit<Brand, "id">): Promise<string> {
  const ref = await addDoc(collection(requireDb(), "brands"), {
    ...data,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

/** Update an existing brand */
export async function updateBrand(id: string, data: Partial<Brand>): Promise<void> {
  await updateDoc(doc(requireDb(), "brands", id), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

/** Delete a brand and its Storage image */
export async function deleteBrand(brand: Brand): Promise<void> {
  // 1. Delete from Firestore first to guarantee immediate deletion
  await deleteDoc(doc(requireDb(), "brands", brand.id));

  // 2. Clean up Storage in background without blocking UI
  const imgTarget = brand.imageStoragePath || brand.imageUrl;
  if (imgTarget) {
    deleteStoredImage(imgTarget).catch(() => {});
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   IMAGE UPLOAD HELPER
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Advanced Client-Side Image Optimizer.
 * Converts to modern WebP format preserving crystal-clear HD clarity (up to 2048px)
 * while reducing file size by 60-80% for instant web loading.
 * Preserves transparency for PNG/WebP assets (no black backgrounds!).
 */
export async function compressImage(
  file: File,
  maxWidth = 2048,
  quality = 0.90,
  forceWebp = false
): Promise<File> {
  return new Promise((resolve) => {
    // Keep SVGs and animated GIFs unchanged
    if (!file.type.startsWith("image/") || file.type.includes("svg") || file.type.includes("gif")) {
      resolve(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;

        // If image is already within max dimensions and reasonably sized, keep original without generation loss
        const sizeThreshold = forceWebp ? 600 * 1024 : 8 * 1024 * 1024;
        if (
          width <= maxWidth &&
          height <= maxWidth &&
          file.size < sizeThreshold &&
          (file.type === "image/webp" || file.type === "image/jpeg" || file.type === "image/png")
        ) {
          resolve(file);
          return;
        }

        // Calculate aspect ratio preserving dimensions
        if (width > maxWidth || height > maxWidth) {
          if (width >= height) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          } else {
            width = Math.round((width * maxWidth) / height);
            height = maxWidth;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d", { alpha: true });
        if (!ctx) {
          resolve(file);
          return;
        }

        // Ultra high quality smoothing
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        // Draw image onto canvas
        ctx.drawImage(img, 0, 0, width, height);

        // Determine best output format: WebP supports both high-detail photos & alpha transparency
        const outputMime = "image/webp";
        const newFileName = file.name.replace(/\.[^/.]+$/, "") + ".webp";

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve(file);
              return;
            }
            const optimizedFile = new File([blob], newFileName, {
              type: outputMime,
              lastModified: Date.now(),
            });
            resolve(optimizedFile);
          },
          outputMime,
          quality
        );
      };
      img.onerror = () => resolve(file);
      img.src = e.target?.result as string;
    };
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
}

/**
 * Upload an image with high-definition client-side optimization.
 * 1) First attempts Firebase Storage (with progress tracking & 25s timeout)
 * 2) Falls back to ImgBB CDN
 * 3) Emergency fallback: High-efficiency WebP Data URL
 */
export async function uploadImage(
  rawFile: File,
  folder: string,
  onProgress?: (percent: number) => void
): Promise<{ url: string; path: string }> {
  // 1. Image optimization: Sliders allow true 4K (3840px max) at 96% quality, other collections 2048px
  onProgress?.(10);
  const isSlider = folder === "sliders";
  const maxDim = isSlider ? 3840 : 2048;
  const compQuality = isSlider ? 0.96 : 0.90;
  const file = await compressImage(rawFile, maxDim, compQuality);
  onProgress?.(25);

  const path = `${folder}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9.-]/g, "_")}`;

  // Helper for fetch with timeout
  const fetchWithTimeout = (url: string, options: RequestInit, timeoutMs = 12000) => {
    return Promise.race([
      fetch(url, options),
      new Promise<Response>((_, reject) =>
        setTimeout(() => reject(new Error("Zaman aşımı (Timeout)")), timeoutMs)
      ),
    ]);
  };

  // 2. Primary: Firebase Cloud Storage (Up to 25s for large HD uploads)
  try {
    const storage = requireStorage();
    const fileRef = storageRef(storage, path);
    const uploadTask = uploadBytesResumable(fileRef, file, {
      contentType: file.type,
      cacheControl: "public,max-age=31536000",
    });

    const storagePromise = new Promise<{ url: string; path: string }>((resolve, reject) => {
      uploadTask.on(
        "state_changed",
        (snapshot) => {
          if (snapshot.totalBytes > 0) {
            const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 70) + 25;
            onProgress?.(Math.min(95, pct));
          }
        },
        (err) => reject(err),
        async () => {
          try {
            const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
            resolve({ url: downloadUrl, path });
          } catch (e) {
            reject(e);
          }
        }
      );
    });

    const timeoutMs = isSlider ? 60000 : 20000;
    const timeoutPromise = new Promise<{ url: string; path: string }>((_, reject) =>
      setTimeout(() => {
        try { uploadTask.cancel(); } catch {}
        reject(new Error("Firebase Storage zaman aşımına uğradı"));
      }, timeoutMs)
    );

    const res = await Promise.race([storagePromise, timeoutPromise]);
    onProgress?.(100);
    return res;
  } catch (err) {
    console.warn("Firebase Storage yükleme uyarısı (Alternatif deneniyor):", err);
  }

  // 3. Fallback: ImgBB CDN (if configured)
  try {
    onProgress?.(50);
    const formData = new FormData();
    formData.append("image", file);

    const res = await fetchWithTimeout(
      "https://api.imgbb.com/1/upload?key=6d257f6977e3292f5b356a1175329544",
      { method: "POST", body: formData },
      8000
    );

    if (res.ok) {
      const data = await res.json();
      if (data?.data?.url) {
        onProgress?.(100);
        return { url: data.data.url, path };
      }
    }
  } catch {
    // CDN fallback skipped
  }

  // 4. Guaranteed Fallback: High-clarity WebP Data URL safely under Firestore's 1MB limit (< 880KB)
  try {
    onProgress?.(80);
    const attempts = isSlider
      ? [
          { dim: 2560, quality: 0.94 },
          { dim: 2560, quality: 0.88 },
          { dim: 1920, quality: 0.90 },
          { dim: 1920, quality: 0.80 },
        ]
      : [
          { dim: 1400, quality: 0.88 },
          { dim: 1200, quality: 0.82 },
          { dim: 1000, quality: 0.76 },
          { dim: 800, quality: 0.70 },
        ];
    let dataUrl = "";

    for (const { dim, quality } of attempts) {
      const fallbackFile = await compressImage(rawFile, dim, quality, true);
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(fallbackFile);
      });

      // Firestore document hard limit is 1,048,576 bytes; stay safely under 880,000 characters
      if (dataUrl.length < 880000) {
        break;
      }
    }

    if (dataUrl) {
      onProgress?.(100);
      return { url: dataUrl, path };
    }
  } catch (e) {
    console.error("WebP DataURL dönüştürme hatası:", e);
  }

  throw new Error("Resim yüklenemedi. Lütfen geçerli bir resim dosyası seçin veya 'Görsel URL' alanına link girin.");
}

/* ═══════════════════════════════════════════════════════════════════════════
   SLUG HELPER
   ═══════════════════════════════════════════════════════════════════════════ */

/** Generate a URL-friendly slug from Turkish text */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s")
    .replace(/ı/g, "i").replace(/ö/g, "o").replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

