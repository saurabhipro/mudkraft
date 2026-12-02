/**
 * Bikriup › Sales › Carts › Contact sends a link /checkout/back/<token> (WhatsApp or email). The
 * token is base64url JSON from Bikriup: { i: [[slug, qty], …], c?: "CODE" }. The page puts the
 * pieces back in this browser's cart and leaves the code here for checkout to apply.
 */
export const BACK_CODE_KEY = "mudkraft.back-code";
