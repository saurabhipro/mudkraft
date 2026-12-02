import type { Metadata } from "next";

import { toProductView } from "@/lib/product-view";
import { readBackToken } from "@/server/cart-back";
import { getProductBySlug } from "@/server/store/products";

import { CartBackClient } from "./cart-back-client";

export const metadata: Metadata = {
  title: "Your cart — Mudkraft",
  robots: { index: false, follow: false },
};

/** The "Finish my order" link from a cart reminder: the pieces go back in the cart, then checkout. */
export default async function CartBackPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const back = readBackToken(token);
  const found = back
    ? await Promise.all(
        back.items.map(async (it) => {
          const product = await getProductBySlug(it.slug).catch(() => null);
          return product ? { view: toProductView(product), qty: it.qty } : null;
        }),
      )
    : [];
  const lines = found.filter((x): x is NonNullable<typeof x> => !!x);
  return <CartBackClient lines={lines} code={back?.code ?? ""} />;
}
