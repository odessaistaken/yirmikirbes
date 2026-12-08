"use client";

import { useRef, useState, useCallback } from "react";
import { UploadCloud, FileSpreadsheet, X, ImageIcon } from "lucide-react";
import { prepareImageForStorage } from "@/lib/excel-image-extractor";
import { naturalCompare, parseExcelFile, type ParsedExcelData } from "@/lib/excel-workbook";

export type { ParsedExcelData } from "@/lib/excel-workbook";

interface ExcelUploaderProps {
  /** Seçilen tüm dosyaların tüm sayfaları, dosya adı (doğal) sırasıyla */
  onParsed: (data: ParsedExcelData[]) => void;
  disabled?: boolean;
}

// Resimler orijinal kalitesiyle saklanır; yalnızca Firestore sınırını aşanlar yüksek kaliteyle küçültülür
const resize = (src: string) => prepareImageForStorage(src);

// ── Component ──────────────────────────────────────────────────────────────────

export default function ExcelUploader({ onParsed, disabled }: ExcelUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileNames, setFileNames] = useState<string[]>([]);
  const [parsing, setParsing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ sheets: number; rows: number; images: number } | null>(null);

  // ── Process selected files ───────────────────────────────────────────────────
  const processFiles = useCallback(
    async (list: FileList | File[]) => {
      const files = Array.from(list);
      const valid = files.filter((f) => /\.(xlsx|xlsm|xls|csv)$/i.test(f.name));
      const invalid = files.filter((f) => !valid.includes(f));
      if (valid.length === 0) {
        setError("Lütfen geçerli bir Excel (.xlsx, .xls) veya CSV dosyası seçin.");
        return;
      }

      valid.sort((a, b) => naturalCompare(a.name, b.name));
      setError(
        invalid.length > 0
          ? `Desteklenmeyen dosyalar atlandı: ${invalid.map((f) => f.name).join(", ")}`
          : null
      );
      setFileNames(valid.map((f) => f.name));
      setSummary(null);

      const all: ParsedExcelData[] = [];
      const failed: string[] = [];
      for (const file of valid) {
        setParsing(file.name);
        try {
          const buffer = await file.arrayBuffer();
          const sheets = await parseExcelFile(buffer, file.name, resize);
          all.push(...sheets);
        } catch (err) {
          console.error(`Excel dosya okuma hatası (${file.name}):`, err);
          failed.push(file.name);
        }
      }
      setParsing(null);

      if (failed.length > 0) {
        setError(`Okunamayan dosyalar: ${failed.join(", ")}. Lütfen geçerli bir Excel dosyası kullanın.`);
      }

      const withRows = all.filter((d) => d.rows.length > 0);
      if (withRows.length === 0) {
        if (failed.length === 0) setError("Seçilen dosyalarda ürün satırı bulunamadı.");
        return;
      }

      setSummary({
        sheets: withRows.length,
        rows: withRows.reduce((s, d) => s + d.rows.length, 0),
        images: withRows.reduce((s, d) => s + (d.extractedImagesCount || 0), 0),
      });
      onParsed(withRows);
    },
    [onParsed]
  );

  // ── Reset ────────────────────────────────────────────────────────────────────
  const handleReset = () => {
    setFileNames([]);
    setSummary(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  // ── Drag events ──────────────────────────────────────────────────────────────
  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(true);
  };
  const onDragLeave = () => setDragging(false);
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (disabled || parsing) return;
    if (e.dataTransfer.files?.length) processFiles(e.dataTransfer.files);
  };

  const hasFiles = fileNames.length > 0;

  return (
    <div className="space-y-4">
      {/* Drop Zone */}
      <div
        onClick={() => !disabled && !parsing && inputRef.current?.click()}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={`
          relative border-2 border-dashed rounded-2xl transition-all duration-200
          ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}
          ${
            dragging
              ? "border-amber-400 bg-amber-50 scale-[1.01]"
              : hasFiles
              ? "border-green-300 bg-green-50"
              : "border-slate-300 bg-slate-50 hover:border-amber-400 hover:bg-amber-50/40"
          }
        `}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".xlsx,.xlsm,.xls,.csv"
          className="hidden"
          disabled={disabled}
          onChange={(e) => {
            if (e.target.files?.length) processFiles(e.target.files);
          }}
        />

        <div className="flex flex-col items-center justify-center py-10 px-6 text-center">
          {parsing ? (
            <>
              <div className="w-10 h-10 border-2 border-amber-400 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-slate-600 text-sm font-medium">
                Okunuyor: <span className="font-semibold">{parsing}</span>
              </p>
              <p className="text-slate-400 text-xs mt-1">Tüm sayfalar ve gömülü resimler çıkarılıyor…</p>
            </>
          ) : hasFiles ? (
            <>
              <div className="w-12 h-12 bg-green-100 rounded-2xl flex items-center justify-center mb-3">
                <FileSpreadsheet size={24} className="text-green-600" />
              </div>
              <p className="text-slate-900 font-semibold text-sm truncate max-w-md">
                {fileNames.length === 1 ? fileNames[0] : `${fileNames.length} dosya seçildi`}
              </p>
              {summary && (
                <div className="flex items-center gap-2 mt-1.5 flex-wrap justify-center">
                  <span className="text-green-700 text-xs font-medium">
                    {summary.sheets} sayfa · {summary.rows.toLocaleString("tr-TR")} ürün satırı
                  </span>
                  {summary.images > 0 && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                      <ImageIcon size={12} />
                      {summary.images} gömülü resim ayıklandı
                    </span>
                  )}
                </div>
              )}
              <p className="text-slate-400 text-[11px] mt-2">Başka dosya seçmek için tıklayın</p>
            </>
          ) : (
            <>
              <div className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center mb-3">
                <UploadCloud size={24} className="text-slate-400" />
              </div>
              <p className="text-slate-700 font-semibold text-sm">
                Excel dosyalarını buraya sürükleyin
              </p>
              <p className="text-slate-400 text-xs mt-1">
                veya tıklayarak seçin (birden fazla dosya seçilebilir) &nbsp;·&nbsp; .xlsx, .xls, .csv
              </p>
              <p className="text-[11px] text-amber-600 font-medium mt-2 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200/60">
                ✨ Tüm sayfalar, yan yana tablolar ve gömülü resimler dosyadaki sırasıyla okunur
              </p>
            </>
          )}
        </div>

        {hasFiles && !parsing && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleReset();
            }}
            className="absolute top-3 right-3 w-7 h-7 bg-white border border-slate-200 rounded-full flex items-center justify-center text-slate-400 hover:text-red-500 hover:border-red-200 transition-colors shadow-sm"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {error && (
        <p className="text-red-600 text-xs bg-red-50 border border-red-100 px-4 py-2.5 rounded-xl">
          {error}
        </p>
      )}
    </div>
  );
}
