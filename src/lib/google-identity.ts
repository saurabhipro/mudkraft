"use client";

import { authClient, GOOGLE_CLIENT_ID } from "@/lib/auth-client";

/**
 * Google Identity Services (accounts.google.com/gsi/client), shared by the One Tap
 * prompt (components/GoogleOneTap.tsx) and the "Continue with Google" button
 * (components/GoogleSignInButton.tsx).
 *
 * Google keeps a single configuration per page — a second `initialize()` replaces the
 * first — so both go through `initGoogleIdentity()`, which initialises once, and
 * learn about a finished sign-in through `onGoogleSignIn()`.
 *
 * Either way Google hands us an ID token, which goes to Better Auth's `oneTap()`
 * server plugin (POST /api/auth/one-tap/callback). The server verifies it against
 * Google before creating a session, so the shopper is signed in without leaving the
 * page: no redirect, and the basket and anything typed into checkout stay put.
 */

export const GSI_SRC = "https://accounts.google.com/gsi/client";

interface GoogleCredentialResponse {
  credential?: string;
}

export interface GoogleButtonOptions {
  type?: "standard" | "icon";
  theme?: "outline" | "filled_blue" | "filled_black";
  size?: "large" | "medium" | "small";
  text?: "signin_with" | "signup_with" | "continue_with" | "signin";
  shape?: "rectangular" | "pill" | "circle" | "square";
  logo_alignment?: "left" | "center";
  width?: number;
}

interface GoogleIdentityApi {
  accounts: {
    id: {
      initialize(config: {
        client_id: string;
        callback: (response: GoogleCredentialResponse) => void;
        auto_select?: boolean;
        cancel_on_tap_outside?: boolean;
        use_fedcm_for_prompt?: boolean;
        context?: "signin" | "signup" | "use";
      }): void;
      prompt(): void;
      renderButton(parent: HTMLElement, options: GoogleButtonOptions): void;
      disableAutoSelect(): void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentityApi;
  }
}

/** `ok` is false when Google gave a token but our server refused it or was unreachable. */
type Listener = (ok: boolean) => void;

const listeners = new Set<Listener>();
let initialised = false;

/** Subscribe to finished Google sign-ins. Returns the unsubscribe function. */
export function onGoogleSignIn(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function handleCredential(response: GoogleCredentialResponse) {
  if (!response.credential) return;

  void fetch("/api/auth/one-tap/callback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // No callbackURL on purpose: the server would then redirect. Staying put and
    // refreshing avoids that round trip and the open-redirect surface it brings.
    body: JSON.stringify({ idToken: response.credential }),
    credentials: "include",
  })
    .then((res) => {
      if (res.ok) {
        // This request bypasses authClient, so Better Auth never learns a session now
        // exists and every useSession() would keep showing "Sign in". Signal it.
        authClient.$store.notify("$sessionSignal");
      }
      listeners.forEach((listener) => listener(res.ok));
    })
    .catch(() => listeners.forEach((listener) => listener(false)));
}

/**
 * Initialise Google Identity once per page load. False when it can't run: no client
 * ID configured, or Google's script has not loaded (blocked, offline).
 */
export function initGoogleIdentity(): boolean {
  if (!GOOGLE_CLIENT_ID || typeof window === "undefined" || !window.google) return false;
  if (initialised) return true;
  initialised = true;

  window.google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    context: "signin",
    // Never sign someone in without an explicit tap.
    auto_select: false,
    cancel_on_tap_outside: true,
    // Required by Chrome for One Tap.
    use_fedcm_for_prompt: true,
    callback: handleCredential,
  });
  return true;
}
