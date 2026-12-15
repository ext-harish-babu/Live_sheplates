export const PAYMENT_LINK_VALIDITY_HOURS = 48;
export const PAYMENT_LINK_VALIDITY_MS = PAYMENT_LINK_VALIDITY_HOURS * 60 * 60 * 1000;
export const PAYMENT_LINK_VALIDITY_NOTICE =
  "This payment link is valid for 48 hours from the time of generation.";

/** Calculates the 48-hour expiry timestamp from the payment link generation time. */
export function computePaymentLinkExpiry(generatedAtMs = Date.now()): Date {
  return new Date(generatedAtMs + PAYMENT_LINK_VALIDITY_MS);
}

/** Returns true when a payment link is marked expired or its 48-hour validity window has elapsed. */
export function isPaymentLinkExpired(
  expiresAt?: string | null,
  status?: string | null,
  nowMs = Date.now(),
): boolean {
  if (status === "expired") return true;
  if (status === "paid" || status === "cancelled") return false;
  if (!expiresAt) return false;
  const expiryMs = new Date(String(expiresAt)).getTime();
  return Number.isFinite(expiryMs) && expiryMs <= nowMs;
}

/** Formats an expiry timestamp in IST for emails and Admin/Operations dashboards. */
export function formatPaymentLinkExpiryIst(expiresAt?: string | null): string {
  if (!expiresAt) return "";
  const dt = new Date(String(expiresAt));
  if (!Number.isFinite(dt.getTime())) return "";
  return `${dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  })} IST`;
}
