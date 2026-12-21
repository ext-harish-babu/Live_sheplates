"use client";
// Home page sections from the design (web app "Sheplates Home"): She Agent picks, category rows, Grocery & Kitchen tiles and Popular Today.
// They only draw things. Data, wishlist, scheduling and navigation all stay in the page that renders them.
import type { ReactNode } from "react";
import { Heart } from "@/components/icons";
import { DesignIcon } from "./design-icon";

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
  rating?: { average: string; count: string } | null;
  wishlisted: boolean;
  onWish: () => void;
  onSchedule: () => void;
};

/** One product card. `pick` and `row` are the small cards; `popular` is the large one with the price and rating. */
export function ProductTile({ tile, variant }: { tile: TileData; variant: "pick" | "row" | "popular" }) {
  const popular = variant === "popular";
  return <article className={`sh hm-pt hm-pt-${variant}`}>
    <div className="hm-pt-img">
      {tile.media}
      <button type="button" onClick={tile.onWish} aria-label={tile.wishlisted ? "Remove from wishlist" : "Save to wishlist"} aria-pressed={tile.wishlisted} className={`hm-pt-heart${tile.wishlisted ? " on" : ""}`}><Heart className="size-5" /></button>
    </div>
    <div className="hm-pt-body">
      <div className="hm-pt-name"><h3>{tile.name}</h3>{tile.mark}</div>
      {popular ? <>
        <div className="hm-pt-meta">{tile.distance && <span><DesignIcon name="clock" className="hm-ico" />{tile.distance}</span>}<span className="hm-pt-nut">{tile.nutrition}</span></div>
        {tile.vendorLine && <p className="hm-pt-line">{tile.vendorLine}</p>}
        {tile.rating && <p className="hm-pt-rate"><b aria-hidden="true">★</b>{tile.rating.average}<i>({tile.rating.count})</i></p>}
        <p className="hm-pt-price">{tile.price}</p>
      </> : <>
        <div className="hm-pt-meta"><span>{tile.price}</span><span>{tile.nutrition}</span></div>
        {tile.description && <p className="hm-pt-desc">{tile.description}</p>}
      </>}
      <button type="button" onClick={tile.onSchedule} className="hm-pt-btn"><DesignIcon name="schedules" className="hm-ico" />Schedule</button>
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
