-- V11.1 — Food Drops Discount Redesign
-- Adds optional custom discount image_url to public.food_drops so vendors can
-- attach a promotional image to each discounted product offer with custom
-- starts_at and ends_at dates.

alter table public.food_drops
  add column if not exists image_url text;
