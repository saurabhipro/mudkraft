/** Reads the token of a cart reminder link (see src/lib/cart-back.ts). */
export interface CartBack {
  items: Array<{ slug: string; qty: number }>;
  code: string;
}

export function readBackToken(token: string): CartBack | null {
  if (!/^[A-Za-z0-9_-]{4,1800}$/.test(token)) return null;
  try {
    const raw = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as {
      i?: unknown;
      c?: unknown;
    };
    const items = (Array.isArray(raw.i) ? raw.i : [])
      .map((pair) =>
        Array.isArray(pair) ? { slug: String(pair[0] ?? ""), qty: Number(pair[1]) } : null,
      )
      .filter(
        (x): x is { slug: string; qty: number } =>
          !!x && /^[a-z0-9-]{1,120}$/.test(x.slug) && Number.isInteger(x.qty) && x.qty > 0,
      )
      .slice(0, 20)
      .map((x) => ({ ...x, qty: Math.min(x.qty, 50) }));
    const code =
      typeof raw.c === "string" && /^[A-Za-z0-9_-]{2,40}$/.test(raw.c) ? raw.c.toUpperCase() : "";
    return items.length ? { items, code } : null;
  } catch {
    return null;
  }
}
