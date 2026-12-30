export const sampleTypes = {
  "Rental Agreement": "address_proof",
  "Lease Agreement": "address_proof",
  "Gas Bill": "address_proof",
  "Electricity Bill": "address_proof",
  "Water Bill": "address_proof",
  "Property Tax Receipt": "address_proof",
  "Occupancy Agreement": "address_proof",
  "GST Registration Certificate": "gst_certificate",
  "FSSAI Certificate": "food_certificate",
  "PAN Card": "pan",
  "Bank Proof": "bank_details",
  "Aadhaar Card": "government_id",
} as const;

export type SampleType = keyof typeof sampleTypes;
export function needsAddress(type: SampleType) {
  return ["address_proof", "gst_certificate", "food_certificate"].includes(sampleTypes[type]);
}
export type SampleRow = {
  id: string;
  type: SampleType;
  label: string;
  status: "pending" | "verified" | "rejected";
  inspect: boolean;
  review: boolean;
};
