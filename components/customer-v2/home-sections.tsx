"use client";
// Home page sections from the design (web app "Sheplates Home"): She Agent picks, category rows, Grocery & Kitchen tiles and Popular Today.
// They only draw things. Data, wishlist, scheduling and navigation all stay in the page that renders them.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Heart, MapPin, Play } from "@/components/icons";
import type { MapVendor } from "@/components/nearby-vendors-map";
import type { FoodShort } from "@/lib/food-shorts";
import { usePoster } from "@/components/campaign-poster";
import type { LiveCampaign } from "@/lib/campaigns";
import type { V3State, Vendor } from "@/components/sheplates-v3";
import { DesignIcon } from "./design-icon";
import { LazyMap, vendorDistanceKm } from "./discover";
import { categoryEmoji, PhotoTile, vendorPhoto, vendorRating } from "./kit";

export type TileData = {
  id: string;
  name: string;
  media: ReactNode;                 // the product picture (or its glyph)
  mark: ReactNode;                  // veg / non-veg mark, when the vendor has set one
  price: string;
  nutrition: string;                // "120 kcal . 7 g protein" or "Nutrition pending"
  description?: string;
  distance?: string;                // "2.3 km"
  vendorLine?: string;              // "Harish Bakery · 1 piece · Delivery only"
  unit?: string;                    // "5 kg"
  rating?: { average: string; count: string } | null;
  availableToday?: boolean;
  wishlisted: boolean;
  onWish: () => void;
  onSchedule: () => void;
};

/** One product card. `pick` and `row` are the Home cards, `popular` the large one, `shop` the Marketplace card and `wish` the wishlist card. */
export function ProductTile({ tile, variant }: { tile: TileData; variant: "pick" | "row" | "popular" | "shop" | "wish" }) {
  const popular = variant === "popular";
  const shop = variant === "shop" || variant === "wish";
  const schedule = <button type="button" onClick={tile.onSchedule} className="hm-pt-btn"><DesignIcon name="schedules" className="hm-ico" />Schedule</button>;
  return <article className={`sh hm-pt hm-pt-${variant}`}>
    <div className="hm-pt-img">
      {tile.media}
      <button type="button" onClick={tile.onWish} aria-label={tile.wishlisted ? "Remove from wishlist" : "Save to wishlist"} aria-pressed={tile.wishlisted} className={`hm-pt-heart${tile.wishlisted ? " on" : ""}`}><Heart className="size-5" /></button>
    </div>
    <div className="hm-pt-body">
      <div className="hm-pt-name"><h3>{tile.name}</h3>{tile.mark}</div>
      {tile.availableToday && (
        <span className="inline-flex w-fit items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-black text-emerald-800" data-testid="available-today-tag">
          Available Today
        </span>
      )}
      {shop ? <>
        {tile.unit && <p className="hm-pt-unit">{tile.unit}</p>}
        {tile.rating && <p className="hm-pt-rate"><b aria-hidden="true">★</b>{tile.rating.average}<i>({tile.rating.count})</i></p>}
        {variant === "wish" ? <div className="hm-pt-foot"><p className="hm-pt-price">{tile.price}</p>{schedule}</div> : <><p className="hm-pt-price">{tile.price}</p>{schedule}</>}
      </> : popular ? <>
        <div className="hm-pt-meta">{tile.distance && <span><DesignIcon name="clock" className="hm-ico" />{tile.distance}</span>}<span className="hm-pt-nut">{tile.nutrition}</span></div>
        {tile.vendorLine && <p className="hm-pt-line">{tile.vendorLine}</p>}
        {tile.rating && <p className="hm-pt-rate"><b aria-hidden="true">★</b>{tile.rating.average}<i>({tile.rating.count})</i></p>}
        <p className="hm-pt-price">{tile.price}</p>
      </> : <>
        <div className="hm-pt-meta"><span>{tile.price}</span><span>{tile.nutrition}</span></div>
        {tile.description && <p className="hm-pt-desc">{tile.description}</p>}
      </>}
      {!shop && schedule}
    </div>
  </article>;
}

/** She Agent · for you: five picks on a white band. */
export function AgentPicks({ tiles, intro, onAsk, onHide }: { tiles: TileData[]; intro: string; onAsk: () => void; onHide: () => void }) {
  if (!tiles.length) return null;
  return <section className="sh hm-picks" aria-label="She Agent picks"><div className="hm-in">
    <div className="hm-picks-head">
      <div>
        <p className="hm-eyebrow">She Agent · for you</p>
        <h2 className="hm-title hm-picks-title">A few useful picks, based on your marketplace and preferences.</h2>
        <p className="hm-sub">{intro}</p>
      </div>
      <div className="hm-picks-act">
        <button type="button" className="hm-agent" onClick={onAsk}><DesignIcon name="sheagent" className="hm-ico" />Ask to She Agent</button>
        <button type="button" className="hm-hide" onClick={onHide}>Hide</button>
      </div>
    </div>
    <div className="hm-pt-grid">{tiles.map((tile) => <ProductTile key={tile.id} tile={tile} variant="pick" />)}</div>
  </div></section>;
}

/** A titled, scrolling row of small product cards on a grey band (Fresh Fruits & Vegetables). */
export function ProductRow({ title, tiles, onSeeAll }: { title: string; tiles: TileData[]; onSeeAll?: () => void }) {
  if (!tiles.length) return null;
  return <section className="sh hm-prow" aria-label={title}><div className="hm-in">
    <div className="hm-title-row"><h2 className="hm-title">{title}</h2>{onSeeAll && <button type="button" className="hm-see" onClick={onSeeAll}>See all</button>}</div>
    <div className="hm-pt-scroll hide-scrollbar">{tiles.map((tile) => <ProductTile key={tile.id} tile={tile} variant="row" />)}</div>
  </div></section>;
}

/** Grocery & Kitchen: big picture tiles. Each one opens the marketplace search for that word. */
export const GROCERY_TILES: { label: string; query: string; image: string }[] = [
  { label: "Atta, Rice & Dal", query: "atta", image: "grocery1" },
  { label: "Masalas", query: "masala", image: "grocery2" },
  { label: "Oils & Ghee", query: "oil", image: "grocery3" },
  { label: "Cereals & Breakfast", query: "cereal", image: "grocery4" },
  { label: "Noodles, Pasta & Vermicelli", query: "noodles", image: "grocery5" },
  { label: "Frozen Food", query: "frozen", image: "grocery6" },
  { label: "Dry Fruits & Nut Mix", query: "nuts", image: "grocery7" },
];

export function GroceryTiles({ onOpen }: { onOpen: (query: string) => void }) {
  return <section className="sh hm-gro" aria-label="Grocery and kitchen"><div className="hm-in">
    <h2 className="hm-title">Grocery &amp; Kitchen</h2>
    <div className="hm-gro-grid">{GROCERY_TILES.map((tile) => <button key={tile.label} type="button" onClick={() => onOpen(tile.query)} className="hm-gro-tile"><img src={`/design/home/${tile.image}.webp`} alt="" loading="lazy" width={300} height={320} /><span>{tile.label}</span></button>)}</div>
  </div></section>;
}

/** Popular Today: large cards on a cream band. */
export function PopularToday({ tiles, onSeeAll }: { tiles: TileData[]; onSeeAll: () => void }) {
  if (!tiles.length) return null;
  return <section className="sh hm-pop" aria-label="Popular today"><div className="hm-in">
    <div className="hm-title-row"><h2 className="hm-title">Popular Today</h2><button type="button" className="hm-see" onClick={onSeeAll}>See all</button></div>
    <div className="hm-pop-grid">{tiles.map((tile) => <ProductTile key={tile.id} tile={tile} variant="popular" />)}</div>
  </div></section>;
}

/** Repeat all live offers below Popular Categories, including the featured campaign. */
function PromoCard({ campaign: c, index, onCta }: { campaign: LiveCampaign; index: number; onCta: (campaign: LiveCampaign) => void }) {
  const poster = usePoster(c.posterPath);
  return <button type="button" onClick={() => onCta(c)}
    className={poster ? "hm-promo-card hm-promo-poster" : `hm-promo-card tone${index % 4}`}>
    {poster && (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={poster} alt="" />
    )}
    {c.offer && <span className="hm-promo-offer">{c.offer}</span>}
    <b>{c.headline}</b>
    {c.subline && <i>{c.subline}</i>}
    <span className="hm-promo-cta">{c.ctaLabel}</span>
  </button>;
}

export function PromoBand({ campaigns, onCta }: { campaigns: LiveCampaign[]; onCta: (campaign: LiveCampaign) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const track = row.current;
    if (!track) return;
    const resize = new ResizeObserver(() => setOverflow(track.scrollWidth > track.clientWidth + 1));
    resize.observe(track);
    if (track.firstElementChild) resize.observe(track.firstElementChild);
    return () => resize.disconnect();
  }, [campaigns.length]);

  function advance(direction: number) {
    const track = row.current;
    if (!track || track.children.length < 2) return;
    const [first, second] = track.querySelectorAll("button");
    const step = second.offsetLeft - first.offsetLeft;
    const end = track.scrollWidth - track.clientWidth;
    const left = direction > 0 && track.scrollLeft >= end - 1 ? 0
      : direction < 0 && track.scrollLeft <= 1 ? end
      : track.scrollLeft + direction * step;
    track.scrollTo({ left });
  }

  if (!campaigns.length) return null;
  return <section className="sh hm-promo" aria-label="Offers" aria-roledescription="carousel">
    <div className="hm-in">
      <div ref={row} className="hm-promo-row hide-scrollbar">
        {campaigns.map((c, i) => <PromoCard key={c.id} campaign={c} index={i} onCta={onCta} />)}
      </div>
      {overflow && <div className="hm-promo-controls">
        <button type="button" aria-label="Previous offer" onClick={() => advance(-1)}><ChevronLeft className="size-5" /></button>
        <button type="button" aria-label="Next offer" onClick={() => advance(1)}><ChevronRight className="size-5" /></button>
      </div>}
    </div>
  </section>;
}

/** Trending Stories: the nearby Food Shorts as big video cards. Playing and liking use the same player and like store as the Stories page. */
export function TrendingStories({ shorts, liked, onLike, onOpen, onSeeAll }: { shorts: FoodShort[]; liked: string[]; onLike: (id: string) => void; onOpen: (list: FoodShort[], index: number) => void; onSeeAll: () => void }) {
  if (!shorts.length) return null;
  const list = shorts.slice(0, 12);
  return <section className="sh hm-stories" aria-label="Trending stories"><div className="hm-in">
    <div className="hm-title-row"><h2 className="hm-title">Trending Stories</h2><button type="button" className="hm-see" onClick={onSeeAll}>See all</button></div>
    <div className="hm-st-row hide-scrollbar">{list.map((short, i) => {
      const isLiked = liked.includes(short.id);
      return <article key={short.id} className="hm-st">
        <div className="hm-st-media" role="button" tabIndex={0} aria-label={`Play ${short.title}`} onClick={() => onOpen(list, i)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(list, i); } }}>
          {short.thumbUrl ? <img src={short.thumbUrl} alt="" loading="lazy" /> : <div className="hm-st-blank" />}
          <span className="hm-st-play"><Play className="size-7 fill-current" /></span>
          <span className="hm-st-pill"><Heart className="size-3" />{short.likeCount + (isLiked ? 1 : 0)}<i>· {short.viewCount} views</i></span>
          <button type="button" className={`hm-pt-heart${isLiked ? " on" : ""}`} aria-label={isLiked ? "Unlike" : "Like"} aria-pressed={isLiked} onClick={(e) => { e.stopPropagation(); onLike(short.id); }}><Heart className="size-6" /></button>
        </div>
        <h3>{short.title}</h3>
        <p><span className="hm-st-av">{short.vendorName?.[0] ?? "S"}</span>By {short.vendorName}</p>
      </article>;
    })}</div>
  </div></section>;
}

/** Map: vendor list beside the live map. The Following / Trending / Shorts views live on the Map page, so those chips open it. */
export function HomeMap({ state, profile, vendors, onOpenVendor, onOpenMap }: { state: V3State; profile: { latitude?: number; longitude?: number; address?: string }; vendors: Vendor[]; onOpenVendor: (id: string) => void; onOpenMap: () => void }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [radius, setRadius] = useState(10);
  const hasPin = Number.isFinite(profile.latitude) && Number.isFinite(profile.longitude);
  // the map is created before the page has finished laying out; ask it to measure itself again
  useEffect(() => { const timers = [250, 900, 2000].map((ms) => window.setTimeout(() => window.dispatchEvent(new Event("resize")), ms)); return () => timers.forEach(window.clearTimeout); }, []);
  const rows = useMemo(() => vendors
    .filter((v) => Number.isFinite(v.latitude) && Number.isFinite(v.longitude))
    .map((vendor) => ({ vendor, distance: vendorDistanceKm(profile, vendor) }))
    .filter((r) => r.distance == null || r.distance <= radius)
    .filter((r) => !query.trim() || `${r.vendor.businessName} ${r.vendor.category} ${r.vendor.address ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9)), [vendors, profile, radius, query]);
  const mapVendors: MapVendor[] = rows.map(({ vendor, distance }) => ({ id: vendor.id, name: vendor.businessName, lat: vendor.latitude!, lng: vendor.longitude!, distanceKm: distance ?? 0, verified: vendor.verification === "Verified", emoji: categoryEmoji(vendor.category), photoUrl: vendorPhoto(state, vendor), kind: "vendor", shortCount: 0 }));
  if (!hasPin) return null;
  return <section className="sh hm-map" aria-label="Map"><div className="hm-in">
    <h2 className="hm-title">Map</h2>
    <div className="hm-map-box">
      <aside className="hm-map-side">
        <label className="hm-map-search"><DesignIcon name="search" className="hm-ico" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Business on map" aria-label="Search business on map" /></label>
        <div className="hm-map-chips" role="tablist" aria-label="Map views">
          <button type="button" role="tab" aria-selected="true" className="on">Nearby</button>
          {["Following", "Trending", "Shorts"].map((c) => <button key={c} type="button" role="tab" aria-selected="false" onClick={onOpenMap}>{c}</button>)}
        </div>
        <div className="hm-map-list">{rows.length ? rows.map(({ vendor, distance }) => {
          const rating = vendorRating(state, vendor.id);
          const kind = vendor.delivery && vendor.pickup ? "Delivery & pickup" : vendor.pickup ? "Pickup only" : "Delivery only";
          return <div key={vendor.id} className={`hm-map-item${selected === vendor.id ? " on" : ""}`} onClick={() => setSelected(vendor.id)}>
            <PhotoTile imageUrl={vendorPhoto(state, vendor)} category={vendor.category} initial={vendor.businessName?.[0]} className="hm-map-ph" emojiSize={34} />
            <div>
              <h3>{vendor.businessName}</h3>
              <p>{distance != null && <span><DesignIcon name="clock" className="hm-ico" />{distance.toFixed(1)} km</span>}{rating && <span><b aria-hidden="true">★</b>{rating.average.toFixed(1)}</span>}</p>
              <p className="hm-map-kind">{vendor.category} · {kind}</p>
              <button type="button" aria-label={`Open ${vendor.businessName}`} onClick={(e) => { e.stopPropagation(); onOpenVendor(vendor.id); }}>{["Home food", "Caterer", "Cloud kitchen", "Ready to cook", "Bakery", "Snacks"].includes(vendor.category) ? "View Menu" : "View Store"}</button>
            </div>
          </div>;
        }) : <p className="hm-map-empty"><MapPin className="size-4" />No business within {radius} km.</p>}</div>
      </aside>
      <div className="hm-map-canvas"><LazyMap customerLat={profile.latitude!} customerLng={profile.longitude!} vendors={mapVendors} radiusKm={radius} onRadiusChange={setRadius} height={736} photoPins selectedId={selected || mapVendors[0]?.id} onPinClick={setSelected} /></div>
    </div>
  </div></section>;
}
