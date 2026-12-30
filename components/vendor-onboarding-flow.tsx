"use client";

import { useSubscriptionOffer } from "@/components/subscription-offers";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  FileCheck2,
  ShieldCheck,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { getAccessToken, isLiveSupabaseMode } from "@/lib/supabase";
import {
  calculatePlanBilling,
  getConfigurablePlans,
  type PlanOffering,
  type VendorOnboardingDetails,
} from "@/lib/vendor-onboarding-config";
import { isFoodBrandVendor } from "@/lib/city-wide-brands";
import {
  VendorAgreementSection,
  type SavedAgreementRecord,
} from "@/components/vendor-agreement-modal";
import {
  BILLING_CYCLES,
  getBillingCycleMeta,
  normalizeBillingCycle,
  type BillingCycle,
  type PlanCode,
} from "@/lib/plans";

export function VendorPlanAndPaymentFlow({
  details,
  initialPlanCode,
  initialBillingCycle,
  initialAgreement,
  documentsReady = true,
  onBackToDetails,
  onSaveDraft,
  onComplete,
}: {
  details: VendorOnboardingDetails;
  initialPlanCode?: PlanCode | null;
  initialBillingCycle?: BillingCycle | string | null;
  initialAgreement?: SavedAgreementRecord | null;
  documentsReady?: boolean;
  onBackToDetails: () => void;
  onSaveDraft?: (planCode: PlanCode, billingCycle: BillingCycle) => Promise<void> | void;
  onComplete: (result: {
    planCode: PlanCode;
    billingCycle: BillingCycle;
    agreementRecordId?: string;
  }) => Promise<void> | void;
}) {
  const isFoodBrand = isFoodBrandVendor(details.vendorType) || isFoodBrandVendor(details.category);
  const [stage, setStage] = useState<"plan" | "agreement" | "submitted">(
    initialAgreement ? "agreement" : initialPlanCode ? "agreement" : "plan",
  );
  const [plans, setPlans] = useState<PlanOffering[]>(() => getConfigurablePlans());
  const [selectedPlan, setSelectedPlan] = useState<PlanCode>(
    isFoodBrand ? "crown" : (initialPlanCode || "crave"),
  );
  const [selectedCycle, setSelectedCycle] = useState<BillingCycle>(() =>
    normalizeBillingCycle(initialBillingCycle),
  );
  const [agreementRecord, setAgreementRecord] = useState<SavedAgreementRecord | null>(
    initialAgreement || null,
  );
  const [savedOffer, setSavedOffer] = useState<string | null>(null);
  const draftOffer = useSubscriptionOffer(undefined, selectedCycle, undefined, savedOffer, true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isFoodBrand && selectedPlan !== "crown") {
      setSelectedPlan("crown");
    }
  }, [isFoodBrand, selectedPlan]);

  useEffect(() => {
    if (!isLiveSupabaseMode()) return;
    getAccessToken().then(async (token) => {
      if (!token) return;
      const res = await fetch("/api/vendor/onboarding-flow", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const json = (await res.json().catch(() => ({}))) as {
        plans?: PlanOffering[];
        draft?: { details_json?: { subscriptionOffer?: string }; selected_plan_code?: PlanCode; billing_cycle?: string | null };
        subscriptionSummary?: { billingCycle?: string | null } | null;
        activeAgreement?: SavedAgreementRecord | null;
      };
      if (json.plans?.length) setPlans(json.plans);
      if (isFoodBrand) {
        setSelectedPlan("crown");
      } else if (json.draft?.selected_plan_code) {
        setSelectedPlan(json.draft.selected_plan_code);
      }
      const loadedCycle = json.draft?.billing_cycle || json.subscriptionSummary?.billingCycle;
      if (loadedCycle) setSelectedCycle(normalizeBillingCycle(loadedCycle));
      setSavedOffer(json.draft?.details_json?.subscriptionOffer || null);
      if (json.activeAgreement) setAgreementRecord(json.activeAgreement);
    }).catch(() => null);
  }, [isFoodBrand]);

  const effectiveSelectedPlan: PlanCode = isFoodBrand ? "crown" : selectedPlan;
  const billing = calculatePlanBilling(effectiveSelectedPlan, undefined, selectedCycle, plans);
  const cycleMeta = getBillingCycleMeta(selectedCycle);

  async function handleSelectPlan(code: PlanCode) {
    if (isFoodBrand && code !== "crown") {
      toast.error("Food Brand vendors must be on the Crown plan.");
      return;
    }
    const targetPlan: PlanCode = isFoodBrand ? "crown" : code;
    setSelectedPlan(targetPlan);
    if (agreementRecord && agreementRecord.plan_code !== targetPlan) {
      setAgreementRecord(null);
    }
    if (isLiveSupabaseMode()) {
      setBusy(true);
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/vendor/onboarding-flow", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            action: "select_plan",
            planCode: targetPlan,
            billingCycle: selectedCycle,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(json.error || "Could not select plan.");
      } catch (err) {
        toast.error(errorMessage(err, "Could not save selected plan."));
        setBusy(false);
        return;
      } finally {
        setBusy(false);
      }
    }
    setStage("agreement");
  }

  async function handleSubmitForVerification() {
    if (!documentsReady) {
      toast.error("Please complete all mandatory onboarding details and compliance documents first.");
      return;
    }
    if (!agreementRecord) {
      toast.error("Please review and sign the Vendor Partnership Agreement before submitting.");
      return;
    }
    setBusy(true);
    try {
      await onComplete({
        planCode: effectiveSelectedPlan,
        billingCycle: selectedCycle,
        agreementRecordId: agreementRecord.id,
      });
      setStage("submitted");
    } catch (err) {
      toast.error(errorMessage(err, "Could not submit application for verification."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-black">
        <div className="flex flex-wrap items-center gap-2">
          {[
            ["plan", "5. Choose Subscription Plan"],
            ["agreement", "6. Agreement & Submit for Verification"],
          ].map(([key, label]) => (
            <span
              key={key}
              className={`rounded-full px-3 py-1.5 ${
                stage === key
                  ? "bg-[var(--s-202923,#174C3C)] text-white"
                  : "bg-stone-100 text-stone-500"
              }`}
            >
              {label}
            </span>
          ))}
        </div>
        {onSaveDraft && stage !== "submitted" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onSaveDraft(effectiveSelectedPlan, selectedCycle)}
            data-testid="vendor-plan-save-draft"
            className="rounded-xl font-bold"
          >
            Save draft
          </Button>
        )}
      </div>

      {stage === "plan" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-black text-[var(--s-1e1f1a,#202923)]">Choose your subscription plan</h2>
              <p className="text-xs text-stone-500">Select your preferred billing cycle and plan. Nothing is charged until verification.</p>
            </div>
            <Button type="button" variant="outline" onClick={onBackToDetails} className="rounded-xl">
              <ArrowLeft className="size-4 mr-1" /> Edit details
            </Button>
          </div>
          <div className="rounded-2xl border border-stone-200 bg-white p-3">
            <p className="mb-2 text-[11px] font-black uppercase tracking-wider text-stone-500">Billing Cycle</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {BILLING_CYCLES.map((cycle) => {
                const active = selectedCycle === cycle.code;
                return (
                  <button
                    key={cycle.code}
                    type="button"
                    onClick={() => {
                      setSelectedCycle(cycle.code);
                      if (agreementRecord) setAgreementRecord(null);
                    }}
                    className={`rounded-xl border px-3 py-2 text-left transition ${
                      active
                        ? "border-[var(--s-cc3a1e,#174C3C)] bg-[var(--s-cc3a1e,#174C3C)] text-white"
                        : "border-stone-200 bg-stone-50 text-[var(--s-1e1f1a,#202923)] hover:border-stone-300"
                    }`}
                  >
                    <div className="text-xs font-black">{cycle.label}</div>
                    <div className={`text-[10px] ${active ? "text-white/85" : "text-stone-500"}`}>{cycle.durationLabel}</div>
                  </button>
                );
              })}
            </div>
          </div>
          {isFoodBrand && (
            <div className="rounded-2xl border border-[#EBD596] bg-[#FCF1C8]/70 px-4 py-3 text-xs font-semibold text-[#A33F27]">
              Food Brand vendors are enrolled in the <b>Crown</b> plan by default. Other plans are disabled for this category.
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {plans.map((plan) => {
              const lockedOut = isFoodBrand && plan.code !== "crown";
              const cycleBilling = calculatePlanBilling(plan.code, plan.gstPercent, selectedCycle, plans);
              return (
              <div
                key={plan.code}
                className={`flex flex-col justify-between rounded-3xl border p-5 ${
                  lockedOut
                    ? "border-stone-200 bg-stone-50 opacity-60"
                    : effectiveSelectedPlan === plan.code
                      ? "border-[var(--s-202923,#174C3C)] bg-[var(--s-fcf1c8,#EAEAEA)]/60 ring-2 ring-[var(--s-cc3a1e,#174C3C)]/20"
                      : "border-stone-200 bg-white"
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-black">{plan.name}</h3>
                    <div className="flex items-center gap-1.5">
                      {cycleBilling.savingsInr > 0 && (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-black text-emerald-800">
                          Save ₹{cycleBilling.savingsInr.toFixed(0)} ({cycleBilling.savingsPercent}% vs monthly)
                        </span>
                      )}
                      {isFoodBrand && plan.code === "crown" && (
                        <span className="rounded-full bg-[#202923] px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white">Default · Required</span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3">
                    <span className="text-2xl font-black">₹{cycleBilling.baseInr.toLocaleString("en-IN")}</span>
                    <span className="text-xs text-stone-500"> / {cycleMeta.durationLabel} + {cycleBilling.gstPercent}% GST (₹{cycleBilling.totalInr.toFixed(2)} total)</span>
                    {selectedCycle !== "monthly" && cycleBilling.savingsInr > 0 && (
                      <p className="mt-1 text-[11px] font-semibold text-emerald-700">
                        Equivalent to ₹{Math.round(cycleBilling.baseInr / cycleMeta.months).toLocaleString("en-IN")}/mo instead of ₹{cycleBilling.monthlyBaseInr.toLocaleString("en-IN")}/mo
                      </p>
                    )}
                  </div>
                  <ul className="mt-4 space-y-1.5 text-xs text-stone-600">
                    {plan.highlights.map((item) => (
                      <li key={item} className="flex items-center gap-2">
                        <Check className="size-3.5 text-[var(--s-a33f27,#174C3C)] shrink-0" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <Button
                  type="button"
                  disabled={busy || lockedOut}
                  onClick={() => void handleSelectPlan(plan.code)}
                  className="mt-5 h-11 w-full rounded-xl bg-[var(--s-cc3a1e,#174C3C)] font-black text-white disabled:bg-stone-300 disabled:text-stone-600"
                >
                  {lockedOut ? "Crown Plan Required" : `Select ${plan.name} (${cycleMeta.label})`}
                  {!lockedOut && <ArrowRight className="size-4 ml-1" />}
                </Button>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {stage === "agreement" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" onClick={() => setStage("plan")} className="rounded-xl">
              <ArrowLeft className="size-4 mr-1" /> Change plan / cycle
            </Button>
            <div className="rounded-full bg-[var(--s-fcf1c8,#EAEAEA)] px-3 py-1 text-xs font-bold text-[var(--s-a33f27,#174C3C)]">
              Selected: {billing.planName} · {cycleMeta.label} (Total ₹{billing.totalInr.toFixed(2)} · billed after verification)
            </div>
          </div>
          <div className="rounded-2xl border border-stone-200 bg-white p-4 text-xs" data-testid="onboarding-price-breakdown">
            <p className="mb-2 text-[11px] font-black uppercase tracking-wider text-stone-500">Subscription Price Breakdown</p>
            <div className="grid gap-2 sm:grid-cols-5">
              <div><span className="text-stone-500">Subscription Plan</span><div className="font-black text-[var(--s-1e1f1a,#202923)]">{billing.planName}</div></div>
              <div><span className="text-stone-500">Billing Cycle</span><div className="font-black text-[var(--s-1e1f1a,#202923)]">{cycleMeta.label} ({cycleMeta.durationLabel})</div></div>
              <div><span className="text-stone-500">Base Amount</span><div className="font-black text-[var(--s-1e1f1a,#202923)]">₹{billing.baseInr.toFixed(2)}</div></div>
              <div><span className="text-stone-500">GST ({billing.gstPercent}%)</span><div className="font-black text-[var(--s-1e1f1a,#202923)]">₹{billing.gstInr.toFixed(2)}</div></div>
              <div><span className="text-stone-500">Total Payable Amount</span><div className="font-black text-[var(--s-a33f27,#174C3C)]">₹{billing.totalInr.toFixed(2)}</div></div>
            </div>
          </div>
          {selectedCycle === "monthly" && !draftOffer.end && (
            <p className="text-sm">Your first month includes 5 free days for 35 days total. Renewals last 30 days.</p>
          )}
          {isLiveSupabaseMode() && draftOffer.field}
          <VendorAgreementSection
            details={details}
            planCode={effectiveSelectedPlan}
            billingCycle={selectedCycle}
            planPrices={plans}
            existingRecord={agreementRecord}
            onMissingDetails={onBackToDetails}
            onAgreed={(rec) => {
              setAgreementRecord(rec);
            }}
          />
          <div className="rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fbf8ef,#EAEAEA)] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-stone-600">
              <p className="font-bold text-[var(--s-1e1f1a,#202923)]">No payment is collected before verification</p>
              <p>Once Operations verifies your documents, you will receive a dedicated Razorpay payment link to complete subscription payment.</p>
            </div>
            <Button
              type="button"
              disabled={busy || draftOffer.busy || !agreementRecord || !documentsReady}
              onClick={() => void handleSubmitForVerification()}
              className="h-11 rounded-xl bg-[var(--s-cc3a1e,#174C3C)] font-black text-white hover:bg-[var(--s-a8301a,#174C3C)]"
            >
              <ShieldCheck className="size-4 mr-1.5" />
              {busy ? "Submitting…" : "Submit for Verification"}
            </Button>
          </div>
        </div>
      )}

      {stage === "submitted" && (
        <div className="space-y-4 rounded-3xl border border-emerald-200 bg-emerald-50 p-6 text-center">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-white text-emerald-600 shadow-sm">
            <BadgeCheck className="size-8" />
          </div>
          <h3 className="text-xl font-black text-emerald-950">Submitted for Verification</h3>
          <p className="text-sm text-emerald-900">
            Your application and <b>{billing.planName}</b> plan selection have been sent to Sheplates Operations. Once verified, you will receive a payment link.
          </p>
          <div className="flex items-center justify-center gap-2 text-xs font-bold text-emerald-800">
            <FileCheck2 className="size-4" />
            <span>You can track verification progress and fix any flagged documents on your Verification Status page.</span>
          </div>
        </div>
      )}
    </div>
  );
}
