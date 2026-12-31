"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, MoveHorizontal, Pause, Play, Rotate3d, X, ZoomIn } from "lucide-react";
import {
  buildProductMediaSlides,
  computeScrubTimeFromDrag,
  type ProductMediaSlide,
} from "@/lib/product-media";

type SpinVideoStageProps = {
  src: string;
  alt: string;
  compact?: boolean;
};

/**
 * Amazon-style drag-to-rotate video scrubber.
 * Dragging left/right scrubs continuously through the clip around 0..duration.
 */
function SpinVideoStage({ src, alt, compact = false }: SpinVideoStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startTime: number }>({
    active: false,
    startX: 0,
    startTime: 0,
  });
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    } else {
      v.pause();
      setPlaying(false);
    }
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    v.pause();
    setPlaying(false);
    dragRef.current = { active: true, startX: e.clientX, startTime: v.currentTime || 0 };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const v = videoRef.current;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!v || !rect || !Number.isFinite(v.duration) || v.duration <= 0) return;
    const nextTime = computeScrubTimeFromDrag(
      dragRef.current.startTime,
      e.clientX - dragRef.current.startX,
      rect.width,
      v.duration,
    );
    v.currentTime = nextTime;
    setProgress(Math.round((nextTime / v.duration) * 100));
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
    setDragging(false);
  };

  return (
    <div
      ref={stageRef}
      data-testid="product-spin-video-stage"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={`relative h-full w-full select-none overflow-hidden bg-stone-950 touch-none ${
        dragging ? "cursor-grabbing" : "cursor-grab"
      }`}
    >
      <video
        ref={videoRef}
        src={src}
        aria-label={`${alt} 360 degree spin preview`}
        muted
        loop
        playsInline
        preload="metadata"
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (Number.isFinite(v.duration) && v.duration > 0) {
            setProgress(Math.round((v.currentTime / v.duration) * 100));
          }
        }}
        className="pointer-events-none h-full w-full object-cover"
      />
      <div className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-sm">
        <Rotate3d className="size-3.5" />
        360° Spin
      </div>
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-[10px] font-semibold text-white backdrop-blur-sm">
          <MoveHorizontal className="size-3" />
          {compact ? "Drag to rotate" : "Drag left / right to rotate 360°"}
        </span>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          aria-label={playing ? "Pause auto-rotate" : "Play auto-rotate"}
          className="pointer-events-auto inline-flex size-8 items-center justify-center rounded-full bg-white/95 text-[#174C3C] shadow-md transition hover:scale-105"
        >
          {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5 pl-0.5" />}
        </button>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/20">
        <div className="h-full bg-[#F5C542] transition-[width] duration-75" style={{ width: `${progress}%` }} />
      </div>
    </div>
  );
}

export function ProductMediaViewer({
  name,
  imageUrl,
  galleryImages,
  spinVideoUrl,
  open,
  onClose,
}: {
  name: string;
  imageUrl?: string | null;
  galleryImages?: string[] | null;
  spinVideoUrl?: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const slides: ProductMediaSlide[] = useMemo(
    () => buildProductMediaSlides({ imageUrl, galleryImages, spinVideoUrl }),
    [imageUrl, galleryImages, spinVideoUrl],
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setActiveIndex(0);
      setZoomed(false);
    }
  }, [open, imageUrl, spinVideoUrl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && slides.length > 1) {
        setActiveIndex((i) => (i + 1) % slides.length);
        setZoomed(false);
      }
      if (e.key === "ArrowLeft" && slides.length > 1) {
        setActiveIndex((i) => (i - 1 + slides.length) % slides.length);
        setZoomed(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, slides.length]);

  if (!open || slides.length === 0) return null;

  const safeIdx = Math.min(activeIndex, slides.length - 1);
  const current = slides[safeIdx];
  const goPrev = () => {
    setActiveIndex((i) => (i - 1 + slides.length) % slides.length);
    setZoomed(false);
  };
  const goNext = () => {
    setActiveIndex((i) => (i + 1) % slides.length);
    setZoomed(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${name} gallery and 360 degree view`}
      data-testid="product-media-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative flex w-full max-w-3xl flex-col overflow-hidden rounded-[28px] bg-[#FBF7EF] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#E8EDE8] bg-white px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="truncate text-base font-bold text-[#202923]">{name}</h3>
            <p className="text-xs text-[#69756E]">
              {current.label} · {safeIdx + 1} of {slides.length}
              {current.kind === "video" ? " · Drag left/right to rotate" : " · Tap image to zoom"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close product gallery"
            className="inline-flex size-9 items-center justify-center rounded-full border border-[#E8EDE8] bg-white text-[#202923] transition hover:bg-[#F6F8F6]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div
          className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-[#F2F4F2]"
          onTouchStart={(e) => {
            if (current.kind === "video") return;
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (current.kind === "video" || touchStartX.current === null || slides.length < 2) return;
            const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
            const dx = endX - touchStartX.current;
            touchStartX.current = null;
            if (dx > 50) goPrev();
            else if (dx < -50) goNext();
          }}
        >
          {current.kind === "video" ? (
            <SpinVideoStage src={current.url} alt={name} />
          ) : (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              aria-label={zoomed ? "Zoom out" : "Zoom in"}
              className="relative h-full w-full overflow-hidden focus:outline-none"
            >
              <img
                src={current.url}
                alt={`${name} — ${current.label}`}
                className={`h-full w-full object-contain transition-transform duration-300 ${
                  zoomed ? "scale-150 cursor-zoom-out" : "scale-100 cursor-zoom-in"
                }`}
              />
              {!zoomed && (
                <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-[10px] font-semibold text-white">
                  <ZoomIn className="size-3" />
                  Tap to zoom
                </span>
              )}
            </button>
          )}

          {slides.length > 1 && (
            <>
              <button
                type="button"
                onClick={goPrev}
                aria-label="Previous view"
                className="absolute left-3 top-1/2 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-[#202923] shadow-lg transition hover:bg-white"
              >
                <ChevronLeft className="size-5" />
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label="Next view"
                className="absolute right-3 top-1/2 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-[#202923] shadow-lg transition hover:bg-white"
              >
                <ChevronRight className="size-5" />
              </button>
            </>
          )}
        </div>

        {slides.length > 1 && (
          <div className="flex gap-2 overflow-x-auto border-t border-[#E8EDE8] bg-white p-3">
            {slides.map((slide, idx) => {
              const active = idx === safeIdx;
              return (
                <button
                  key={`${slide.kind}-${slide.url}`}
                  type="button"
                  onClick={() => {
                    setActiveIndex(idx);
                    setZoomed(false);
                  }}
                  aria-label={`View ${slide.label}`}
                  className={`relative size-16 shrink-0 overflow-hidden rounded-xl border-2 transition ${
                    active ? "border-[#174C3C] ring-2 ring-[#174C3C]/20" : "border-[#E8EDE8] opacity-80 hover:opacity-100"
                  }`}
                >
                  {slide.kind === "video" ? (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-[#174C3C] text-[10px] font-bold text-white">
                      <Rotate3d className="size-5" />
                      <span>360°</span>
                    </div>
                  ) : (
                    <img src={slide.url} alt={slide.label} className="h-full w-full object-cover" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Inline preview badge + compact thumbnail button for ScheduleDialog / Product cards. */
export function ProductSpinPreviewCard({
  src,
  alt,
}: {
  src: string;
  alt: string;
}) {
  return (
    <div className="aspect-video w-full overflow-hidden rounded-2xl border border-[#E8EDE8] bg-stone-950">
      <SpinVideoStage src={src} alt={alt} compact />
    </div>
  );
}
