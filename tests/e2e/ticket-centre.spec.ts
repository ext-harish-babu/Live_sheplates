import { test, expect } from "@playwright/test";
import { loginAsCustomer, switchTo, dismissTourIfOpen, openStaffNavIfCollapsed } from "./helpers";

const SUBJECT = `E2E delivery delay ${Date.now()}`;
const SENSITIVE_SUBJECT = `E2E sensitive ticket ${Date.now()}`;
const APPROVED_SENSITIVE_SUBJECT = `E2E approved sensitive ticket ${Date.now()}`;

test.describe("Ticket centre", () => {
  test("customer raises a ticket, operations resolves it, and admin's oversight view reflects the resolution", async ({ page }) => {
    await loginAsCustomer(page);
    await dismissTourIfOpen(page);

    const accountTrigger = page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first();
    await accountTrigger.click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    await page.getByLabel("Subject").fill(SUBJECT);
    await page.getByLabel("Details").fill("Playwright E2E: my last delivery arrived two hours late.");
    await page.getByRole("button", { name: "Create ticket" }).click();

    const ticketCard = page.locator(".surface-card", { hasText: SUBJECT });
    await expect(ticketCard).toBeVisible();
    await expect(ticketCard.getByText("Open", { exact: true })).toBeVisible();
    const ticketNumber = ticketCard.locator("span.font-mono");
    await expect(ticketNumber).toHaveText(/^TKT-\d{2}_\d{2}_\d{4}_\d{2}_\d{2}_\d{2}(?:_\d+)?$/);
    const originalTicketNumber = (await ticketNumber.textContent())?.trim();

    // Operations is the only role with a Resolve action.
    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const opsTicketCard = page.locator(".surface-card", { hasText: SUBJECT });
    await expect(opsTicketCard).toBeVisible();
    await expect(opsTicketCard.locator("span.font-mono")).toHaveText(originalTicketNumber || "");
    await opsTicketCard.getByRole("button", { name: "Resolve" }).click();
    await expect(opsTicketCard.getByText("Resolved", { exact: true })).toBeVisible();
    await expect(opsTicketCard.getByRole("button", { name: "Resolve" })).not.toBeVisible();

    // Admin gets a platform-wide, read-only oversight view — no create form,
    // no Resolve action, but the same ticket and its resolved status.
    await switchTo(page, "admin");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    await expect(page.getByRole("region", { name: "Ticket dashboard" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Internal Review/ })).not.toBeVisible();
    await expect(page.getByText(/ticket\(s\) currently open across the platform/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Create ticket" })).not.toBeVisible();
    const adminTicketCard = page.locator(".surface-card", { hasText: SUBJECT });
    await expect(adminTicketCard).toBeVisible();
    await expect(adminTicketCard.locator("span.font-mono")).toHaveText(originalTicketNumber || "");
    await expect(adminTicketCard.getByText("Resolved", { exact: true })).toBeVisible();
    await expect(adminTicketCard.getByRole("button", { name: "Resolve" })).not.toBeVisible();
    await page.getByRole("button", { name: /Resolved Tickets/ }).click();
    await expect(adminTicketCard).toBeVisible();
    await page.getByRole("button", { name: /Pending Tickets/ }).click();
    await expect(adminTicketCard).not.toBeVisible();
    await page.getByRole("button", { name: "View all tickets" }).click();
    await expect(adminTicketCard).toBeVisible();
  });

  test("Admin rejection is final and the remarks reach Operations and the ticket creator", async ({ page }) => {
    await loginAsCustomer(page);
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    await page.getByLabel("Subject").fill(SENSITIVE_SUBJECT);
    await page.getByLabel("Details").fill("Playwright E2E: this request requires Admin approval.");
    await page.getByRole("button", { name: "Create ticket" }).click();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const opsTicket = page.locator(".surface-card", { hasText: SENSITIVE_SUBJECT });
    await expect(opsTicket).toBeVisible();
    await expect(opsTicket.getByRole("button", { name: "Move to Internal Review" })).not.toBeVisible();
    await opsTicket.getByRole("button", { name: "Mark sensitive" }).click();
    await expect(opsTicket.getByText("Sensitive", { exact: true })).toBeVisible();
    await expect(opsTicket.getByRole("button", { name: "Resolve" })).not.toBeVisible();
    await opsTicket.getByRole("button", { name: "Submit for Admin Approval" }).click();
    let dialog = page.getByRole("dialog");
    await dialog.locator("#ticket-resolution-remarks").fill("Initial proposed resolution.");
    await dialog.getByRole("button", { name: "Submit for Admin Approval" }).click();
    await expect(opsTicket.getByText("Awaiting Approval", { exact: true })).toBeVisible();
    await expect(opsTicket.getByText("Initial proposed resolution.")).not.toBeVisible();

    await switchTo(page, "admin");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const adminTicket = page.locator(".surface-card", { hasText: SENSITIVE_SUBJECT });
    await expect(adminTicket).toBeVisible();
    await page.getByRole("button", { name: /Awaiting Approval/ }).click();
    await adminTicket.getByRole("button", { name: "Review for approval" }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Initial proposed resolution.")).toBeVisible();
    const rejectButton = dialog.getByRole("button", { name: "Reject & Notify Operations & Vendor" });
    await expect(rejectButton).toBeDisabled();
    await dialog.locator("#ticket-rejection-remarks").fill("Please include the missing verification step.");
    await rejectButton.click();
    await page.getByRole("button", { name: "View all tickets" }).click();
    await expect(adminTicket.getByText("Rejected", { exact: true })).toBeVisible();

    await switchTo(page, "customer");
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const customerReturnedTicket = page.locator(".surface-card", { hasText: SENSITIVE_SUBJECT });
    await expect(customerReturnedTicket.getByText("Rejected", { exact: true })).toBeVisible();
    await expect(customerReturnedTicket.getByText("Please include the missing verification step.")).toBeVisible();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const returnedTicket = page.locator(".surface-card", { hasText: SENSITIVE_SUBJECT });
    await expect(returnedTicket.getByText("Rejected", { exact: true })).toBeVisible();
    await expect(returnedTicket.getByText("Please include the missing verification step.")).toBeVisible();
    await expect(returnedTicket.getByRole("button", { name: "Revise resolution" })).not.toBeVisible();
    await expect(returnedTicket.getByRole("button", { name: "Submit for Admin Approval" })).not.toBeVisible();
  });

  test("Admin approval publishes final remarks to Operations and the ticket creator", async ({ page }) => {
    await loginAsCustomer(page);
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    await page.getByLabel("Subject").fill(APPROVED_SENSITIVE_SUBJECT);
    await page.getByLabel("Details").fill("Playwright E2E: approve this sensitive request.");
    await page.getByRole("button", { name: "Create ticket" }).click();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const opsTicket = page.locator(".surface-card", { hasText: APPROVED_SENSITIVE_SUBJECT });
    await opsTicket.getByRole("button", { name: "Mark sensitive" }).click();
    await opsTicket.getByRole("button", { name: "Submit for Admin Approval" }).click();
    let dialog = page.getByRole("dialog");
    await dialog.locator("#ticket-resolution-remarks").fill("Operations proposed approval.");
    await dialog.getByRole("button", { name: "Submit for Admin Approval" }).click();

    await switchTo(page, "admin");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const adminTicket = page.locator(".surface-card", { hasText: APPROVED_SENSITIVE_SUBJECT });
    await expect(adminTicket.getByText("Awaiting Approval", { exact: true })).toBeVisible();
    await adminTicket.getByRole("button", { name: "Review for approval" }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Operations proposed approval.")).toBeVisible();
    const approveButton = dialog.getByRole("button", { name: "Approve & Resolve" });
    await expect(approveButton).toBeDisabled();
    await dialog.locator("#ticket-admin-resolution-remarks").fill("Admin final resolution.");
    await approveButton.click();
    await expect(adminTicket.getByText("Resolved", { exact: true })).toBeVisible();
    await expect(adminTicket.getByText("Operations proposed approval.")).toBeVisible();
    await expect(adminTicket.getByText("Admin final resolution.")).toBeVisible();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const opsResolvedTicket = page.locator(".surface-card", { hasText: APPROVED_SENSITIVE_SUBJECT });
    await expect(opsResolvedTicket.getByText("Admin final resolution.")).toBeVisible();
    await expect(opsResolvedTicket.getByText("Operations proposed approval.")).not.toBeVisible();

    await switchTo(page, "customer");
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const customerResolvedTicket = page.locator(".surface-card", { hasText: APPROVED_SENSITIVE_SUBJECT });
    await expect(customerResolvedTicket.getByText("Admin final resolution.")).toBeVisible();
    await expect(customerResolvedTicket.getByText("Operations proposed approval.")).not.toBeVisible();
  });

  test("Standard ticket defaults to one-way, can upgrade to chat support, and disables messaging once resolved", async ({ page }) => {
    const subject = `E2E upgrade to chat ${Date.now()}`;
    await loginAsCustomer(page);
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();

    await expect(page.getByRole("radio", { name: /Standard Ticket/ })).toBeChecked();
    await page.getByLabel("Subject").fill(subject);
    await page.getByLabel("Details").fill("Playwright E2E: started as standard ticket.");
    await page.getByRole("button", { name: "Create ticket" }).click();

    const customerCard = page.locator(".surface-card", { hasText: subject });
    await expect(customerCard.getByText("Standard", { exact: true })).toBeVisible();
    const originalNumber = (await customerCard.locator("span.font-mono").textContent())?.trim();

    await customerCard.getByRole("button", { name: "Request Chat Support" }).click();
    await expect(customerCard.getByText("Chat requested", { exact: true })).toBeVisible();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const opsCard = page.locator(".surface-card", { hasText: subject });
    await expect(opsCard.locator("span.font-mono")).toHaveText(originalNumber || "");
    await expect(opsCard.getByText("Chat requested", { exact: true })).toBeVisible();
    await opsCard.getByRole("button", { name: "Enable Chat Support" }).click();
    await expect(opsCard.getByText("Chat Support", { exact: true })).toBeVisible();

    await opsCard.getByRole("button", { name: /Open Chat/ }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByLabel("Chat message").fill("Operations here, how can we help?");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByText("Operations here, how can we help?")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();

    await switchTo(page, "customer");
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const customerChatCard = page.locator(".surface-card", { hasText: subject });
    await expect(customerChatCard.getByText("1 unread")).toBeVisible();
    await customerChatCard.getByRole("button", { name: /Open Chat/ }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Operations here, how can we help?")).toBeVisible();
    await dialog.getByLabel("Chat message").fill("Please check order timing.");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByText("Please check order timing.")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    await opsCard.getByRole("button", { name: "Resolve" }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Please check order timing.")).toBeVisible();
    await dialog.locator("#ticket-resolution-remarks").fill("Resolved after two-way chat.");
    await dialog.getByRole("button", { name: "Resolve ticket" }).click();

    await expect(opsCard.getByText("Resolved", { exact: true })).toBeVisible();
    await opsCard.getByRole("button", { name: "View Chat History" }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Please check order timing.")).toBeVisible();
    await expect(dialog.getByLabel("Chat message")).not.toBeVisible();
    await expect(dialog.getByText(/Further messaging is disabled/)).toBeVisible();
  });

  test("Chat Support ticket allows Admin participation on sensitive tickets and preserves approval workflow", async ({ page }) => {
    const subject = `E2E sensitive chat ${Date.now()}`;
    await loginAsCustomer(page);
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();

    await page.getByRole("radio", { name: /Chat Support/ }).click();
    await page.getByLabel("Subject").fill(subject);
    await page.getByLabel("Details").fill("Playwright E2E: sensitive issue with chat enabled.");
    await page.getByRole("button", { name: "Create ticket" }).click();

    const customerCard = page.locator(".surface-card", { hasText: subject });
    await expect(customerCard.getByText("Chat Support", { exact: true })).toBeVisible();

    await switchTo(page, "operations");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const opsCard = page.locator(".surface-card", { hasText: subject });
    await opsCard.getByRole("button", { name: "Mark sensitive" }).click();
    await opsCard.getByRole("button", { name: "Submit for Admin Approval" }).click();
    let dialog = page.getByRole("dialog");
    await dialog.locator("#ticket-resolution-remarks").fill("Private internal ops proposal.");
    await dialog.getByRole("button", { name: "Submit for Admin Approval" }).click();

    await switchTo(page, "admin");
    await openStaffNavIfCollapsed(page);
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const adminCard = page.locator(".surface-card", { hasText: subject });
    await adminCard.getByRole("button", { name: /Open Chat/ }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Chat message").fill("Admin joining to confirm refund details.");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByText("Admin joining to confirm refund details.")).toBeVisible();
    await dialog.getByRole("button", { name: "Review for approval" }).click();
    await expect(dialog.getByText("Private internal ops proposal.")).toBeVisible();
    await dialog.locator("#ticket-admin-resolution-remarks").fill("Approved and resolved by Admin.");
    await dialog.getByRole("button", { name: "Approve & Resolve" }).click();

    await expect(adminCard.getByText("Resolved", { exact: true })).toBeVisible();
    await switchTo(page, "customer");
    await dismissTourIfOpen(page);
    await page.locator('[data-tour="account"]:visible, [data-tour="account-mobile"]:visible').first().click();
    await page.getByRole("button", { name: "Ticket centre" }).click();
    const resolvedCustomerCard = page.locator(".surface-card", { hasText: subject });
    await expect(resolvedCustomerCard.getByText("Approved and resolved by Admin.")).toBeVisible();
    await expect(resolvedCustomerCard.getByText("Private internal ops proposal.")).not.toBeVisible();
  });
});
