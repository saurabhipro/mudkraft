"use client";

import Script from "next/script";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

import { GOOGLE_CLIENT_ID, useSession } from "@/lib/auth-client";
import { GSI_SRC, initGoogleIdentity, onGoogleSignIn } from "@/lib/google-identity";

/**
 * Google One Tap — the "Continue as <name>" prompt shown to visitors who are
 * already signed in to Google in this browser.
 *
 * Google's script and the sign-in itself are shared with the visible "Continue
 * with Google" button — see src/lib/google-identity.ts. We drive Google's script
 * ourselves rather than using better-auth's `oneTapClient`, whose types break
 * inference on the shared auth client — see src/lib/auth-client.ts.
 *
 * Deliberately silent whenever it can't or shouldn't run. One Tap is a
 * convenience, never a gate: browsing and guest checkout must work identically
 * whether the prompt appears, is dismissed, or is blocked outright.
 */

/** Pages where a sign-in prompt would be redundant or intrusive. */
const SUPPRESSED_PREFIXES = ["/sign-in", "/admin", "/checkout"];

const SIGNED_OUT_KEY = "mk:signed-out";

/**
 * Call before an explicit sign-out. Without it, the moment the session clears
 * this component sees a signed-out visitor and starts a fresh prompt, which the
 * post-sign-out refresh then aborts (Google logs that as a console error) — and
 * re-offering sign-in to someone who just chose to leave is unwelcome anyway.
 * Lasts for this tab's visit only.
 */
export function suppressOneTapAfterSignOut() {
  try {
    sessionStorage.setItem(SIGNED_OUT_KEY, "1");
  } catch {
    // Storage blocked (private mode etc.) — the prompt may reappear; harmless.
  }
  window.google?.accounts.id.disableAutoSelect();
}

function signedOutThisVisit() {
  try {
    return sessionStorage.getItem(SIGNED_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

let gsiAbortLogDowngraded = false;

/**
 * FedCM outcomes that only mean "no prompt this time":
 * - AbortError: the visitor closed it, tapped outside it, or navigated away.
 * - NetworkError: no Google account in this browser, Chrome's cool-down after
 *   recent dismissals, or (in development) an origin not listed in the Google
 *   client's authorised JavaScript origins.
 * - NotAllowedError: the visitor turned off third-party sign-in in Chrome.
 */
const EXPECTED_FEDCM_ERRORS = ["AbortError", "NetworkError", "NotAllowedError"];

/**
 * Google's script reports each of those through console.error as
 * "[GSI_LOGGER]: FedCM get() rejects with <Error>". They are ordinary outcomes,
 * not faults, but Next's dev overlay presents any console.error as a crash.
 * Re-route just those messages to console.warn; every other error, Google's
 * included, passes through untouched.
 */
function downgradeGsiAbortLog() {
  if (gsiAbortLogDowngraded) return;
  gsiAbortLogDowngraded = true;

  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    const text = args.filter((arg) => typeof arg === "string").join(" ");
    if (
      text.includes("[GSI_LOGGER]") &&
      EXPECTED_FEDCM_ERRORS.some((name) => text.includes(name))
    ) {
      console.warn(...args);
      return;
    }
    originalError.apply(console, args);
  };
}

export function GoogleOneTap() {
  const { data: session, isPending } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const prompted = useRef(false);

  const eligible =
    Boolean(GOOGLE_CLIENT_ID) &&
    !isPending &&
    !session &&
    !SUPPRESSED_PREFIXES.some((prefix) => pathname.startsWith(prefix)) &&
    !signedOutThisVisit();

  // Refresh server-rendered parts of the page once the prompt signs someone in.
  useEffect(() => onGoogleSignIn((ok) => ok && router.refresh()), [router]);

  const handleScriptReady = useCallback(() => {
    // Google throttles repeat prompts; prompt once per page load.
    if (prompted.current || !initGoogleIdentity()) return;
    prompted.current = true;
    downgradeGsiAbortLog();
    window.google?.accounts.id.prompt();
  }, []);

  if (!eligible) return null;

  return <Script src={GSI_SRC} strategy="afterInteractive" onReady={handleScriptReady} />;
}
