import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const migrationSql = fs.readFileSync(
  path.join(root, "supabase", "migrations", "20261211000100_ticket_two_way_chat.sql"),
  "utf8"
);
const ticketsTs = fs.readFileSync(path.join(root, "lib", "tickets.ts"), "utf8");
const v3Tsx = fs.readFileSync(path.join(root, "components", "sheplates-v3.tsx"), "utf8");

test("ticket two-way chat migration defines communication_method, read tracking, and RPCs", () => {
  assert.match(migrationSql, /communication_method text not null default 'standard'/);
  assert.match(migrationSql, /check \(communication_method in \('standard', 'chat'\)\)/);
  assert.match(migrationSql, /create table if not exists public\.support_ticket_reads/);
  assert.match(migrationSql, /create or replace function public\.request_ticket_chat_support/);
  assert.match(migrationSql, /create or replace function public\.enable_ticket_chat_support/);
  assert.match(migrationSql, /create or replace function public\.send_ticket_chat_message/);
  assert.match(migrationSql, /create or replace function public\.mark_ticket_chat_read/);
  assert.match(migrationSql, /t\.status not in \('resolved', 'closed', 'rejected'\)/);
});

test("lib/tickets.ts exports two-way chat API and defaults to standard", () => {
  assert.match(ticketsTs, /export type CommunicationMethod = "standard" \| "chat"/);
  assert.match(ticketsTs, /const method: CommunicationMethod = input\.communicationMethod === "chat" \? "chat" : "standard"/);
  assert.match(ticketsTs, /export async function requestLiveTicketChat/);
  assert.match(ticketsTs, /export async function enableLiveTicketChat/);
  assert.match(ticketsTs, /export async function sendLiveTicketChatMessage/);
  assert.match(ticketsTs, /export async function markLiveTicketChatRead/);
  assert.match(ticketsTs, /export function subscribeLiveTicketChat/);
});

test("TicketCentre UI supports communication preference, chat upgrade, unread badge, and read-only history", () => {
  assert.match(v3Tsx, /Preferred Communication Method/);
  assert.match(v3Tsx, /Standard Ticket \(One-Way Communication\)/);
  assert.match(v3Tsx, /Chat Support \(Two-Way Communication\)/);
  assert.match(v3Tsx, /Request Chat Support/);
  assert.match(v3Tsx, /Enable Chat Support/);
  assert.match(v3Tsx, /View Chat History/);
  assert.match(v3Tsx, /Further messaging is disabled, and the conversation history is retained for reference\./);
});
