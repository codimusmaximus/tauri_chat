// Obsidian-style wikilink helpers — pure functions, no app state.
//
// Convention: notes are .md files (usually under /notes/). `[[Name]]` links
// to the note whose filename is Name.md (case-insensitive, anywhere in the
// workspace, /notes/ preferred). `[[Name|label]]` displays `label`. The
// knowledge network IS the link graph; backlinks are computed by scanning.

const WIKILINK = /\[\[([^\]|[]+)(?:\|([^\]]+))?\]\]/g;

/** Display name of a note file: basename without the .md extension. */
export function noteName(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/i, "");
}

/**
 * Rewrite `[[Name]]` / `[[Name|label]]` into standard markdown links with a
 * `wikilink:` scheme, so a stock markdown renderer can process them and the
 * anchor component can intercept the scheme. Skips fenced code blocks and
 * inline code spans.
 */
export function preprocessWikilinks(md: string): string {
  // Split out fenced blocks first, then inline code, so links inside either
  // stay literal.
  return md
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/)
    .map((chunk, i) => {
      if (i % 2 === 1) return chunk; // fenced block
      return chunk
        .split(/(`[^`\n]*`)/)
        .map((piece, j) => {
          if (j % 2 === 1) return piece; // inline code
          return piece.replace(WIKILINK, (_m, name: string, label?: string) => {
            const target = name.trim();
            const text = (label ?? target).trim();
            return `[${text}](wikilink:${encodeURIComponent(target)})`;
          });
        })
        .join("");
    })
    .join("");
}

/** Note names referenced by `[[...]]` in a document (deduped, in order). */
export function extractWikilinks(md: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of md.matchAll(WIKILINK)) {
    const name = m[1]!.trim();
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/**
 * Resolve a wikilink name to a workspace path: a .md file whose basename
 * matches (case-insensitive). /notes/ wins over other locations; ties break
 * by shortest path.
 */
export function resolveNote(name: string, paths: string[]): string | undefined {
  const want = name.trim().toLowerCase();
  const hits = paths.filter(
    (p) => p.toLowerCase().endsWith(".md") && noteName(p).toLowerCase() === want,
  );
  if (hits.length === 0) return undefined;
  hits.sort((a, b) => {
    const an = a.toLowerCase().startsWith("/notes/") ? 0 : 1;
    const bn = b.toLowerCase().startsWith("/notes/") ? 0 : 1;
    if (an !== bn) return an - bn;
    return a.length - b.length;
  });
  return hits[0];
}

/** Does `md` contain a wikilink to the note called `name`? */
export function linksTo(md: string, name: string): boolean {
  const want = name.trim().toLowerCase();
  for (const m of md.matchAll(WIKILINK)) {
    if (m[1]!.trim().toLowerCase() === want) return true;
  }
  return false;
}
