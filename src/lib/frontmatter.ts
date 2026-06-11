// Minimal markdown frontmatter parser shared by skills and agent
// definitions: a leading `---` block of simple `key: value` lines. No nested
// YAML — these files are authored by models and humans who get one level.

export type Frontmatter = {
  meta: Record<string, string>;
  body: string;
};

export function parseFrontmatter(raw: string): Frontmatter {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const kv = line.match(/^(\w+):\s*(.+)$/);
    if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.trim();
  }
  return { meta, body: raw.slice(m[0].length) };
}

/** Tool-safe slug: lowercase alnum with underscores. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}
