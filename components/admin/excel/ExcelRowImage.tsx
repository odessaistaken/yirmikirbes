"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ImageIcon, ZoomIn, ZoomOut, ExternalLink, X } from "lucide-react";

interface ExcelRowImageProps {
  src?: string;
  alt?: string;
  size?: "xs" | "sm" | "md" | "lg" | "full";
  className?: string;
  showZoomButton?: boolean;
}

export default function ExcelRowImage({
  src,
  alt = "Ürün görseli",
  size = "md",
  className = "",
  showZoomButton = true,
}: ExcelRowImageProps) {
  const [hasError, setHasError] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  const cleanSrc = (src || "").trim();

  const sizeClasses = {
    xs: "w-8 h-8 rounded-md",
    sm: "w-11 h-11 rounded-lg",
    md: "w-20 h-20 rounded-xl",
    lg: "w-28 h-28 rounded-2xl",
    full: "w-full aspect-square rounded-2xl",
  }[size] || "w-11 h-11 rounded-lg";

  if (!cleanSrc || hasError) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-slate-100 border border-dashed border-slate-200 text-slate-400 select-none ${sizeClasses} ${className}`}
        title="Görsel bulunamadı veya geçersiz URL"
      >
        <ImageIcon size={size === "sm" ? 16 : size === "md" ? 20 : 28} className="text-slate-300" />
        {size === "full" && (
          <span className="text-[11px] text-slate-400 mt-1 font-medium">Görsel Yok</span>
        )}
      </div>
    );
  }

  const canZoom = showZoomButton && isLoaded;

  return (
    <>
      <div
        className={`group/img relative overflow-hidden bg-white border border-slate-200/80 shadow-xs flex items-center justify-center ${
          canZoom ? "cursor-zoom-in" : ""
        } ${sizeClasses} ${className}`}
        onClick={(e) => {
          if (!canZoom) return;
          e.stopPropagation();
          setLightboxOpen(true);
        }}
        role={canZoom ? "button" : undefined}
        tabIndex={canZoom ? 0 : undefined}
        onKeyDown={(e) => {
          if (canZoom && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setLightboxOpen(true);
          }
        }}
        title={canZoom ? "Büyütmek için tıklayın" : undefined}
      >
        {/* Skeleton while loading */}
        {!isLoaded && (
          <div className="absolute inset-0 bg-slate-100 animate-pulse flex items-center justify-center">
            <ImageIcon size={16} className="text-slate-300 animate-pulse" />
          </div>
        )}

        {/* Real Image — tarayıcının yüksek kaliteli ölçekleme algoritmasıyla çizilir */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={cleanSrc}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setIsLoaded(true)}
          onError={() => setHasError(true)}
          className={`excel-row-img w-full h-full object-contain transition-opacity duration-300 ${
            isLoaded ? "opacity-100" : "opacity-0"
          }`}
        />

        {/* Hover hint */}
        {canZoom && (
          <div className="pointer-events-none absolute inset-0 bg-black/0 group-hover/img:bg-black/25 transition-colors flex items-center justify-center">
            <div className="w-8 h-8 rounded-full bg-white/95 text-slate-800 flex items-center justify-center shadow-md opacity-0 group-hover/img:opacity-100 transition-opacity">
              <ZoomIn size={15} />
            </div>
          </div>
        )}
      </div>

      {lightboxOpen && (
        <ImageLightbox src={cleanSrc} alt={alt} onClose={() => setLightboxOpen(false)} />
      )}
    </>
  );
}

// ── Lightbox ─────────────────────────────────────────────────────────────────
// document.body'ye portal ile çizilir: kartın hover'da aldığı transform ve
// overflow:hidden, position:fixed pencereyi kartın içine hapsetmesin diye.

function ImageLightbox({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const isDataUri = src.startsWith("data:");

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] flex flex-col bg-slate-950/90 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      {/* Top Bar */}
      <div
        className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3 text-white shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <p className="text-sm font-semibold truncate">{alt}</p>
          {natural && (
            <p className="text-[11px] text-white/60 font-mono">
              {natural.w} × {natural.h} px
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="p-2 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            title={zoomed ? "Ekrana sığdır" : "Gerçek boyut"}
          >
            {zoomed ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
          </button>
          {!isDataUri && (
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="p-2 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors"
              title="Yeni sekmede aç"
            >
              <ExternalLink size={18} />
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            title="Kapat (Esc)"
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {/* Image */}
      <div
        className={`flex-1 min-h-0 ${
          zoomed ? "overflow-auto" : "overflow-hidden flex items-center justify-center"
        } p-4 sm:p-8 pt-0 sm:pt-0`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          draggable={false}
          onLoad={(e) =>
            setNatural({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            })
          }
          onClick={(e) => {
            e.stopPropagation();
            setZoomed((z) => !z);
          }}
          className={`excel-row-img rounded-lg shadow-2xl bg-white select-none ${
            zoomed
              ? "max-w-none m-auto cursor-zoom-out"
              : "max-w-full max-h-full object-contain cursor-zoom-in"
          }`}
        />
      </div>
    </div>,
    document.body
  );
}
