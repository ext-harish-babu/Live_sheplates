// Vendor, operations and super admin screens have their own palette. Canvas drawings and map layers cannot read CSS
// variables, so they pick the colour here; everything else uses the --s-* variables in app/theme-staff.css.
export function staffColour(staff: string, customer: string): string {
  return typeof document !== "undefined" && document.documentElement.classList.contains("theme-staff") ? staff : customer;
}
