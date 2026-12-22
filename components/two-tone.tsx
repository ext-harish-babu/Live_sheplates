// The design's two-line page heading: the first part in heavy capitals, the rest in light italic.
// The text is unchanged for screen readers and searches; only the line break and style differ.
export function TwoTone({ text }: { text: string }) {
  const clean = text.trim();
  const at = clean.includes(" & ") ? clean.indexOf(" & ") : clean.includes(", ") ? clean.indexOf(", ") + 1 : clean.lastIndexOf(" ");
  if (at <= 0) return <>{clean}</>;
  return <><span className="tt-a">{clean.slice(0, at)}</span>{" "}<em className="tt-b">{clean.slice(at).trim()}</em></>;
}
