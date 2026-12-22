"use client";
/* eslint-disable @next/next/no-img-element */

/*
 * Pieces for the about, blog and contact pages. Text lives in page-copy.json, one entry per block and one
 * string per designed line. data-t and data-p take each line and picture to its design position
 * (app/pages.css); on narrow screens the same elements flow as ordinary content.
 */
import copy from "./page-copy.json";

export type CopyId = keyof typeof copy;

export function T({ id, as = id }: { id: CopyId; as?: CopyId }) {
  return <>{copy[id].map((line, index) => <span key={line} data-t={`${as}-${index}`}>{line} </span>)}</>;
}

export function Pic({ id, alt = "", className }: { id: string; alt?: string; className?: string }) {
  return <img data-p={id} className={className} src={`/design/site/${id}.webp`} alt={alt} loading="lazy" />;
}

export const Deco = ({ id }: { id: string }) => <i data-p={id} className="pg-deco" aria-hidden="true" />;
