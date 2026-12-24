"use client";

import { Truck } from "@/components/icons";
import {
  DELIVERY_SLABS,
  EXTRA_STEP_FEE,
  EXTRA_STEP_KM,
  MIN_DELIVERY_FEE,
  deliveryFeeForDistance,
} from "@/lib/billing";
import { isCityWideBrandsVendor } from "@/lib/city-wide-brands";

const formatInr = (value: number) => `₹${Number.isInteger(value) ? value : value.toFixed(2)}`;

export function VendorCatalogDeliveryFeeCard({
  vendor,
}: {
  vendor: {
    category?: string;
    vendorType?: string;
    radiusKm: number;
    delivery: boolean;
    pickup: boolean;
    deliveryFeeOverride?: number;
    fixedDeliveryCharge?: number;
  };
}) {
  const isFoodBrand = isCityWideBrandsVendor(vendor.category) || isCityWideBrandsVendor(vendor.vendorType);
  const radius = Math.max(1, Number(vendor.radiusKm) || 5);
  const hasCustomFlat =
    !isFoodBrand &&
    vendor.deliveryFeeOverride != null &&
    Number.isFinite(Number(vendor.deliveryFeeOverride)) &&
    Number(vendor.deliveryFeeOverride) >= MIN_DELIVERY_FEE;
  const flatFee = hasCustomFlat
    ? Math.max(MIN_DELIVERY_FEE, Math.round(Number(vendor.deliveryFeeOverride) * 100) / 100)
    : null;
  const foodBrandFlat = isFoodBrand
    ? vendor.fixedDeliveryCharge != null && Number(vendor.fixedDeliveryCharge) > 0
      ? Math.round(Number(vendor.fixedDeliveryCharge) * 100) / 100
      : vendor.deliveryFeeOverride != null && Number(vendor.deliveryFeeOverride) > 0
        ? Math.round(Number(vendor.deliveryFeeOverride) * 100) / 100
        : MIN_DELIVERY_FEE
    : null;

  const tiers = DELIVERY_SLABS.map((slab, idx) => {
    const prevKm = idx === 0 ? 0 : DELIVERY_SLABS[idx - 1].upToKm;
    const withinRadius = prevKm < radius;
    return {
      label: idx === 0 ? `0 – ${slab.upToKm} km` : `${prevKm} – ${slab.upToKm} km`,
      fee: slab.fee,
      withinRadius,
    };
  });

  const maxSlabKm = DELIVERY_SLABS[DELIVERY_SLABS.length - 1].upToKm;
  const hasExtendedRadius = !isFoodBrand && flatFee === null && radius > maxSlabKm;
  const maxDistanceFee = deliveryFeeForDistance(radius);

  return (
    <section
      aria-label="Delivery fee schedule and vendor earnings"
      data-testid="catalog-delivery-fee-card"
      className="surface-card rounded-[24px] p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]">
            <Truck className="size-5" />
          </div>
          <div>
            <h3 className="text-sm font-black text-[var(--s-1e1f1a,#202923)]">
              Delivery fee schedule &amp; earnings
            </h3>
            <p className="mt-0.5 text-xs text-[var(--s-565b50,#69756E)]">
              {isFoodBrand
                ? "Flat Food Brands delivery fee applied across Chennai"
                : flatFee !== null
                  ? `Flat delivery fee configured for your ${radius} km service radius`
                  : `Distance-based delivery fee across your ${radius} km service radius`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-black text-emerald-800">
            100% paid to you · 0% commission
          </span>
          <span className="inline-flex items-center rounded-full border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] px-3 py-1 text-[11px] font-bold text-[var(--s-a33f27,#174C3C)]">
            {isFoodBrand ? "Chennai-wide · Delivery" : vendor.delivery ? `Up to ${radius} km` : "Self pickup only"}
          </span>
        </div>
      </div>

      {!vendor.delivery && !isFoodBrand ? (
        <div className="rounded-2xl border border-amber-200 bg-[#FFF4CF]/70 px-4 py-3 text-xs font-semibold text-[#795900]">
          Vendor delivery is currently disabled (Self pickup: ₹0). Enable Vendor delivery in <b>Store &amp; radius</b> to earn distance-based delivery fees starting from {formatInr(MIN_DELIVERY_FEE)} per order.
        </div>
      ) : isFoodBrand && foodBrandFlat !== null ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)]/65 px-4 py-3 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Chennai service area
              </div>
              <div className="text-xs font-semibold text-[var(--s-1e1f1a,#202923)]">Flat rate per delivery</div>
            </div>
            <div className="text-lg font-black text-[var(--s-a33f27,#174C3C)]">{formatInr(foodBrandFlat)}</div>
          </div>
        </div>
      ) : flatFee !== null ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)]/65 px-4 py-3 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                0 – {radius} km
              </div>
              <div className="text-xs font-semibold text-[var(--s-1e1f1a,#202923)]">Store flat delivery rate</div>
            </div>
            <div className="text-lg font-black text-[var(--s-a33f27,#174C3C)]">{formatInr(flatFee)}</div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {tiers.map((tier) => (
            <div
              key={tier.label}
              className={`rounded-2xl border px-3.5 py-2.5 transition ${
                tier.withinRadius
                  ? "border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fbf8ef,#EAEAEA)]"
                  : "border-stone-200/70 bg-stone-50/70 opacity-55"
              }`}
            >
              <div className="text-[11px] font-bold text-[var(--s-565b50,#69756E)]">{tier.label}</div>
              <div className="mt-0.5 text-base font-black text-[var(--s-a33f27,#174C3C)]">
                {formatInr(tier.fee)}
              </div>
              <div className="text-[10px] font-semibold text-[var(--s-565b50,#69756E)]">
                {tier.withinRadius ? "Active slab" : "Beyond radius"}
              </div>
            </div>
          ))}
          {hasExtendedRadius && (
            <div className="rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)]/65 px-3.5 py-2.5">
              <div className="text-[11px] font-bold text-[var(--s-565b50,#69756E)]">
                {maxSlabKm} – {radius} km
              </div>
              <div className="mt-0.5 text-base font-black text-[var(--s-a33f27,#174C3C)]">
                +{formatInr(EXTRA_STEP_FEE)} / {EXTRA_STEP_KM} km
              </div>
              <div className="text-[10px] font-semibold text-[var(--s-565b50,#69756E)]">
                Up to {formatInr(maxDistanceFee)}
              </div>
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] font-medium text-[var(--s-565b50,#69756E)]">
        Minimum {formatInr(MIN_DELIVERY_FEE)} per delivery · Customer pays the delivery fee at checkout and 100% is credited to your weekly vendor payout with zero commission deducted
        {vendor.pickup && !isFoodBrand ? " (Self pickup orders carry ₹0 delivery fee)." : "."}
      </p>
    </section>
  );
}
