"use client";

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
import type { PlanCode } from "@/lib/plans";

export function VendorPlanAndPaymentFlow({
  details,
  initialPlanCode,
  initialAgreement,
  documentsReady = true,
  onBackToDetails,
  onComplete,
}: {
  details: VendorOnboardingDetails;
  initialPlanCode?: PlanCode | null;
  initialAgreement?: SavedAgreementRecord | null;
  documentsReady?: boolean;
  onBackToDetails: () => void;
  onComplete: (result: { planCode: PlanCode; agreementRecordId?: string }) => Promise<void> | void;
}) {
  const isFoodBrand = isFoodBrandVendor(details.vendorType) || isFoodBrandVendor(details.category);
  const [stage, setStage] = useState<"plan" | "agreement" | "submitted">(
    initialAgreement ? "agreement" : initialPlanCode ? "agreement" : "plan",
  );
  const [plans, setPlans] = useState<PlanOffering[]>(() => getConfigurablePlans());
  const [selectedPlan, setSelectedPlan] = useState<PlanCode>(
    isFoodBrand ? "crown" : (initialPlanCode || "crave"),
  );
  const [agreementRecord, setAgreementRecord] = useState<SavedAgreementRecord | null>(
    initialAgreement || null,
  );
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
        draft?: { selected_plan_code?: PlanCode };
        activeAgreement?: SavedAgreementRecord | null;
      };
      if (json.plans?.length) setPlans(json.plans);
      if (isFoodBrand) {
        setSelectedPlan("crown");
      } else if (json.draft?.selected_plan_code) {
        setSelectedPlan(json.draft.selected_plan_code);
      }
      if (json.activeAgreement) setAgreementRecord(json.activeAgreement);
    }).catch(() => null);
  }, [isFoodBrand]);

  const effectiveSelectedPlan: PlanCode = isFoodBrand ? "crown" : selectedPlan;
  const billing = calculatePlanBilling(effectiveSelectedPlan);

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
          body: JSON.stringify({ action: "select_plan", planCode: targetPlan }),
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
      await onComplete({ planCode: effectiveSelectedPlan, agreementRecordId: agreementRecord.id });
      setStage("submitted");
    } catch (err) {
      toast.error(errorMessage(err, "Could not submit application for verification."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-xs font-black">
        {[
          ["plan", "5. Choose Subscription Plan"],
          ["agreement", "6. Agreement & Submit for Verification"],
        ].map(([key, label]) => (
          <span
            key={key}
            className={`rounded-full px-3 py-1.5 ${
              stage === key
                ? "bg-[#202923] text-white"
                : "bg-stone-100 text-stone-500"
            }`}
          >
            {label}
          </span>
        ))}
      </div>

      {stage === "plan" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-black text-[#1E1F1A]">Choose your subscription plan</h2>
              <p className="text-xs text-stone-500">Nothing is charged yet. You will review the agreement first.</p>
            </div>
            <Button type="button" variant="outline" onClick={onBackToDetails} className="rounded-xl">
              <ArrowLeft className="size-4 mr-1" /> Edit details
            </Button>
          </div>
          {isFoodBrand && (
            <div className="rounded-2xl border border-[#EBD596] bg-[#FCF1C8]/70 px-4 py-3 text-xs font-semibold text-[#A33F27]">
              Food Brand vendors are enrolled in the <b>Crown</b> plan by default. Other plans are disabled for this category.
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {plans.map((plan) => {
              const lockedOut = isFoodBrand && plan.code !== "crown";
              return (
              <div
                key={plan.code}
                className={`flex flex-col justify-between rounded-3xl border p-5 ${
                  lockedOut
                    ? "border-stone-200 bg-stone-50 opacity-60"
                    : effectiveSelectedPlan === plan.code
                      ? "border-[#202923] bg-[#FCF1C8]/60 ring-2 ring-[#CC3A1E]/20"
                      : "border-stone-200 bg-white"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-black">{plan.name}</h3>
                    {isFoodBrand && plan.code === "crown" && (
                      <span className="rounded-full bg-[#202923] px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white">Default · Required</span>
                    )}
                  </div>
                  <div className="mt-3">
                    <span className="text-2xl font-black">₹{plan.monthlyFeeInr}</span>
                    <span className="text-xs text-stone-500"> / month + {plan.gstPercent}% GST (₹{plan.totalAmountInr} total)</span>
                  </div>
                  <ul className="mt-4 space-y-1.5 text-xs text-stone-600">
                    {plan.highlights.map((item) => (
                      <li key={item} className="flex items-center gap-2">
                        <Check className="size-3.5 text-[#A33F27] shrink-0" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <Button
                  type="button"
                  disabled={busy || lockedOut}
                  onClick={() => void handleSelectPlan(plan.code)}
                  className="mt-5 h-11 w-full rounded-xl bg-[#CC3A1E] font-black text-white disabled:bg-stone-300 disabled:text-stone-600"
                >
                  {lockedOut ? "Crown Plan Required" : `Select ${plan.name}`}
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
              <ArrowLeft className="size-4 mr-1" /> Change plan
            </Button>
            <div className="rounded-full bg-[#FCF1C8] px-3 py-1 text-xs font-bold text-[#A33F27]">
              Selected plan: {billing.planName} (₹{billing.baseInr} + {billing.gstPercent}% GST = ₹{billing.totalInr.toFixed(2)}/mo · billed after verification)
            </div>
          </div>
          <VendorAgreementSection
            details={details}
            planCode={effectiveSelectedPlan}
            existingRecord={agreementRecord}
            onMissingDetails={onBackToDetails}
            onAgreed={(rec) => {
              setAgreementRecord(rec);
            }}
          />
          <div className="rounded-2xl border border-[#EBD596] bg-[#FBF8EF] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-stone-600">
              <p className="font-bold text-[#1E1F1A]">No payment is collected before verification</p>
              <p>Once Operations verifies your documents, you will receive a dedicated Razorpay payment link to complete subscription payment.</p>
            </div>
            <Button
              type="button"
              disabled={busy || !agreementRecord || !documentsReady}
              onClick={() => void handleSubmitForVerification()}
              className="h-11 rounded-xl bg-[#CC3A1E] font-black text-white hover:bg-[#A8301A]"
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
