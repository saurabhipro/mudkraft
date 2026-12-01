"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";

import { signOut } from "@/lib/auth-client";
import { clearCart, removeItem, syncPrices, syncStock, updateQty, useCart } from "@/lib/cart";
import { toItem, track } from "@/lib/analytics";
import { formatPaise } from "@/lib/money";
import { COD_EVERYWHERE, isCodEligible } from "@/lib/serviceability";
import { cartPrices, cartStock } from "@/server/actions/cart";
import { placeOrder, type CheckoutMethod } from "@/server/actions/checkout";
import { deliveryQuote, type DeliveryQuote } from "@/server/actions/delivery";
import { saveCheckoutContact } from "@/server/actions/checkout-contact";
import { checkCoupon } from "@/server/actions/welcome";
import { visitorId } from "@/lib/site-hits";
import { readWelcome } from "@/lib/welcome";

const inputCls =
  "mt-2 w-full rounded-2xl border border-earth/40 bg-background px-4 py-3 text-earth " +
  "placeholder:text-earth/40 focus:outline-none focus:ring-2 focus:ring-earth/40";

const labelCls = "block text-xs tracking-widest uppercase text-earth/70";

/** States and union territories, so the shipping address stays consistent. */
const INDIAN_STATES = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
];

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className={labelCls} htmlFor={id}>
        {label}
      </label>
      {children}
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

/** "Nov 12, 2026" → "Thu, 12 Nov"; anything unreadable stays as it came. */
function niceDate(raw: string): string {
  const d = new Date(raw);
  if (!raw || Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}

/** Parcels leave the studio the next working day (Sundays off). */
function nextWorkingDay(): string {
  const d = new Date(Date.now() + 864e5);
  if (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}

/** "Delhivery Surface 5kg" → "Delhivery Surface": the weight slab means nothing to a buyer. */
function courierName(raw: string): string {
  return raw.replace(/\s*\d+(\.\d+)?\s*kgs?$/i, "").trim();
}

const SIGN_IN_HREF = "/sign-in?next=/checkout";
/** Asked once per visit: "Continue as guest" is an answer, not something to nag about. */
const ASKED = "mk-checkout-signin-asked";

// The fields whose progress Analytics › Carts shows (by name only; see sendProgress).
const PROGRESS_FIELDS = new Set([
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
]);

/**
 * Signed-out shoppers are asked, once, whether they'd like to sign in first. They can say no:
 * guest checkout works. Signing in keeps their orders together and earns the first-order offer.
 */
function SignInPrompt({ percent, onGuest }: { percent: number; onGuest: () => void }) {
  const guestRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    guestRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onGuest();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onGuest]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-earth/50 p-4 backdrop-blur-[2px]"
      onClick={(e) => e.target === e.currentTarget && onGuest()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="signin-prompt-title"
        className="relative w-full max-w-md overflow-hidden rounded-3xl bg-earth p-7 text-cream shadow-2xl md:p-8"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-clay/40 blur-3xl"
        />
        {percent > 0 && (
          <div className="relative inline-flex rounded-full bg-gold px-3 py-1 text-[11px] font-semibold tracking-widest uppercase text-earth">
            {percent}% off your first order
          </div>
        )}
        <h2 id="signin-prompt-title" className="relative mt-4 font-display text-3xl leading-tight">
          Sign in before you check out?
        </h2>
        <p className="relative mt-3 text-sm leading-relaxed text-cream/80">
          It keeps every order in one place, so you can track them, and fills in your address next
          time.
          {percent > 0 && (
            <>
              {" "}
              You also get <b className="text-cream">{percent}% off your first order</b>. We add the
              code at checkout, and it works once per mobile number and email.
            </>
          )}
        </p>
        <div className="relative mt-6 flex flex-col gap-3">
          <Link
            href={SIGN_IN_HREF}
            className="inline-flex items-center justify-center rounded-full bg-cream px-7 py-3.5 text-xs tracking-widest uppercase text-earth transition-colors hover:bg-gold"
          >
            {percent > 0 ? `Sign in · get ${percent}% off` : "Sign in"}
          </Link>
          <Link
            href={`${SIGN_IN_HREF}&mode=signup`}
            className="inline-flex items-center justify-center rounded-full border border-cream/40 px-7 py-3.5 text-xs tracking-widest uppercase text-cream transition-colors hover:bg-cream/10"
          >
            Create account
          </Link>
          <button
            ref={guestRef}
            type="button"
            onClick={onGuest}
            className="mt-1 text-xs tracking-widest uppercase text-cream/70 underline underline-offset-4 hover:text-cream"
          >
            Continue as guest
          </button>
        </div>
      </div>
    </div>
  );
}

export interface CheckoutDefaults {
  name: string;
  email: string;
  phone: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
}

export function CheckoutForm({
  defaults,
  fromLastOrder,
  signedIn,
  memberOffer,
  offerPercent,
}: {
  defaults: CheckoutDefaults;
  /** Signed-out shoppers check out as guests, after a popup offers them sign-in. */
  signedIn: boolean;
  /** Signed in: the first-order code, applied by itself. */
  memberOffer: { code: string; percent: number } | null;
  /** The first-order percent, for the sign-in popup (0: no offer running). */
  offerPercent: number;
  /** True when the address below came from this customer's saved address. */
  fromLastOrder: boolean;
}) {
  const router = useRouter();
  const cart = useCart();

  /**
   * The cart lives in localStorage, so the server render and the first client
   * render both see it as empty. Without this guard the page would flash "your
   * basket is empty" at everyone before settling.
   */
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  // Stock may have run out since a piece went into the basket: check once on arrival.
  const slugs = cart.map((item) => item.slug).join(",");
  useEffect(() => {
    if (!hydrated || !slugs) return;
    cartStock(slugs.split(","))
      .then(syncStock)
      .catch(() => {});
    // ...and its price: a piece added before a price change shows today's price.
    cartPrices(slugs.split(","))
      .then(syncPrices)
      .catch(() => {});
  }, [hydrated, slugs]);
  const soldOut = cart.filter((item) => item.max === 0);

  // One begin_checkout per visit to this page, once the basket has loaded.
  const [began, setBegan] = useState(false);
  useEffect(() => {
    if (!hydrated || began || cart.length === 0) return;
    setBegan(true);
    track("begin_checkout", {
      currency: "INR",
      value: cart.reduce((sum, i) => sum + i.pricePaise * i.qty, 0) / 100,
      items: cart.map((i) => toItem(i, i.qty)),
    });
  }, [hydrated, began, cart]);

  // A note is specific to the order being placed, so it never carries over.
  const [form, setForm] = useState({ ...defaults, note: "" });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<CheckoutMethod | null>(null);

  // Signed out: offer sign-in once per visit, as soon as there is a basket to check out.
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (signedIn || !hydrated || cart.length === 0) return;
    try {
      if (sessionStorage.getItem(ASKED)) return;
    } catch {
      /* storage blocked: ask anyway */
    }
    const t = window.setTimeout(() => setAsking(true), 400);
    return () => window.clearTimeout(t);
  }, [signedIn, hydrated, cart.length]);
  const continueAsGuest = useCallback(() => {
    setAsking(false);
    try {
      sessionStorage.setItem(ASKED, "1");
    } catch {
      /* ignore */
    }
  }, []);

  // Contact, first on the page: a guest types an email or a mobile number here, and the details
  // below ask only for the other one. Signed in, it is the account email.
  const [contact, setContact] = useState(signedIn ? "" : defaults.email);
  const contactIsPhone = !signedIn && contact.trim() !== "" && /^[+\d\s()-]+$/.test(contact.trim());
  const email = signedIn ? defaults.email : contactIsPhone ? form.email : contact.trim();
  const phone = contactIsPhone ? contact : form.phone;
  const [optIn, setOptIn] = useState(false);

  // The contact goes to Bikriup as soon as it is complete (Analytics › Carts shows who left a
  // basket), and onto the subscriber list when the box is ticked. Sent again only when it changes.
  const sentContact = useRef("");
  const listedHere = useRef(false);
  const shareContact = useCallback(
    (tick = optIn) => {
      const okEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
      const digits = phone.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
      const okPhone = /^[6-9]\d{9}$/.test(digits);
      if (!okEmail && !okPhone) return;
      const body = {
        visitor: visitorId(),
        email: okEmail ? email.trim() : "",
        phone: okPhone ? digits : "",
        name: form.name.trim(),
        optIn: tick,
        undo: !tick && listedHere.current,
      };
      const key = JSON.stringify(body);
      if (key === sentContact.current) return;
      sentContact.current = key;
      if (tick) listedHere.current = true;
      else if (body.undo) listedHere.current = false;
      void saveCheckoutContact(body).catch(() => {});
    },
    [email, phone, form.name, optIn],
  );
  // Signed in, the contact is already known: share it once the basket is there.
  useEffect(() => {
    if (signedIn && hydrated && cart.length > 0) shareContact();
    // once per arrival; later changes go on blur
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, hydrated, cart.length > 0]);

  // Signed up in the welcome popup: fill what is still empty, and bring the code along.
  // Signed in: the sign-in offer goes in by itself (Bikriup refuses it once used). One code per
  // order, so a popup code only goes in when there is no sign-in offer.
  const [welcomeCode, setWelcomeCode] = useState(memberOffer?.code ?? "");
  useEffect(() => {
    const w = readWelcome();
    if (!w) return;
    const t = window.setTimeout(() => {
      setForm((f) => ({
        ...f,
        name: f.name || w.name,
        phone: f.phone || w.phone,
        email: signedIn ? f.email : f.email || w.email,
      }));
      if (!signedIn) setContact((c) => c || w.email || "");
      if (w.code) setWelcomeCode((c) => c || (w.code ?? ""));
    }, 0);
    return () => window.clearTimeout(t);
  }, [signedIn]);

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  const subtotalPaise = cart.reduce((sum, item) => sum + item.pricePaise * item.qty, 0);

  // A code is priced by Bikriup for this exact basket; a changed basket drops the figure.
  const basketKey = cart.map((item) => `${item.slug}:${item.qty}`).join(",");
  const [codeInput, setCodeInput] = useState("");
  const [coupon, setCoupon] = useState<{
    code: string;
    discountPaise: number;
    totalPaise: number;
    basket: string;
  } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const applied = coupon && coupon.basket === basketKey ? coupon : null;
  const totalPaise = applied ? applied.totalPaise : subtotalPaise;

  // `auto`: a code we put in by ourselves (the sign-in offer, the popup's code). If this number or
  // email has used it, it goes away quietly; only a code the shopper typed shows the message.
  const applyCode = async (code: string, auto = false) => {
    if (!code.trim() || cart.length === 0) return;
    setChecking(true);
    setCouponError(null);
    const basket = basketKey;
    const result = await checkCoupon({
      code,
      phone,
      email,
      items: cart.map((item) => ({ slug: item.slug, qty: item.qty })),
    }).catch(() => ({ ok: false as const, error: "We couldn't check that code just now." }));
    setChecking(false);
    if (!result.ok) {
      setCoupon(null);
      if (auto) {
        setWelcomeCode("");
        setCodeInput((v) => (v.trim().toUpperCase() === code.toUpperCase() ? "" : v));
        return;
      }
      setCouponError(result.error);
      return;
    }
    setCodeInput(result.code);
    setCoupon({
      code: result.code,
      discountPaise: result.discountPaise,
      totalPaise: result.totalPaise,
      basket,
    });
  };

  // The popup's code goes in by itself once the basket is known (and again if it changes).
  useEffect(() => {
    if (!hydrated || !welcomeCode || !basketKey || applied || couponError) return;
    if (coupon && coupon.code !== welcomeCode) return;
    const code = coupon?.code ?? welcomeCode;
    const t = window.setTimeout(() => void applyCode(code, true), 0);
    return () => window.clearTimeout(t);
    // applyCode reads the latest basket and phone itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, welcomeCode, basketKey, applied, couponError]);

  // Step 1 asks for the PIN code first. Shops on live courier rates price delivery for it; while a
  // shop is still on flat delivery (or testing), checkout keeps saying shipping is included.
  const [delivery, setDelivery] = useState<DeliveryQuote>({ mode: "flat" });
  const [priced, setPriced] = useState(false);
  const autoFilled = useRef({ city: "", state: "" });
  const [moved, setMoved] = useState("");
  const pin = form.postalCode.trim();
  const pinReady = /^[1-9]\d{5}$/.test(pin);
  const pricingKey = `${basketKey}|${pin}|${applied?.code ?? ""}`;
  useEffect(() => {
    if (!hydrated || !basketKey) return;
    let stale = false;
    const t = window.setTimeout(async () => {
      const next = await deliveryQuote({
        items: cart.map((item) => ({ slug: item.slug, qty: item.qty })),
        pincode: pin,
        coupon: applied?.code ?? "",
        phone,
        email,
      }).catch((): DeliveryQuote => ({ mode: "flat" }));
      if (stale) return;
      setPriced(true);
      // City and state come with the PIN code. Empty fields are filled, and so are fields we filled
      // for an earlier PIN; anything the buyer typed stays.
      const place = next.place;
      if (place) {
        const state =
          INDIAN_STATES.find(
            (s) => s.toLowerCase() === place.state.toLowerCase().replace(/\s*&\s*/g, " and "),
          ) ?? "";
        // Compared with what we filled last time; read now, as the updater runs later.
        const prev = autoFilled.current;
        setForm((f) => ({
          ...f,
          city: !f.city || f.city === prev.city ? place.city : f.city,
          state: !f.state || f.state === prev.state ? state || f.state : f.state,
        }));
        autoFilled.current = { city: place.city, state };
      }
      setDelivery((was) => {
        const before = was.mode === "live" && was.serviceable ? was : null;
        const after = next.mode === "live" && next.serviceable ? next : null;
        // Only a real change is called out; the first price simply appears in the popup.
        setMoved(
          before && after && before.deliveryPaise !== after.deliveryPaise
            ? `Delivery changed: ${formatPaise(before.deliveryPaise)} → ${formatPaise(after.deliveryPaise)}` +
                (before.from !== after.from
                  ? ` — your PIN code ships from ${after.from} instead.`
                  : ".")
            : "",
        );
        return next;
      });
    }, 350);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
    // The key holds everything priced; cart and form are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, pricingKey]);
  const live = delivery.mode === "live" ? delivery : null;
  const ready = live?.serviceable ? live : null;
  // One price: delivery and cash on delivery ride on each piece's price, so neither gets a line.
  const one = live ? live.onePrice : delivery.mode === "flat" && Boolean(delivery.onePrice);
  // Not on live courier prices: the shop's own charge (0 while a Shiprocket shop is testing).
  const flatPaise = delivery.mode === "flat" ? (delivery.deliveryPaise ?? 0) : 0;

  // Purely presentational — `placeOrder` re-checks the PIN before accepting COD.
  const codAvailable = live
    ? live.serviceable === true && live.cod.available
    : COD_EVERYWHERE || isCodEligible(form.postalCode);
  // What each way to pay comes to; the popup shows one button per way.
  const payNowPaise = ready ? ready.totalPaise : totalPaise + flatPaise;
  const codPaise = ready ? ready.cod.totalPaise : totalPaise + flatPaise;
  const arrives = ready ? niceDate(ready.eta) : "";
  const leaves = ready && arrives ? nextWorkingDay() : "";
  const deliveryIncluded =
    (one && live?.serviceable !== false) ||
    (delivery.mode === "flat" && Boolean(delivery.included));

  // "Continue" checks the form here first, so the popup only opens on a complete address.
  const [review, setReview] = useState(false);
  const checkForm = (): boolean => {
    const errs: Record<string, string> = {};
    const digits = phone.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
    // The contact box holds the email or the mobile; its error shows there.
    const phoneKey = contactIsPhone ? "contact" : "phone";
    const emailKey = contactIsPhone ? "email" : "contact";
    if (!signedIn && !contact.trim()) errs.contact = "Enter your email or mobile number";
    if (form.name.trim().length < 2) errs.name = "Please enter your full name";
    if (!errs.contact && !/^[6-9]\d{9}$/.test(digits))
      errs[phoneKey] = "Enter a 10-digit Indian mobile number";
    if (!signedIn && !errs.contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      errs[emailKey] = "Please enter a valid email address";
    if (form.line1.trim().length < 4) errs.line1 = "Please enter the street address";
    if (!pinReady) errs.postalCode = "Enter a 6-digit PIN code";
    else if (live?.serviceable === false)
      errs.postalCode = live.error || "We can't deliver to this PIN code yet";
    if (form.city.trim().length < 2) errs.city = "City is required";
    if (!form.state) errs.state = "State is required";
    setFieldErrors(errs);
    const order = ["contact", "name", "phone", "email", "line1", "postalCode", "city", "state"];
    const first = order.find((k) => errs[k]);
    if (first) {
      document.getElementById(first)?.focus();
      return false;
    }
    return true;
  };
  // Delivery for a new PIN is still being priced: wait for it rather than open on stale figures.
  const pricing = pinReady && (!priced || (live !== null && !ready && live.serviceable !== false));

  const submit = async (method: CheckoutMethod) => {
    setError(null);
    setFieldErrors({});
    setPending(method);
    track("add_payment_info", { payment_type: method, currency: "INR" });

    const result = await placeOrder({
      ...form,
      email,
      phone,
      subscribe: optIn,
      coupon: applied?.code ?? "",
      method,
      items: cart.map((item) => ({ slug: item.slug, qty: item.qty })),
    });

    if (!result.ok) {
      setError(result.error);
      // The server names the email or phone field; one of them is the contact box.
      const errs = { ...(result.fieldErrors ?? {}) };
      const inContact = contactIsPhone ? "phone" : signedIn ? "" : "email";
      if (inContact && errs[inContact]) {
        errs.contact = errs[inContact];
        delete errs[inContact];
      }
      setFieldErrors(errs);
      setPending(null);
      // A field to fix is on the form, behind the popup.
      if (result.fieldErrors && Object.keys(result.fieldErrors).length) setReview(false);
      return;
    }

    // The order now lives in the database; the browser copy has done its job.
    clearCart();
    router.push(
      result.method === "gateway"
        ? `/checkout/pay/${result.token}`
        : `/checkout/done/${result.token}`,
    );
  };

  // Analytics › Carts: how far the shopper got through this form. Field names only (which are
  // filled, which one they were on last, which were flagged), plus PIN, city and state; what they
  // typed in the address or note never leaves the page. Sent as a beacon on each field change of
  // focus, at each step and when the tab is hidden, so it arrives even if they just close it.
  const lastField = useRef("");
  const sentForm = useRef("");
  const formProgress = useRef<() => Record<string, unknown> | null>(() => null);
  useEffect(() => {
    formProgress.current = () => {
      if (cart.length === 0) return null;
      const stage = pending ? "paying" : review ? "review" : "form";
      if (!lastField.current && stage === "form") return null; // not touched yet
      const fields = [
        ...(signedIn ? [] : ["contact"]),
        "name",
        contactIsPhone ? "email" : "phone",
        ...["line1", "line2", "postalCode", "city", "state", "note"],
      ];
      const value = (k: string) =>
        k === "contact" ? contact : String((form as Record<string, string>)[k] ?? "");
      return {
        visitor: visitorId(),
        fields,
        filled: fields.filter((k) => value(k).trim() !== ""),
        errors: Object.keys(fieldErrors).filter((k) => fields.includes(k)),
        last: lastField.current,
        stage,
        pin: /^\d{6}$/.test(pin) ? pin : "",
        city: form.city.trim().slice(0, 60),
        state: form.state,
      };
    };
  });
  const sendProgress = useCallback(() => {
    const body = formProgress.current();
    if (!body || !body.visitor) return;
    const text = JSON.stringify(body);
    if (text === sentForm.current) return;
    sentForm.current = text;
    try {
      const blob = new Blob([text], { type: "application/json" });
      if (!navigator.sendBeacon?.("/api/checkout-form", blob))
        void fetch("/api/checkout-form", { method: "POST", body: text, keepalive: true }).catch(
          () => {},
        );
    } catch {
      /* tracking never gets in the way */
    }
  }, []);
  const trackField = (event: FocusEvent<HTMLFormElement>) => {
    const id = (event.target as HTMLElement).id;
    if (PROGRESS_FIELDS.has(id)) lastField.current = id;
    sendProgress();
  };
  useEffect(() => {
    // After the effect above has picked up the new step or errors.
    const t = window.setTimeout(sendProgress, 0);
    return () => window.clearTimeout(t);
  }, [review, pending, fieldErrors, sendProgress]);
  useEffect(() => {
    const away = () => {
      if (document.visibilityState === "hidden") sendProgress();
    };
    document.addEventListener("visibilitychange", away);
    window.addEventListener("pagehide", sendProgress);
    return () => {
      document.removeEventListener("visibilitychange", away);
      window.removeEventListener("pagehide", sendProgress);
    };
  }, [sendProgress]);

  if (!hydrated) {
    return (
      <div className="rounded-3xl border-2 border-earth/30 bg-cream p-8 text-sm text-muted-foreground">
        Loading your basket…
      </div>
    );
  }

  if (cart.length === 0) {
    return (
      <div className="rounded-3xl border-2 border-earth/30 bg-cream p-10 text-center">
        <div className="font-hand text-3xl text-clay">the basket waits, quietly</div>
        <p className="mt-3 text-sm text-muted-foreground">There is nothing to check out yet.</p>
        <Link
          href="/#collection"
          className="mt-6 inline-flex items-center justify-center bg-earth text-cream px-6 py-3.5 rounded-full text-xs tracking-widest uppercase hover:bg-clay transition-colors"
        >
          Browse the collection
        </Link>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-5">
      {/* ---- who and where; delivery and payment follow in a popup ---- */}
      <form
        className="lg:col-span-3 flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (checkForm()) setReview(true);
        }}
        onFocusCapture={trackField}
        onBlurCapture={trackField}
        noValidate
      >
        {asking && <SignInPrompt percent={offerPercent} onGuest={continueAsGuest} />}

        {/* ---- contact: who to reach about this order ---- */}
        <section className="rounded-3xl border-2 border-earth/30 bg-cream p-6 md:p-8">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-display text-2xl text-earth">Contact</h2>
            {!signedIn && (
              <Link
                href={SIGN_IN_HREF}
                className="text-sm text-clay-deep underline underline-offset-4 hover:text-earth"
              >
                Sign in
              </Link>
            )}
          </div>
          <div className="mt-4">
            {signedIn ? (
              <>
                <label className="sr-only" htmlFor="contact">
                  Email
                </label>
                <input
                  id="contact"
                  type="email"
                  autoComplete="email"
                  value={defaults.email}
                  readOnly
                  className={`${inputCls} mt-0 bg-earth/5 text-earth/70 cursor-not-allowed`}
                />
                <p className="mt-2 text-xs text-muted-foreground">
                  Order updates go to your account email.{" "}
                  <button
                    type="button"
                    onClick={async () => {
                      await signOut();
                      router.push("/sign-in?next=/checkout");
                      router.refresh();
                    }}
                    className="underline underline-offset-2 hover:text-earth"
                  >
                    Not you? Sign out
                  </button>
                </p>
              </>
            ) : (
              <>
                <label className="sr-only" htmlFor="contact">
                  Email or mobile phone number
                </label>
                <input
                  id="contact"
                  type="text"
                  inputMode={contactIsPhone ? "tel" : "email"}
                  autoComplete="email"
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  onBlur={() => shareContact()}
                  placeholder="Email or mobile phone number"
                  aria-invalid={Boolean(fieldErrors.contact)}
                  className={`${inputCls} mt-0`}
                />
                {fieldErrors.contact && (
                  <p role="alert" className="mt-1.5 text-xs text-red-700">
                    {fieldErrors.contact}
                  </p>
                )}
              </>
            )}
          </div>
          <label className="mt-4 flex cursor-pointer items-center gap-3 text-sm text-earth">
            <input
              type="checkbox"
              checked={optIn}
              onChange={(e) => {
                setOptIn(e.target.checked);
                shareContact(e.target.checked);
              }}
              className="h-5 w-5 shrink-0 rounded accent-earth"
            />
            Email me with news and offers
          </label>
        </section>

        <section className="rounded-3xl border-2 border-earth/30 bg-cream p-6 md:p-8">
          <h2 className="font-display text-2xl text-earth">Your details &amp; address</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {!signedIn ? (
              <>
                Checking out as a guest.{" "}
                <Link href={SIGN_IN_HREF} className="underline underline-offset-2 hover:text-earth">
                  {offerPercent > 0
                    ? `Sign in for ${offerPercent}% off your first order`
                    : "Sign in to track your orders"}
                </Link>
              </>
            ) : fromLastOrder ? (
              "Pre-filled from your saved address."
            ) : (
              "We'll save this address for your next order."
            )}
          </p>

          <div className="mt-6 grid gap-5 sm:grid-cols-2">
            <Field id="name" label="Full name" error={fieldErrors.name}>
              <input
                id="name"
                autoComplete="name"
                value={form.name}
                onChange={(e) => set("name")(e.target.value)}
                onBlur={() => shareContact()}
                placeholder="Aarushi Sharma"
                className={inputCls}
              />
            </Field>

            {contactIsPhone ? (
              // The mobile is in Contact; the email (for the confirmation) is asked here instead.
              <Field id="email" label="Email" error={fieldErrors.email}>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={form.email}
                  onChange={(e) => set("email")(e.target.value)}
                  onBlur={() => shareContact()}
                  placeholder="you@example.com"
                  className={inputCls}
                />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Your order confirmation goes here.
                </p>
              </Field>
            ) : (
              <Field id="phone" label="Phone (WhatsApp)" error={fieldErrors.phone}>
                <input
                  id="phone"
                  type="tel"
                  autoComplete="tel"
                  value={form.phone}
                  onChange={(e) => set("phone")(e.target.value)}
                  onBlur={() => shareContact()}
                  placeholder="98xxx xxxxx"
                  className={inputCls}
                />
              </Field>
            )}

            <div className="sm:col-span-2">
              <Field id="line1" label="Address" error={fieldErrors.line1}>
                <input
                  id="line1"
                  autoComplete="address-line1"
                  value={form.line1}
                  onChange={(e) => set("line1")(e.target.value)}
                  placeholder="House / flat, street"
                  className={inputCls}
                />
              </Field>
            </div>

            <div>
              <Field id="line2" label="Landmark, area (optional)" error={fieldErrors.line2}>
                <input
                  id="line2"
                  autoComplete="address-line2"
                  value={form.line2}
                  onChange={(e) => set("line2")(e.target.value)}
                  placeholder="Near…"
                  className={inputCls}
                />
              </Field>
            </div>

            <Field id="postalCode" label="PIN code" error={fieldErrors.postalCode}>
              <input
                id="postalCode"
                inputMode="numeric"
                autoComplete="postal-code"
                maxLength={6}
                value={form.postalCode}
                onChange={(e) => set("postalCode")(e.target.value.replace(/\D/g, ""))}
                placeholder="110001"
                className={`${inputCls} tracking-[0.15em]`}
              />
              {!fieldErrors.postalCode && pinReady && (
                <p aria-live="polite" className="mt-1.5 text-xs text-earth/75">
                  {!priced ? (
                    "Checking delivery…"
                  ) : live?.serviceable === false ? (
                    <span className="text-red-700">{live.error}</span>
                  ) : (
                    `We deliver to ${pin}. City and state fill in by themselves.`
                  )}
                </p>
              )}
            </Field>

            <Field id="city" label="City" error={fieldErrors.city}>
              <input
                id="city"
                autoComplete="address-level2"
                value={form.city}
                onChange={(e) => set("city")(e.target.value)}
                placeholder="New Delhi"
                className={inputCls}
              />
            </Field>

            <Field id="state" label="State" error={fieldErrors.state}>
              <select
                id="state"
                autoComplete="address-level1"
                value={form.state}
                onChange={(e) => set("state")(e.target.value)}
                className={inputCls}
              >
                <option value="">Select a state</option>
                {INDIAN_STATES.map((state) => (
                  <option key={state} value={state}>
                    {state}
                  </option>
                ))}
              </select>
            </Field>

            <div className="sm:col-span-2">
              <Field id="note" label="Anything we should know? (optional)" error={fieldErrors.note}>
                <textarea
                  id="note"
                  rows={3}
                  value={form.note}
                  onChange={(e) => set("note")(e.target.value)}
                  placeholder="Gift wrap, delivery timing, a message to the potter…"
                  className={`${inputCls} rounded-2xl`}
                />
              </Field>
            </div>
          </div>
        </section>
      </form>

      {/* ---- the order, the code, and the total ---- */}
      <aside className="lg:col-span-2 h-fit rounded-3xl border-2 border-earth/45 bg-cream p-6 md:p-8 shadow-[0_18px_40px_-24px_rgba(59,42,34,0.55)] lg:sticky lg:top-24">
        <h2 className="font-display text-2xl text-earth">Your order</h2>

        <ul className="mt-5 divide-y divide-earth/25 rounded-2xl border border-earth/30 bg-sand/60">
          {cart.map((item) => (
            <li key={item.slug} className="flex gap-4 p-4">
              {item.img ? (
                <div className="grid h-20 w-20 shrink-0 place-items-center rounded-2xl bg-[radial-gradient(circle_at_50%_40%,oklch(0.97_0.02_75),oklch(0.86_0.05_65))]">
                  <img
                    src={item.img}
                    alt={item.name}
                    className="h-full w-full object-contain p-1.5 mix-blend-multiply brightness-[1.06] contrast-[1.06]"
                  />
                </div>
              ) : (
                <div className="h-20 w-20 shrink-0 rounded-2xl bg-earth/10" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <div className="font-display text-lg leading-tight text-earth">{item.name}</div>
                {item.tag && <div className="mt-0.5 text-xs text-earth/75">{item.tag}</div>}
                <div className="mt-1 text-sm font-medium text-earth/85">
                  {formatPaise(item.pricePaise)} each
                </div>
                {item.max !== 0 && (
                  <div className="mt-2 flex items-center gap-3">
                    <div className="inline-flex items-center rounded-full border-2 border-earth/50 bg-background text-earth">
                      <button
                        type="button"
                        aria-label={`Fewer ${item.name}`}
                        onClick={() => updateQty(item.slug, -1)}
                        className="h-8 w-8 rounded-full text-lg leading-none hover:bg-earth hover:text-cream transition-colors"
                      >
                        −
                      </button>
                      <span
                        className="min-w-8 text-center text-sm font-semibold"
                        aria-live="polite"
                      >
                        {item.qty}
                      </span>
                      <button
                        type="button"
                        aria-label={`More ${item.name}`}
                        onClick={() => updateQty(item.slug, 1)}
                        disabled={item.max !== undefined && item.qty >= item.max}
                        className="h-8 w-8 rounded-full text-lg leading-none hover:bg-earth hover:text-cream transition-colors disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-earth"
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeItem(item.slug)}
                      className="text-xs text-earth/75 underline underline-offset-2 hover:text-clay-deep"
                    >
                      Remove
                    </button>
                  </div>
                )}
                {item.max === 0 && (
                  <div className="mt-1 flex items-center gap-2 text-xs text-red-800">
                    Sold out
                    <button
                      type="button"
                      onClick={() => removeItem(item.slug)}
                      className="underline underline-offset-2 hover:text-clay-deep"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              <div className="text-base font-semibold text-earth">
                {formatPaise(item.pricePaise * item.qty)}
              </div>
            </li>
          ))}
        </ul>

        <form
          className="mt-6 border-t-2 border-earth/25 pt-5"
          onSubmit={(e) => {
            e.preventDefault();
            void applyCode(codeInput);
          }}
        >
          <label htmlFor="coupon" className={labelCls}>
            Welcome or offer code
          </label>
          <div className="mt-2 flex gap-2">
            <input
              id="coupon"
              value={codeInput}
              onChange={(e) => {
                setCodeInput(e.target.value.toUpperCase());
                setCouponError(null);
              }}
              placeholder="WELCOME10"
              autoComplete="off"
              className="min-w-0 flex-1 rounded-2xl border border-earth/25 bg-background px-4 py-2.5 uppercase tracking-wider text-earth placeholder:normal-case placeholder:tracking-normal placeholder:text-earth/40 focus:outline-none focus:ring-2 focus:ring-earth/40"
            />
            {applied ? (
              <button
                type="button"
                onClick={() => {
                  setCoupon(null);
                  setCodeInput("");
                  setWelcomeCode("");
                }}
                className="shrink-0 rounded-full border border-earth/25 px-4 text-xs tracking-widest uppercase text-earth hover:bg-earth hover:text-cream transition-colors"
              >
                Remove
              </button>
            ) : (
              <button
                type="submit"
                disabled={checking || !codeInput.trim()}
                className="shrink-0 rounded-full bg-earth px-5 text-xs tracking-widest uppercase text-cream hover:bg-clay transition-colors disabled:opacity-50"
              >
                {checking ? "Checking…" : "Apply"}
              </button>
            )}
          </div>
          {couponError && (
            <p role="alert" className="mt-2 text-xs text-red-800">
              {couponError}
            </p>
          )}
          {!couponError && (
            <p className="mt-2 text-[11px] text-muted-foreground">One code per order.</p>
          )}
        </form>

        <div className="mt-5 space-y-2 text-sm">
          <div className="flex justify-between text-muted-foreground">
            <span>Items total</span>
            <span>{formatPaise(subtotalPaise)}</span>
          </div>
          {applied && (
            <div className="flex justify-between text-clay-deep">
              <span>
                {memberOffer && applied.code === memberOffer.code
                  ? `First-order offer · ${memberOffer.percent}% (${applied.code})`
                  : `Code ${applied.code}`}
              </span>
              <span>−{formatPaise(applied.discountPaise)}</span>
            </div>
          )}
          <div className="flex justify-between text-earth">
            <span>Delivery{ready ? ` to ${pin}` : ""}</span>
            <span className="font-medium">
              {deliveryIncluded
                ? "Included"
                : ready
                  ? formatPaise(ready.deliveryPaise)
                  : !pinReady
                    ? "Add your PIN code"
                    : live
                      ? live.serviceable === false
                        ? "—"
                        : "Checking…"
                      : !priced
                        ? "Checking…"
                        : flatPaise > 0
                          ? formatPaise(flatPaise)
                          : "Included"}
            </span>
          </div>
        </div>

        <div className="mt-4 flex items-baseline justify-between border-t-2 border-earth/25 pt-5">
          <span className="text-xs tracking-[0.3em] uppercase text-muted-foreground">Total</span>
          <span className="font-display text-3xl text-earth">
            {live && !ready && !one
              ? `${formatPaise(totalPaise)} + delivery`
              : formatPaise(payNowPaise)}
          </span>
        </div>

        {soldOut.length > 0 && (
          <p role="alert" className="mt-5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">
            {soldOut.length === 1 ? `${soldOut[0].name} has` : `${soldOut.length} pieces have`} sold
            out since you added {soldOut.length === 1 ? "it" : "them"}. Remove to continue.
          </p>
        )}

        {error && !review && (
          <p role="alert" className="mt-5 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={() => {
            setError(null);
            if (checkForm()) setReview(true);
          }}
          disabled={pending !== null || soldOut.length > 0 || pricing}
          className="mt-6 w-full inline-flex items-center justify-center bg-earth text-cream px-6 py-4 rounded-full text-xs tracking-widest uppercase hover:bg-clay transition-colors disabled:opacity-60"
        >
          {pricing ? "Checking delivery…" : "Continue to delivery & payment"}
        </button>
        <p className="mt-3 text-center text-[11px] text-muted-foreground">
          Next you&apos;ll see when it arrives, the delivery charge, and how to pay.
        </p>
      </aside>

      {review && (
        <DeliveryAndPay
          name={form.name}
          address={[form.line1, form.line2, form.city, `${form.state} ${pin}`]
            .map((v) => v.trim())
            .filter(Boolean)
            .join(", ")}
          pin={pin}
          ready={ready}
          one={Boolean(one)}
          included={deliveryIncluded}
          flatPaise={flatPaise}
          arrives={arrives}
          leaves={leaves}
          moved={moved}
          codAvailable={codAvailable}
          payNowPaise={payNowPaise}
          codPaise={codPaise}
          pending={pending}
          error={error}
          onPay={(method) => void submit(method)}
          onClose={() => {
            if (pending) return;
            setReview(false);
            setError(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * After "Continue": where it's going, when it arrives, what delivery costs, and one button per
 * way to pay. Cash on delivery only appears where the PIN code allows it.
 */
function DeliveryAndPay({
  name,
  address,
  pin,
  ready,
  one,
  included,
  flatPaise,
  arrives,
  leaves,
  moved,
  codAvailable,
  payNowPaise,
  codPaise,
  pending,
  error,
  onPay,
  onClose,
}: {
  name: string;
  address: string;
  pin: string;
  ready: Extract<DeliveryQuote, { mode: "live" }> | null;
  one: boolean;
  included: boolean;
  flatPaise: number;
  arrives: string;
  leaves: string;
  moved: string;
  codAvailable: boolean;
  payNowPaise: number;
  codPaise: number;
  pending: CheckoutMethod | null;
  error: string | null;
  onPay: (method: CheckoutMethod) => void;
  onClose: () => void;
}) {
  const payRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    payRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const deliveryText = included
    ? "Included"
    : ready
      ? formatPaise(ready.deliveryPaise)
      : flatPaise > 0
        ? formatPaise(flatPaise)
        : "Included";
  const busy = pending !== null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-end bg-earth/50 backdrop-blur-[2px] sm:place-items-center sm:p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-title"
        className="max-h-[92vh] w-full overflow-y-auto rounded-t-3xl bg-cream p-6 shadow-2xl sm:max-w-lg sm:rounded-3xl md:p-8"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id="pay-title" className="font-display text-3xl leading-tight text-earth">
            Delivery &amp; payment
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="-mr-2 -mt-1 grid h-9 w-9 shrink-0 place-items-center rounded-full text-xl text-earth hover:bg-earth/10 disabled:opacity-40"
          >
            ×
          </button>
        </div>

        <div className="mt-4 rounded-2xl bg-sand/70 px-4 py-3 text-sm text-earth">
          <div className={labelCls}>Delivering to</div>
          <div className="mt-1 font-medium">{name}</div>
          <div className="text-earth/80">{address}</div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="mt-1 text-xs underline underline-offset-2 hover:text-clay-deep"
          >
            Change address
          </button>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-2" aria-live="polite">
          <div className="rounded-2xl border border-earth/20 px-3 py-3">
            <div className={labelCls}>Arrives</div>
            <div className="mt-1 font-display text-xl leading-tight text-earth">
              {arrives || "In a few days"}
            </div>
          </div>
          <div className="rounded-2xl border border-earth/20 px-3 py-3">
            <div className={labelCls}>Delivery</div>
            <div className="mt-1 font-display text-xl leading-tight text-earth">{deliveryText}</div>
          </div>
          <div className="rounded-2xl border border-earth/20 px-3 py-3">
            <div className={labelCls}>Ships from</div>
            <div className="mt-1 font-display text-xl leading-tight text-earth">
              {ready?.from || "Our studio"}
            </div>
            {ready && (
              <div className="text-[11px] text-earth/75">
                {ready.parcels.length > 1
                  ? `${ready.parcels.length} parcels`
                  : courierName(ready.parcels[0]?.courier ?? "") || "Tracked courier"}
              </div>
            )}
          </div>
        </div>

        {arrives && leaves && (
          <ol
            className="mt-4 grid grid-cols-3 gap-1 text-center text-xs text-earth/75"
            aria-label="When it arrives"
          >
            <li className="border-t-[3px] border-clay pt-2">
              <b className="block text-earth">Today</b>Order placed
            </li>
            <li className="border-t-[3px] border-clay/40 pt-2">
              <b className="block text-earth">{leaves}</b>Leaves the studio
            </li>
            <li className="border-t-[3px] border-clay/40 pt-2">
              <b className="block text-earth">{arrives}</b>At your door
            </li>
          </ol>
        )}
        {ready && ready.parcels.length > 1 && (
          <p className="mt-3 text-xs text-earth/80">
            Your pieces are in different studios, so they come in {ready.parcels.length} parcels
            {one
              ? ` from ${ready.parcels.map((p) => p.from).join(" and ")}.`
              : `: ${ready.parcels.map((p) => `${p.from} ${formatPaise(p.deliveryPaise)}`).join(" + ")}.`}
          </p>
        )}
        {moved && (
          <p className="mt-3 rounded-2xl border-[1.5px] border-clay px-4 py-2.5 text-sm text-clay-deep">
            {moved}
          </p>
        )}

        {error && (
          <p role="alert" className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </p>
        )}

        <div className="mt-6 space-y-3">
          <button
            ref={payRef}
            type="button"
            onClick={() => onPay("gateway")}
            disabled={busy}
            className="w-full rounded-2xl bg-earth px-5 py-4 text-left text-cream transition-colors hover:bg-clay disabled:opacity-60"
          >
            <span className="flex items-center justify-between gap-3">
              <span className="text-xs tracking-widest uppercase">
                {pending === "gateway" ? "Placing order…" : "Pay now"}
              </span>
              <span className="font-display text-2xl">{formatPaise(payNowPaise)}</span>
            </span>
            <span className="mt-0.5 block text-xs text-cream/75">UPI, cards or net banking</span>
          </button>

          {codAvailable && (
            <button
              type="button"
              onClick={() => onPay("cod")}
              disabled={busy}
              className="w-full rounded-2xl border-2 border-earth/40 bg-background px-5 py-4 text-left text-earth transition-colors hover:border-earth disabled:opacity-60"
            >
              <span className="flex items-center justify-between gap-3">
                <span className="text-xs tracking-widest uppercase">
                  {pending === "cod" ? "Placing order…" : "Cash on delivery"}
                </span>
                <span className="font-display text-2xl">{formatPaise(codPaise)}</span>
              </span>
              <span className="mt-0.5 block text-xs text-earth/75">
                {ready && !one && ready.cod.feePaise > 0
                  ? `Includes the courier's ${formatPaise(ready.cod.feePaise)} fee for collecting cash`
                  : "Pay in cash when it arrives"}
              </span>
            </button>
          )}
          {!codAvailable && (
            <p className="text-center text-xs text-muted-foreground">
              Cash on delivery isn&apos;t offered at {pin}.
            </p>
          )}

          <button
            type="button"
            onClick={() => onPay("whatsapp")}
            disabled={busy}
            className="w-full pt-1 text-center text-xs tracking-widest uppercase text-earth/75 underline underline-offset-4 hover:text-earth disabled:opacity-60"
          >
            {pending === "whatsapp" ? "Placing order…" : "Or confirm on WhatsApp"}
          </button>
        </div>
      </div>
    </div>
  );
}
