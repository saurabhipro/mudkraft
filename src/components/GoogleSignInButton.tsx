"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

import { authClient, GOOGLE_CLIENT_ID } from "@/lib/auth-client";
import { GSI_SRC, initGoogleIdentity, onGoogleSignIn } from "@/lib/google-identity";

/**
 * "Continue with Google", drawn by Google itself. When the shopper is already signed in
 * to Google in this browser it reads "Continue as <name>" with their photo, and one tap
 * signs them in right here — no redirect, so the basket and anything typed into the
 * page stay put (see src/lib/google-identity.ts).
 *
 * If Google's script can't load (blocked, offline, no client ID) it falls back to our
 * own button, which signs in through the usual redirect to Google and back to `next`.
 */

/** How long to wait for Google's button before showing our own. */
const FALLBACK_AFTER_MS = 4000;

export function GoogleSignInButton({
  next,
  onSignedIn,
  className = "",
}: {
  /** Where the redirect fallback returns to. */
  next: string;
  /** Called once a tap on Google's button has signed the shopper in. */
  onSignedIn: () => void;
  className?: string;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "google" | "fallback">(
    GOOGLE_CLIENT_ID ? "loading" : "fallback",
  );
  const [error, setError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);

  const onSignedInRef = useRef(onSignedIn);
  useEffect(() => {
    onSignedInRef.current = onSignedIn;
  }, [onSignedIn]);

  useEffect(
    () =>
      onGoogleSignIn((ok) => {
        if (ok) onSignedInRef.current();
        else setError("Google sign-in didn't go through. Please try again.");
      }),
    [],
  );

  // Our own button if Google's never shows up.
  useEffect(() => {
    if (state !== "loading") return;
    const timer = setTimeout(() => setState("fallback"), FALLBACK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const render = useCallback(() => {
    const holder = holderRef.current;
    if (!holder || !initGoogleIdentity() || !window.google) {
      setState("fallback");
      return;
    }
    holder.innerHTML = "";
    window.google.accounts.id.renderButton(holder, {
      type: "standard",
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "continue_with",
      logo_alignment: "center",
      // Google caps the width at 400px and needs a number.
      width: Math.min(400, Math.max(200, Math.round(holder.offsetWidth || 320))),
    });
    setState("google");
  }, []);

  const redirect = async () => {
    setError(null);
    setRedirecting(true);
    const { error: authError } = await authClient.signIn.social({
      provider: "google",
      callbackURL: next,
    });
    // On success the browser navigates to Google, so reaching here means it failed.
    if (authError) {
      setError(authError.message ?? "Could not reach Google. Please try again.");
      setRedirecting(false);
    }
  };

  return (
    <div className={className}>
      {GOOGLE_CLIENT_ID && (
        <Script
          src={GSI_SRC}
          strategy="afterInteractive"
          onReady={render}
          onError={() => setState("fallback")}
        />
      )}

      {/* Google's iframe goes here; the fixed height stops the page jumping while it loads. */}
      <div
        ref={holderRef}
        className={`flex justify-center ${state === "fallback" ? "hidden" : "min-h-[44px]"}`}
      />

      {state === "fallback" && (
        <button
          type="button"
          onClick={redirect}
          disabled={redirecting}
          className="w-full inline-flex items-center justify-center gap-3 border border-earth/20 bg-background text-earth px-6 py-3 rounded-full text-sm hover:border-earth/50 hover:bg-sand/60 transition-colors disabled:opacity-60"
        >
          <GoogleMark />
          {redirecting ? "Redirecting…" : "Continue with Google"}
        </button>
      )}

      {error && (
        <p role="alert" className="mt-2 text-center text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

export function GoogleMark() {
  return (
    <svg className="h-[18px] w-[18px]" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}
