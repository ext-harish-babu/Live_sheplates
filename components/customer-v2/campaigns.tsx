"use client";
// The Marketplace banner for live campaigns. It shows what the Super Admin has set live for this
// customer's audience, rotates through up to six, and falls back to the standing promo when none is live.
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Timer } from "@/components/icons";
import type { LiveCampaign } from "@/lib/campaigns";
import { endsInLabel } from "@/lib/campaigns-rules";

export function CampaignBanner({ campaigns, fallback, onCta, onView, intervalMs = 6000 }: {
  campaigns: LiveCampaign[]; fallback: React.ReactNode; onCta: (campaign: LiveCampaign) => void; onView: (id: string) => void; intervalMs?: number;
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = campaigns.length;
  const safe = count ? Math.max(0, Math.min(index, count - 1)) : 0;
  const current = campaigns[safe];
  const currentId = current?.id;
  const viewed = useRef(onView);

  useEffect(() => { viewed.current = onView; }, [onView]);
  useEffect(() => { if (currentId) onView(currentId); }, [currentId, onView]);
  useEffect(() => {
    if (count < 2 || paused) return;
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return;
    const t = window.setInterval(() => setIndex((i) => (i + 1) % count), intervalMs);
    return () => window.clearInterval(t);
  }, [count, paused, intervalMs]);

  if (!current) return <>{fallback}</>;
  const ends = endsInLabel(current.endsAt);
  return <section aria-roledescription="carousel" aria-label="Offers and campaigns" data-testid="campaign-banner" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocusCapture={() => setPaused(true)} onBlurCapture={() => setPaused(false)}
    className="hm-hero" style={{ backgroundImage: `url(/design/home/banner${(safe % 3) + 1}.webp)` }}>
    <div key={current.id} data-campaign-id={current.id} aria-live="polite" className="hm-hero-in">
      {current.offer && <span className="hm-hero-offer">{current.offer}</span>}
      <h2 className="hm-hero-h" data-testid="campaign-headline">{current.headline}</h2>
      {current.subline && <p className="hm-hero-p">{current.subline}</p>}
      <div className="hm-hero-cta">
        <button type="button" onClick={() => onCta(current)} data-testid="campaign-cta" className="hm-btn">{current.ctaLabel}</button>
        {ends && <span className="hm-hero-ends"><Timer className="size-4" />Ends in {ends}</span>}
      </div>
    </div>
    {count > 1 && <>
      <div className="hm-hero-dots" role="tablist" aria-label="Choose a campaign">
        {campaigns.map((c, i) => <button key={c.id} type="button" role="tab" aria-selected={i === safe} aria-label={`Campaign ${i + 1} of ${count}: ${c.headline}`} onClick={() => setIndex(i)} className={i === safe ? "on" : ""} />)}
      </div>
      <div className="hm-hero-arrows">
        <button type="button" aria-label="Previous campaign" onClick={() => setIndex((safe - 1 + count) % count)}><ChevronLeft className="size-5" /></button>
        <button type="button" aria-label="Next campaign" onClick={() => setIndex((safe + 1) % count)}><ChevronRight className="size-5" /></button>
      </div>
    </>}
  </section>;
}

/** The standing hero from the design, shown when no campaign is live. */
export function HomeHeroDefault({ onCta }: { onCta: () => void }) {
  return <section aria-label="Welcome" className="hm-hero" style={{ backgroundImage: "url(/design/home/banner1.webp)" }}>
    <div className="hm-hero-in">
      <h2 className="hm-hero-h">Delicious Homely Food</h2>
      <p className="hm-hero-p">Enjoy the taste of freshly prepared, delicious homemade food made with love and the finest ingredients. Every bite brings you the comfort and flavour of home.</p>
      <div className="hm-hero-cta"><button type="button" onClick={onCta} className="hm-btn">Select your Plan</button></div>
    </div>
  </section>;
}
