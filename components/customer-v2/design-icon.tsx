// Icons from the design team's asset set (public/design/icons). They are drawn in black, so each one is used as a mask
// and painted with the current text colour: the active tab, hover and disabled states recolour them with plain CSS.
import type { CSSProperties, ComponentType } from "react";

export type DesignIconName = "home" | "marketplace" | "fooddrops" | "stories" | "map" | "quotation" | "schedules" | "orders" | "sheagent" | "wishlists" | "notification" | "viewcart" | "userprofile" | "search" | "search-filters" | "dropdownarrow" | "clock" | (string & {});

export function DesignIcon({ name, className = "" }: { name: DesignIconName; className?: string }) {
  return <span aria-hidden="true" className={`di ${className}`} style={{ "--di": `url(/design/icons/${name}.svg)` } as CSSProperties} />;
}

/** A component for one design icon, so it can stand in wherever a lucide-style icon was used. */
export const designIcon = (name: DesignIconName): ComponentType<{ className?: string }> => {
  const Icon = ({ className }: { className?: string }) => <DesignIcon name={name} className={className} />;
  Icon.displayName = `DesignIcon(${name})`;
  return Icon;
};
