"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { BACK_CODE_KEY } from "@/lib/cart-back";
import { addToCart } from "@/lib/cart";
import type { ProductView } from "@/lib/product-view";

/**
 * Puts the reminder's pieces in this browser's cart (topping up a line that is already there, never
 * past what is in stock), keeps the code for checkout, and goes on to checkout.
 */
export function CartBackClient({
  lines,
  code,
}: {
  lines: Array<{ view: ProductView; qty: number }>;
  code: string;
}) {
  const router = useRouter();
  const done = useRef(false);
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    let added = 0;
    for (const { view, qty } of lines) {
      let have = 0;
      try {
        const raw = window.localStorage.getItem("mudkraft.cart.v2");
        const list = raw ? (JSON.parse(raw) as Array<{ slug?: string; qty?: number }>) : [];
        have = Number(list.find((x) => x.slug === view.slug)?.qty) || 0;
      } catch {
        have = 0;
      }
      if (qty > have) added += addToCart(view, qty - have);
      else added += 1;
    }
    if (code) {
      try {
        window.sessionStorage.setItem(BACK_CODE_KEY, code);
      } catch {
        // private mode: they can still type the code
      }
    }
    if (added > 0) router.replace("/checkout");
    else {
      const t = window.setTimeout(() => setEmpty(true), 0);
      return () => window.clearTimeout(t);
    }
  }, [lines, code, router]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      {empty ? (
        <>
          <h1 className="font-serif text-2xl">These pieces have sold out</h1>
          <p className="text-sm opacity-80">
            We couldn&apos;t put them back in your cart.
            {code ? ` Your code ${code} still works on anything else.` : ""}
          </p>
          <Link href="/shop" className="underline">
            See what&apos;s in the studio
          </Link>
        </>
      ) : (
        <p className="text-sm opacity-80">Putting your pieces back in the cart…</p>
      )}
    </main>
  );
}
