import { NextResponse } from "next/server";
import { z } from "zod";

import { bikriup, bikriupEnabled } from "@/server/bikriup";
import { createLimiter } from "@/server/rate-limit";
import { isBot } from "@/server/site-hits";

/**
 * How far a shopper got through the checkout form, for Bikriup › Analytics › Carts: which fields
 * they filled, the one they were on last, and the step they reached. Only field names come here,
 * plus PIN, city and state; what they typed in the address or note stays in their browser.
 *
 * Sent with navigator.sendBeacon (src/app/checkout/checkout-form.tsx), so it also arrives when
 * the tab is closed. Always answers 204: tracking must never get in the way of checkout.
 */
const tooMany = createLimiter({ windowMs: 60 * 60 * 1000, max: 300 });

const FIELDS = [
  "contact",
  "name",
  "phone",
  "email",
  "line1",
  "line2",
  "postalCode",
  "city",
  "state",
  "note",
] as const;
const key = z.enum(FIELDS);
const schema = z.object({
  visitor: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
  fields: z.array(key).max(12).default([]),
  filled: z.array(key).max(12).default([]),
  errors: z.array(key).max(12).default([]),
  last: key.or(z.literal("")).default(""),
  stage: z.enum(["form", "review", "paying"]).default("form"),
  pin: z
    .string()
    .regex(/^\d{0,6}$/)
    .default(""),
  city: z.string().trim().max(60).default(""),
  state: z.string().trim().max(60).default(""),
});

export async function POST(request: Request) {
  const done = new NextResponse(null, { status: 204 });
  if (!bikriupEnabled() || isBot(request.headers.get("user-agent") ?? "")) return done;
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (tooMany(`form:${ip}`)) return done;
  const text = await request.text().catch(() => "");
  if (!text || text.length > 4000) return done;
  let parsed;
  try {
    parsed = schema.safeParse(JSON.parse(text));
  } catch {
    return done;
  }
  if (!parsed.success) return done;
  await bikriup("/analytics/checkout-form", { method: "POST", body: parsed.data }).catch((err) =>
    console.error("[checkout-form] Bikriup copy failed:", err),
  );
  return done;
}
