"use server";

import { z } from "zod";

import { getSession } from "../auth-guard";
import { bikriup, bikriupEnabled } from "../bikriup";
import { clientIp, createLimiter } from "../rate-limit";

/**
 * Checkout's Contact box. The email or mobile goes to Bikriup against this browser's visitor id, so
 * Analytics › Carts shows who left a basket; with "email me with news and offers" ticked, the person
 * also goes on People › Subscribers (source "checkout"). Their 5% code comes with the order
 * confirmation, for the next order (checkout.ts), never on this page.
 *
 * Best effort: whatever happens here, checkout carries on, so this always answers quietly.
 */

const schema = z.object({
  visitor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{6,64}$/)
    .or(z.literal(""))
    .default(""),
  email: z.string().trim().toLowerCase().max(120).default(""),
  phone: z.string().trim().max(20).default(""),
  name: z.string().trim().max(80).default(""),
  optIn: z.boolean().default(false),
  /** Unticked after we put them on the list from this checkout: take them off again. */
  undo: z.boolean().default(false),
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tenDigits = (v: string) => {
  const d = v.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? d : "";
};

const tooMany = createLimiter({ windowMs: 60 * 60 * 1000, max: 40 });

export async function saveCheckoutContact(input: unknown): Promise<{ ok: boolean }> {
  if (!bikriupEnabled()) return { ok: false };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const d = parsed.data;
  // Signed in: the account email, whatever the page sent.
  const session = await getSession();
  const email = (session?.user.email ?? (EMAIL.test(d.email) ? d.email : "")).toLowerCase();
  const phone = tenDigits(d.phone);
  if (!email && !phone) return { ok: false };
  if (tooMany(`contact:${await clientIp()}`)) return { ok: false };

  const jobs: Promise<unknown>[] = [];
  if (d.visitor)
    jobs.push(
      bikriup("/analytics/contact", {
        method: "POST",
        body: { visitor: d.visitor, email, phone, name: d.name, opt_in: d.optIn },
      }),
    );
  if (d.optIn || d.undo)
    jobs.push(
      bikriup("/subscribers", {
        method: "POST",
        body: {
          email,
          phone,
          name: d.name,
          source: "checkout",
          status: d.optIn ? "subscribed" : "unsubscribed",
          at: new Date().toISOString(),
        },
      }),
    );
  const results = await Promise.allSettled(jobs);
  for (const r of results)
    if (r.status === "rejected") console.error("[checkout-contact] Bikriup copy failed:", r.reason);
  return { ok: results.every((r) => r.status === "fulfilled") };
}
