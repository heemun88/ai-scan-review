// Validate the original text before any URL parser can fold dot segments or escapes.
export function canonicalRepository(url: string): string | undefined {
  const match = /^https:\/\/github\.com\/([a-z0-9-]{1,39})\/([a-z0-9._-]{1,104})\/?$/i.exec(url);
  if (!match) return;
  const owner = match[1]?.toLowerCase();
  const name = match[2]?.toLowerCase().replace(/\.git$/, "");
  if (
    !owner ||
    /^-|--|-$/.test(owner) ||
    !name ||
    name.length > 100 ||
    name === "." ||
    name === ".." ||
    name.endsWith(".git")
  )
    return;
  return `${owner}/${name}`;
}
export function isScanId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}
