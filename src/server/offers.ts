import { unstable_cache } from "next/cache";

import { bikriup } from "./bikriup";
import { CACHE_TAGS } from "./store/tags";

/**
 * The website's two offers, picked in Bikriup › Grow › Coupons › Website offers:
 * - welcome: the signup popup's code, handed out with a name and number (actions/welcome.ts);
 * - member: the sign-in offer, applied at checkout for signed-in shoppers only.
 * A buyer can use one code per order, so they are always two different codes. The codes are
 * in here (the secret key sees them), so never send this to a browser as it is. Bikriup's
 * welcome.changed webhook drops the cache when either changes.
 */
export type ShopOffer = { percent: number; once: boolean; code?: string };

export const readShopOffers = unstable_cache(
  async () => {
    const shop = await bikriup<{ welcome?: ShopOffer | null; member?: ShopOffer | null }>("/shop");
    return { welcome: shop.welcome ?? null, member: shop.member ?? null };
  },
  ["bikriup-shop-offers"],
  { revalidate: 600, tags: [CACHE_TAGS.welcomeOffer] },
);

/** The sign-in offer's code, upper case ("" when none is live or Bikriup can't be reached). */
export async function memberCode(): Promise<string> {
  try {
    return ((await readShopOffers()).member?.code ?? "").toUpperCase();
  } catch {
    return "";
  }
}

export const SIGN_IN_FOR_CODE =
  "This code is the offer for signed-in customers. Sign in to use it.";
