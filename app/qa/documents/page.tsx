import { notFound } from "next/navigation";
import { documentQaEnabled } from "@/lib/document-validation-server";
import SampleReview from "./sample-review";

export const dynamic = "force-dynamic";

export default function DocumentQaPage() {
  if (!documentQaEnabled()) notFound();
  return <SampleReview />;
}
