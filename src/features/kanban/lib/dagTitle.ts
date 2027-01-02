export function dagTitle(title: string, notes?: string | null): string {
  const original = title.trim() || notes?.trim() || 'Untitled';
  const first = original.split(/\n|[.!?](?:\s|$)/, 1)[0].trim();
  const request = first.replace(/^(?:(?:can|could|would) (?:we|you) |i(?:'d like| want) (?:you )?to )?(?:please )?/i, '').trim();
  const label = request || first || original;
  if (label === original && title.trim()) return label;
  return label.replace(/^[a-z](?=[a-z])/, char => char.toUpperCase());
}
