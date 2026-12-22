"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { AlertTriangle, FileText } from "@/components/icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { errorMessage } from "@/lib/error-message";
import { getAccessToken } from "@/lib/supabase";

export type PreviewDocumentInput = {
  title: string;
  fileName: string;
  url: string;
} | null;

type PreviewState =
  | { kind: "empty" }
  | { kind: "loading" }
  | { kind: "pdf"; doc: PDFDocumentProxy; pages: PDFPageProxy[] }
  | { kind: "image"; objectUrl: string; title: string }
  | { kind: "text"; content: string }
  | { kind: "error"; message: string };

function detectMimeFromBytes(bytes: Uint8Array, contentType: string, fileName: string): "pdf" | "image" | "text" | "unknown" {
  const ct = contentType.toLowerCase();
  const lower = fileName.toLowerCase();

  // Check magic bytes first so misnamed uploads still render properly.
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return "pdf";
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image";
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image";
  }

  if (ct.includes("application/pdf") || lower.endsWith(".pdf")) return "pdf";
  if (ct.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|svg)(\?|$)/i.test(lower)) return "image";
  if (ct.startsWith("text/plain") || lower.endsWith(".txt")) return "text";
  return "unknown";
}

function resolveImageMime(bytes: Uint8Array, contentType: string): string {
  if (contentType.startsWith("image/")) return contentType.split(";")[0];
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp";
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  return "image/png";
}

function PdfPageCanvas({ page, pageNumber, totalPages }: { page: PDFPageProxy; pageNumber: number; totalPages: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let renderTask: ReturnType<PDFPageProxy["render"]> | null = null;

    async function draw() {
      if (!canvas || cancelled) return;
      const dpr = typeof window !== "undefined" ? Math.min(2, Math.max(1.5, window.devicePixelRatio || 1.5)) : 1.5;
      const viewport = page.getViewport({ scale: 1.35 * dpr });
      const context = canvas.getContext("2d");
      if (!context) return;

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      renderTask = page.render({ canvas, canvasContext: context, viewport });
      try {
        await renderTask.promise;
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== "RenderingCancelledException") {
          console.error(`PDF page ${pageNumber} render failed:`, err);
        }
      }
    }

    void draw();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [page, pageNumber]);

  return (
    <div className="space-y-1.5">
      <div className="overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-sm">
        <canvas ref={canvasRef} aria-label={`Document page ${pageNumber} of ${totalPages}`} className="block h-auto w-full select-none" />
      </div>
      {totalPages > 1 && (
        <p className="text-center text-[11px] font-semibold text-stone-400">
          Page {pageNumber} of {totalPages}
        </p>
      )}
    </div>
  );
}

/**
 * Custom in-app document preview modal for Vendor Verification and Compliance.
 * Renders PDFs and images directly within a scrollable modal without browser PDF toolbars, zoom/print/download controls, or external tabs.
 */
export function DocumentPreviewModal({ doc, onClose }: { doc: PreviewDocumentInput; onClose: () => void }) {
  const [state, setState] = useState<PreviewState>({ kind: "empty" });

  useEffect(() => {
    if (!doc) {
      setState({ kind: "empty" });
      return;
    }
    if (!doc.url) {
      setState({ kind: "empty" });
      return;
    }

    const activeDoc = doc;
    const controller = new AbortController();
    let cancelled = false;
    let createdObjectUrl: string | null = null;
    let loadedTask: { destroy: () => Promise<void> } | null = null;
    let loadedPdf: PDFDocumentProxy | null = null;

    setState({ kind: "loading" });

    async function loadDocument() {
      try {
        const headers: Record<string, string> = {};
        if (activeDoc.url.startsWith("/api/")) {
          const token = await getAccessToken().catch(() => null);
          if (token) headers.Authorization = `Bearer ${token}`;
        }

        const response = await fetch(activeDoc.url, {
          headers,
          credentials: activeDoc.url.startsWith("/") ? "same-origin" : "omit",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Could not load document (HTTP ${response.status}).`);
        }

        const contentType = response.headers.get("content-type") || "";
        const buffer = await response.arrayBuffer();
        if (cancelled) return;

        const bytes = new Uint8Array(buffer);
        if (!bytes.length) {
          throw new Error("The uploaded document file is empty.");
        }

        const detected = detectMimeFromBytes(bytes, contentType, activeDoc.fileName);

        if (detected === "image") {
          const mime = resolveImageMime(bytes, contentType);
          createdObjectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
          setState({ kind: "image", objectUrl: createdObjectUrl, title: activeDoc.title });
          return;
        }

        if (detected === "text") {
          const text = new TextDecoder().decode(bytes);
          setState({ kind: "text", content: text });
          return;
        }

        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

        const loadingTask = pdfjs.getDocument({ data: bytes });
        loadedTask = loadingTask;
        loadedPdf = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }

        const pages: PDFPageProxy[] = [];
        for (let i = 1; i <= loadedPdf.numPages; i += 1) {
          const page = await loadedPdf.getPage(i);
          if (cancelled) {
            void loadingTask.destroy();
            return;
          }
          pages.push(page);
        }

        setState({ kind: "pdf", doc: loadedPdf, pages });
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setState({ kind: "error", message: errorMessage(err, "Document preview could not be loaded.") });
      }
    }

    void loadDocument();

    return () => {
      cancelled = true;
      controller.abort();
      if (createdObjectUrl) URL.revokeObjectURL(createdObjectUrl);
      if (loadedPdf) void loadedPdf.cleanup();
      if (loadedTask) void loadedTask.destroy();
    };
  }, [doc]);

  const pageCount = state.kind === "pdf" ? state.pages.length : 0;

  return (
    <Dialog open={Boolean(doc)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        showCloseButton={true}
        data-testid="custom-document-preview-modal"
        className="max-h-[92vh] w-[95vw] max-w-4xl overflow-hidden rounded-[28px] border border-stone-200 bg-white p-0 shadow-2xl sm:max-w-4xl"
      >
        <div className="flex h-[85vh] flex-col">
          <div className="sticky top-0 z-20 flex items-center gap-3 border-b border-stone-200 bg-white px-5 py-4 pr-14">
            <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#FCF1C8] text-[#A33F27]">
              <FileText className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <DialogTitle className="truncate text-lg font-black text-[#1E1F1A]">
                {doc?.title || "Document preview"}
              </DialogTitle>
              <DialogDescription className="truncate font-mono text-xs text-stone-500">
                {doc?.fileName || "document.pdf"}
                {pageCount > 0 ? ` · ${pageCount} ${pageCount === 1 ? "page" : "pages"}` : ""}
              </DialogDescription>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#FBF7EE] px-4 py-5 sm:px-8">
            {state.kind === "loading" && (
              <div className="mx-auto flex h-full min-h-[260px] max-w-3xl flex-col items-center justify-center gap-3 text-center">
                <div className="size-9 animate-spin rounded-full border-2 border-[#A33F27] border-t-transparent" />
                <p className="text-sm font-bold text-[#1E1F1A]">Loading document preview…</p>
                <p className="text-xs text-stone-500">Preparing pages securely within this window</p>
              </div>
            )}

            {state.kind === "empty" && (
              <div className="grid h-full min-h-[260px] place-items-center p-6 text-center">
                <div className="max-w-sm">
                  <FileText className="mx-auto size-12 text-[#A33F27]" />
                  <p className="mt-3 text-base font-black text-[#1E1F1A]">{doc?.title || "Document preview"}</p>
                  <p className="mt-2 text-sm text-stone-600">
                    Uploaded files are stored securely on the live site. When opened with a live document file, the preview displays here directly.
                  </p>
                </div>
              </div>
            )}

            {state.kind === "error" && (
              <div className="grid h-full min-h-[260px] place-items-center p-6 text-center">
                <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-sm">
                  <AlertTriangle className="mx-auto size-10 text-[#b42332]" />
                  <p className="mt-3 text-base font-black text-[#1E1F1A]">Unable to display document</p>
                  <p className="mt-1.5 text-sm text-stone-600">{state.message}</p>
                </div>
              </div>
            )}

            {state.kind === "pdf" && (
              <div className="mx-auto max-w-3xl space-y-5">
                {state.pages.map((page, index) => (
                  <PdfPageCanvas key={`${doc?.fileName || "doc"}-p-${index + 1}`} page={page} pageNumber={index + 1} totalPages={state.pages.length} />
                ))}
              </div>
            )}

            {state.kind === "image" && (
              <div className="mx-auto max-w-3xl overflow-hidden rounded-2xl border border-stone-200/90 bg-white p-2 shadow-sm">
                <img src={state.objectUrl} alt={state.title} className="block h-auto w-full rounded-xl object-contain" />
              </div>
            )}

            {state.kind === "text" && (
              <div className="mx-auto max-w-3xl rounded-2xl border border-stone-200/90 bg-white p-6 shadow-sm">
                <div className="whitespace-pre-wrap break-words text-sm leading-7 text-[#33362F]">{state.content}</div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
