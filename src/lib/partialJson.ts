// Forgiving parser for a JSON object that may be truncated mid-stream.
// Returns each top-level field that's been seen so far, with the value
// already decoded if possible and a `partial` flag for fields whose value
// hasn't fully arrived yet.
//
// Designed for assistant-ui tool-call args streaming: Anthropic emits
// partial_json deltas like `{"path":"/foo.txt","content":"line1\nlin`
// and we want to surface that to the UI live without waiting for the full
// JSON to land.

export type PartialField = {
  key: string;
  /** True only if a string value's closing quote hasn't arrived yet. Other
   * value types are always either fully parsed or absent from the list. */
  partial: boolean;
  /** Parsed JS value when `partial` is false. For partial strings, the
   * progressively-decoded prefix (escape sequences resolved). */
  value: unknown;
};

/**
 * Parse the top-level keys of a (possibly truncated) JSON object. Returns
 * an empty list if the input doesn't look like an object at all.
 *
 * Limitations (intentional — keeps the parser simple and the model's input
 * surface predictable):
 *  - Only flat objects; nested values are treated as opaque until complete.
 *  - Comments / trailing commas are not accepted (they aren't valid JSON).
 */
export function parsePartialObject(input: string): PartialField[] {
  const p = new Parser(input);
  return p.parseObject();
}

class Parser {
  private i = 0;

  constructor(private readonly s: string) {}

  parseObject(): PartialField[] {
    this.skipWs();
    if (this.peek() !== "{") return [];
    this.i++;
    const out: PartialField[] = [];

    while (this.i < this.s.length) {
      this.skipWs();
      if (this.peek() === "}") return out;
      if (this.peek() !== '"') return out; // malformed or partial

      const keyRes = this.parseString();
      if (!keyRes || keyRes.partial) return out;
      const key = keyRes.value;

      this.skipWs();
      if (this.peek() !== ":") return out;
      this.i++;
      this.skipWs();

      const val = this.parseValue();
      if (!val) return out;
      out.push({ key, value: val.value, partial: val.partial });
      if (val.partial) return out;

      this.skipWs();
      if (this.peek() === ",") {
        this.i++;
        continue;
      }
      if (this.peek() === "}") return out;
      return out; // trailing garbage / partial
    }
    return out;
  }

  private parseValue(): { value: unknown; partial: boolean } | null {
    const c = this.peek();
    if (c === undefined) return null;
    if (c === '"') {
      const r = this.parseString();
      if (!r) return null;
      return { value: r.value, partial: r.partial };
    }
    if (c === "{" || c === "[") return this.parseContainer();
    if (c === "t" || c === "f") return this.parseLiteral();
    if (c === "n") return this.parseLiteral();
    return this.parseNumber();
  }

  // For nested objects/arrays we don't decode contents; we wait for the
  // brace/bracket to close, then JSON.parse the whole substring.
  private parseContainer(): { value: unknown; partial: boolean } | null {
    const open = this.peek();
    const close = open === "{" ? "}" : "]";
    const start = this.i;
    let depth = 0;
    let inString = false;
    let esc = false;
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (inString) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inString = false;
      } else {
        if (c === '"') inString = true;
        else if (c === open) depth++;
        else if (c === close) {
          depth--;
          if (depth === 0) {
            this.i++;
            try {
              return { value: JSON.parse(this.s.slice(start, this.i)), partial: false };
            } catch {
              return null;
            }
          }
        }
      }
      this.i++;
    }
    // Ran out of input — nested container is partial. Surface the raw
    // substring so the UI has something to show.
    return { value: this.s.slice(start), partial: true };
  }

  private parseLiteral(): { value: unknown; partial: boolean } | null {
    if (this.s.startsWith("true", this.i)) {
      this.i += 4;
      return { value: true, partial: false };
    }
    if (this.s.startsWith("false", this.i)) {
      this.i += 5;
      return { value: false, partial: false };
    }
    if (this.s.startsWith("null", this.i)) {
      this.i += 4;
      return { value: null, partial: false };
    }
    // Could be a prefix of one of the above — treat as partial.
    return { value: this.s.slice(this.i), partial: true };
  }

  private parseNumber(): { value: unknown; partial: boolean } | null {
    const start = this.i;
    const re = /-?\d+(\.\d+)?([eE][+-]?\d+)?/y;
    re.lastIndex = start;
    const m = re.exec(this.s);
    if (!m) return null;
    this.i = start + m[0].length;
    // If we hit end-of-input and the next char would be a digit, the number
    // might be partial — but it's still a valid number so far, so we accept
    // it. Callers can re-render when more bytes arrive.
    return { value: Number(m[0]), partial: false };
  }

  /**
   * Parse a JSON string starting at the current `"`. Returns `partial: true`
   * if the closing quote hasn't arrived yet, with `value` set to the prefix
   * decoded so far. An incomplete escape (`"\\`) or unicode (`\uABC`) at
   * the very end of input also yields `partial: true`.
   */
  private parseString(): { value: string; partial: boolean } | null {
    if (this.peek() !== '"') return null;
    this.i++;
    let out = "";
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (c === '"') {
        this.i++;
        return { value: out, partial: false };
      }
      if (c === "\\") {
        const next = this.s[this.i + 1];
        if (next === undefined) {
          return { value: out, partial: true };
        }
        switch (next) {
          case '"':
            out += '"';
            this.i += 2;
            break;
          case "\\":
            out += "\\";
            this.i += 2;
            break;
          case "/":
            out += "/";
            this.i += 2;
            break;
          case "n":
            out += "\n";
            this.i += 2;
            break;
          case "r":
            out += "\r";
            this.i += 2;
            break;
          case "t":
            out += "\t";
            this.i += 2;
            break;
          case "b":
            out += "\b";
            this.i += 2;
            break;
          case "f":
            out += "\f";
            this.i += 2;
            break;
          case "u": {
            if (this.i + 6 > this.s.length) {
              return { value: out, partial: true };
            }
            const hex = this.s.slice(this.i + 2, this.i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              // Malformed but recoverable: stop here.
              return { value: out, partial: true };
            }
            out += String.fromCharCode(parseInt(hex, 16));
            this.i += 6;
            break;
          }
          default:
            // Unknown escape — emit the next char literally and move on.
            out += next;
            this.i += 2;
        }
      } else {
        out += c;
        this.i++;
      }
    }
    return { value: out, partial: true };
  }

  private peek(): string | undefined {
    return this.s[this.i];
  }

  private skipWs(): void {
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (c === " " || c === "\n" || c === "\r" || c === "\t") this.i++;
      else return;
    }
  }
}

/** Convenience: get one named string field, or null if not present yet.
 *  Returns the partially-decoded prefix while streaming. */
export function getPartialString(input: string, key: string): string | null {
  for (const f of parsePartialObject(input)) {
    if (f.key === key && typeof f.value === "string") return f.value;
  }
  return null;
}
