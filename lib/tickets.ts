// Support tickets live in the database, so a ticket raised by a vendor or a customer reaches Operations and the Super Admin,
// and a ticket Operations resolves shows as resolved for everyone. Row-level security decides who can see and change which ticket.
import { getSupabaseBrowserClient } from "@/lib/supabase";

export type TicketStatus = "Open" | "In progress" | "Waiting on user" | "Awaiting Approval" | "Rejected" | "Resolved";
export type LiveTicket = {
  id: string; number: string; creatorEmail: string; creatorRole: "customer" | "vendor" | "operations" | "admin"; vendorId?: string;
  subject: string; category: string; priority: "Low" | "Normal" | "High" | "Urgent"; status: TicketStatus; description: string;
  attachmentName?: string; attachmentPath?: string; createdVia: "Portal" | "She Agent"; at: string;
  isSensitive: boolean; proposedResolutionRemarks?: string; rejectionRemarks?: string;
  /** the note staff wrote when they resolved the ticket; the creator sees it too */
  resolutionRemarks?: string; resolvedAt?: string; resolvedBy?: string;
};

const ATTACHMENT_BUCKET = "ticket-attachments";
export const TICKET_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
/** PDFs and photos only, up to 5 MB. Returns the problem, or "" when the file is fine. */
export function ticketAttachmentProblem(file: { name: string; size: number; type: string }): string {
  const okType = file.type === "application/pdf" || /^image\/(png|jpe?g|webp)$/.test(file.type) || /\.(pdf|png|jpe?g|webp)$/i.test(file.name);
  if (!okType) return "Attach a PDF or a photo (JPG, PNG or WebP).";
  if (file.size > TICKET_ATTACHMENT_MAX_BYTES) return "Please attach a document smaller than 5 MB.";
  return "";
}

const STATUS_FROM_DB: Record<string, TicketStatus> = { open: "Open", in_progress: "In progress", waiting_on_user: "Waiting on user", internal_review: "In progress", awaiting_approval: "Awaiting Approval", rejected: "Rejected", resolved: "Resolved", closed: "Resolved" };
const PRIORITY_FROM_DB: Record<string, LiveTicket["priority"]> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

type Row = {
  id: string; ticket_number: string; created_by: string; creator_role: LiveTicket["creatorRole"]; vendor_id: string | null; subject: string; category: string; priority: string;
  status: string; is_sensitive: boolean; created_via: string; created_at: string;
  creator?: { full_name?: string | null } | { full_name?: string | null }[] | null;
  support_ticket_messages?: Array<{ body: string; attachment_name: string | null; attachment_path?: string | null; author_id?: string | null; created_at: string }> | null;
};

type ApprovalRow = {
  ticket_id: string; operations_proposed_remarks: string | null;
};

type ReviewFeedbackRow = { ticket_id: string; rejection_remarks: string | null };

function mapRow(row: Row, approval: ApprovalRow | undefined, feedback: ReviewFeedbackRow | undefined, myId: string, myEmail: string): LiveTicket {
  const creator = Array.isArray(row.creator) ? row.creator[0] : row.creator;
  const messages = [...(row.support_ticket_messages || [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const first = messages[0];
  const status = feedback?.rejection_remarks?.trim() ? "Rejected" : STATUS_FROM_DB[row.status] || "Open";
  // The resolution note is the latest message written by someone other than the creator.
  const note = status === "Resolved" ? [...messages.slice(1)].reverse().find((m) => m.author_id && m.author_id !== row.created_by) : undefined;
  const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return {
    id: row.id, number: row.ticket_number,
    creatorEmail: row.created_by === myId ? myEmail : (creator?.full_name || row.creator_role),
    creatorRole: row.creator_role, vendorId: row.vendor_id || undefined, subject: row.subject, category: row.category,
    priority: PRIORITY_FROM_DB[row.priority] || "Normal", status, description: first?.body || "",
    isSensitive: row.is_sensitive, proposedResolutionRemarks: approval?.operations_proposed_remarks || undefined,
    rejectionRemarks: feedback?.rejection_remarks || undefined,
    attachmentName: first?.attachment_name || undefined, attachmentPath: first?.attachment_path || undefined, createdVia: row.created_via === "she_agent" ? "She Agent" : "Portal",
    at: when(row.created_at),
    resolutionRemarks: note?.body,
    resolvedAt: note ? when(note.created_at) : undefined, resolvedBy: note ? (note.author_id === myId ? myEmail : "Sheplates support") : undefined,
  };
}

async function me() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Tickets need a live account.");
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Error("Please sign in again.");
  return { supabase, id: data.user.id, email: data.user.email || "" };
}

export async function loadLiveTickets(): Promise<LiveTicket[]> {
  const { supabase, id, email } = await me();
  const full = "id,ticket_number,created_by,creator_role,vendor_id,subject,category,priority,status,is_sensitive,created_via,created_at,creator:profiles!support_tickets_created_by_fkey(full_name),support_ticket_messages(body,attachment_name,attachment_path,author_id,created_at)";
  const loadAllRows = async (select: string): Promise<Row[]> => {
    const rows: Row[] = [];
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const result = await supabase.from("support_tickets").select(select)
        .order("created_at", { ascending: false }).order("ticket_number", { ascending: false }).order("id", { ascending: true })
        .range(from, from + pageSize - 1);
      if (result.error) throw result.error;
      const page = (result.data || []) as unknown as Row[];
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  };
  let rows: Row[];
  try {
    rows = await loadAllRows(full);
  } catch {
    // If the creator's profile cannot be read, still list the tickets.
    rows = await loadAllRows(full.replace(",creator:profiles!support_tickets_created_by_fkey(full_name)", ""));
  }
  const approvalRows: ApprovalRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const result = await supabase.from("support_ticket_approvals")
      .select("ticket_id,operations_proposed_remarks")
      .order("ticket_id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (result.error) throw result.error;
    const page = (result.data || []) as ApprovalRow[];
    approvalRows.push(...page);
    if (page.length < pageSize) break;
  }
  const feedbackRows: ReviewFeedbackRow[] = [];
  for (let from = 0; ; from += pageSize) {
    const result = await supabase.from("support_ticket_review_feedback")
      .select("ticket_id,rejection_remarks")
      .order("ticket_id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (result.error) throw result.error;
    const page = (result.data || []) as ReviewFeedbackRow[];
    feedbackRows.push(...page);
    if (page.length < pageSize) break;
  }
  const approvalsByTicket = new Map(approvalRows.map((approval) => [approval.ticket_id, approval]));
  const feedbackByTicket = new Map(feedbackRows.map((feedback) => [feedback.ticket_id, feedback]));
  return rows.map((row) => mapRow(row, approvalsByTicket.get(row.id), feedbackByTicket.get(row.id), id, email));
}

export async function createLiveTicket(input: { subject: string; description: string; category: string; role: LiveTicket["creatorRole"]; vendorId?: string; attachment?: File; createdVia?: LiveTicket["createdVia"]; priority?: LiveTicket["priority"] }): Promise<LiveTicket> {
  const { supabase, id, email } = await me();
  // The file goes first, into the creator's own folder (storage rules allow only the creator and staff to read it).
  let attachmentName: string | null = null, attachmentPath: string | null = null;
  if (input.attachment) {
    const problem = ticketAttachmentProblem(input.attachment);
    if (problem) throw new Error(problem);
    const safe = input.attachment.name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-80) || "attachment";
    attachmentPath = `${id}/${crypto.randomUUID()}/${safe}`;
    const uploaded = await supabase.storage.from(ATTACHMENT_BUCKET).upload(attachmentPath, input.attachment, { contentType: input.attachment.type || undefined, upsert: false });
    if (uploaded.error) throw new Error("The attachment could not be uploaded. Please try again.");
    attachmentName = input.attachment.name.slice(0, 200);
  }
  const inserted = await supabase.from("support_tickets").insert({
    created_by: id, creator_role: input.role, vendor_id: input.vendorId || null, subject: input.subject.trim().slice(0, 200), category: input.category.toLowerCase(), priority: (input.priority || "Normal").toLowerCase(), status: "open", created_via: input.createdVia === "She Agent" ? "she_agent" : "portal",
  }).select("id,ticket_number,created_by,creator_role,vendor_id,subject,category,priority,status,created_via,created_at").single();
  if (inserted.error) throw inserted.error;
  const message = await supabase.from("support_ticket_messages").insert({ ticket_id: inserted.data.id, author_id: id, body: input.description.trim().slice(0, 4000), attachment_name: attachmentName, attachment_path: attachmentPath });
  if (message.error) throw message.error;
  const ticket = mapRow({ ...(inserted.data as unknown as Row), is_sensitive: false, support_ticket_messages: [{ body: input.description.trim(), attachment_name: attachmentName, attachment_path: attachmentPath, author_id: id, created_at: new Date().toISOString() }] }, undefined, undefined, id, email);
  return ticket;
}

async function runTicketAction(name: string, args: Record<string, string>) {
  const { supabase } = await me();
  const result = await supabase.rpc(name, args);
  if (result.error?.code === "PGRST202") {
    throw new Error("The sensitive-ticket database migrations are missing from this Supabase project. Apply all pending ticket migrations listed in supabase/SETUP.md, then retry.");
  }
  if (name === "operations_submit_sensitive_ticket_for_approval" && result.error?.message.includes("Internal Review")) {
    throw new Error("This Supabase project still has the old Internal Review workflow. Apply migration 20261208000300_remove_internal_review_status.sql in the Supabase SQL Editor, then retry.");
  }
  if (result.error) throw result.error;
}

export async function markLiveTicketSensitive(ticketId: string) {
  await runTicketAction("operations_mark_ticket_sensitive", { p_ticket_id: ticketId });
}

export async function submitLiveTicketForApproval(ticketId: string, remarks: string) {
  const note = remarks.trim().slice(0, 1000);
  if (!note) throw new Error("Please enter resolution remarks before submitting for Admin approval.");
  await runTicketAction("operations_submit_sensitive_ticket_for_approval", { p_ticket_id: ticketId, p_remarks: note });
}

export async function approveLiveSensitiveTicket(ticketId: string, remarks: string) {
  const note = remarks.trim().slice(0, 1000);
  if (!note) throw new Error("Please enter Admin resolution remarks before resolving this ticket.");
  await runTicketAction("admin_approve_sensitive_ticket", { p_ticket_id: ticketId, p_remarks: note });
}

export async function rejectLiveSensitiveTicket(ticketId: string, remarks: string) {
  const note = remarks.trim().slice(0, 1000);
  if (!note) throw new Error("Please enter rejection remarks before sending this ticket back.");
  await runTicketAction("admin_reject_sensitive_ticket", { p_ticket_id: ticketId, p_remarks: note });
}

/** Staff resolve a ticket with a note the creator can read. The note is saved as a ticket message, then the ticket is closed. */
export async function resolveLiveTicket(ticketId: string, remarks: string) {
  const note = remarks.trim().slice(0, 1000);
  if (!note) throw new Error("Please enter resolution remarks before resolving this ticket.");
  await runTicketAction("resolve_non_sensitive_support_ticket", { p_ticket_id: ticketId, p_remarks: note });
}

/** A short-lived link to a ticket's attachment. Only the creator and staff are allowed to make one. */
export async function ticketAttachmentUrl(path: string): Promise<string> {
  const { supabase } = await me();
  const signed = await supabase.storage.from(ATTACHMENT_BUCKET).createSignedUrl(path, 600);
  if (signed.error || !signed.data?.signedUrl) throw new Error("The attachment could not be opened.");
  return signed.data.signedUrl;
}
