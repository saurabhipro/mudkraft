"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";

import { GoogleSignInButton } from "@/components/GoogleSignInButton";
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
import { BACK_CODE_KEY } from "@/lib/cart-back";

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

// The fields whose progress Analytics › Carts shows (by name only; see sendProgress).
const PROGRESS_FIELDS = new Set([
  "phone",
  "postalCode",
  "name",
  "email",
  "line1",
  "line2",
  "city",
  "state",
  "note",
]);

const cleanMobile = (raw: string) => raw.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
const okMobile = (raw: string) => /^[6-9]\d{9}$/.test(cleanMobile(raw));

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

/**
 * Three short steps on one page, built for a first visit on a phone:
 *   1. mobile number and PIN code (with the total, delivery and "cash on delivery available"),
 *   2. when it arrives and how to pay,
 *   3. the address, last, with one button that places the order.
 * Signing in is a small link, never in the way: guest checkout is the normal path.
 */
export function CheckoutForm({
  defaults,
  fromLastOrder,
  signedIn,
  memberOffer,
  offerPercent,
}: {
  defaults: CheckoutDefaults;
  /** Signed-out shoppers check out as guests; a small link offers sign-in. */
  signedIn: boolean;
  /** Signed in: the first-order code, applied by itself. */
  memberOffer: { code: string; percent: number } | null;
  /** The first-order percent, for the sign-in link (0: no offer running). */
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

  // Steps 2 and 3 open once mobile and PIN are in. A returning customer with a saved address
  // has both already, so for them everything is open from the start.
  const [open, setOpen] = useState(
    okMobile(defaults.phone) && /^[1-9]\d{5}$/.test(defaults.postalCode.trim()),
  );
  // Most shoppers from ads pay cash at the door, so that is picked unless the PIN rules it out.
  const [method, setMethod] = useState<"cod" | "gateway">("cod");

  const email = signedIn ? defaults.email : form.email.trim();
  const phone = form.phone;
  const [optIn, setOptIn] = useState(false);

  // The contact goes to Bikriup as soon as it is complete (Analytics › Carts shows who left a
  // basket), and onto the subscriber list when the box is ticked. Sent again only when it changes.
  const sentContact = useRef("");
  const listedHere = useRef(false);
  const shareContact = useCallback(
    (tick = optIn) => {
      const okEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      const okPhone = okMobile(phone);
      if (!okEmail && !okPhone) return;
      const body = {
        visitor: visitorId(),
        email: okEmail ? email : "",
        phone: okPhone ? cleanMobile(phone) : "",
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
      if (w.code) setWelcomeCode((c) => c || (w.code ?? ""));
    }, 0);
    return () => window.clearTimeout(t);
  }, [signedIn]);

  // Came back from a cart reminder (/checkout/back): the code it carried goes in by itself.
  useEffect(() => {
    let code = "";
    try {
      code = window.sessionStorage.getItem(BACK_CODE_KEY) ?? "";
    } catch {
      code = "";
    }
    if (!code) return;
    const t = window.setTimeout(() => setWelcomeCode(code), 0);
    return () => window.clearTimeout(t);
  }, []);

  // Typing in a field clears its error; the rest stay until they are fixed too.
  const set = (key: keyof typeof form) => (value: string) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    setFieldErrors((errs) => {
      if (!errs[key]) return errs;
      const next = { ...errs };
      delete next[key];
      return next;
    });
  };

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

  // Signed in right here with the Google button: the page refreshes with the account's details
  // and saved address. Fill only what is still empty (never what was typed), and bring the
  // sign-in offer unless a code is already on.
  const signedInBefore = useRef(signedIn);
  useEffect(() => {
    if (!signedIn || signedInBefore.current) return;
    signedInBefore.current = true;
    const t = window.setTimeout(() => {
      setForm((f) => {
        const next = { ...f };
        for (const key of Object.keys(defaults) as (keyof CheckoutDefaults)[]) {
          if (!next[key].trim() && defaults[key]) next[key] = defaults[key];
        }
        return next;
      });
      if (memberOffer?.code && !coupon) setWelcomeCode(memberOffer.code);
    }, 0);
    return () => window.clearTimeout(t);
    // once, when signing in on this page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  // Step 1 asks for the PIN code. Shops on live courier rates price delivery for it; while a
  // shop is on flat delivery (or testing), checkout keeps the shop's flat wording.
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
        // Only a real change is called out; the first price simply appears.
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

  // Purely presentational — `placeOrder` re-checks the PIN before accepting COD. Before a PIN is
  // in, it says what the shop offers in general (or, with a fixed COD charge, exactly).
  const flatCod = delivery.mode === "flat" ? delivery.cod : undefined;
  const codAvailable = live
    ? live.serviceable === true
      ? live.cod.available
      : live.serviceable === null && (live.codFixed ? live.cod.available : COD_EVERYWHERE)
    : (flatCod ? flatCod.available : true) && (pinReady ? isCodEligible(pin) : COD_EVERYWHERE);
  const chosen: "cod" | "gateway" = method === "cod" && codAvailable ? "cod" : "gateway";
  // What cash on delivery adds: the shop's fixed charge, or after the PIN the courier's fee.
  const codFeePaise = live ? live.cod.feePaise : (flatCod?.feePaise ?? 0);
  // What each way to pay comes to.
  const payNowPaise = ready ? ready.totalPaise : totalPaise + flatPaise;
  const codPaise = ready ? ready.cod.totalPaise : totalPaise + (live ? 0 : flatPaise) + codFeePaise;
  const arrives = ready ? niceDate(ready.eta) : "";
  const leaves = ready && arrives ? nextWorkingDay() : "";
  // Nothing is added for delivery: it rides on the price, a code covers it, or the shop charges 0.
  const freeDelivery =
    (one && live?.serviceable !== false) ||
    (delivery.mode === "flat" && (Boolean(delivery.included) || (priced && flatPaise === 0)));
  const deliveryWord = freeDelivery
    ? "Free delivery"
    : ready
      ? formatPaise(ready.deliveryPaise)
      : live
        ? !pinReady
          ? "Add your PIN code"
          : live.serviceable === false
            ? "—"
            : "Checking…"
        : !priced
          ? "Checking…"
          : formatPaise(flatPaise);
  const totalWord =
    live && !ready && !one ? `${formatPaise(totalPaise)} + delivery` : formatPaise(payNowPaise);

  // Delivery for a new PIN is still being priced: wait for it rather than show stale figures.
  const pricing = pinReady && (!priced || (live !== null && !ready && live.serviceable !== false));

  // Step 1: just the mobile number and PIN code.
  const checkStart = (errs: Record<string, string>) => {
    if (!okMobile(phone)) errs.phone = "Enter a 10-digit Indian mobile number";
    if (!pinReady) errs.postalCode = "Enter a 6-digit PIN code";
    else if (live?.serviceable === false)
      errs.postalCode = live.error || "We can't deliver to this PIN code yet";
  };
  const focusFirst = (errs: Record<string, string>) => {
    const order = ["phone", "postalCode", "name", "line1", "city", "state", "email"];
    const first = order.find((k) => errs[k]);
    if (first) document.getElementById(first)?.focus();
    return !first;
  };
  const continueOn = () => {
    setError(null);
    const errs: Record<string, string> = {};
    checkStart(errs);
    setFieldErrors(errs);
    if (!focusFirst(errs)) return;
    shareContact();
    setOpen(true);
    window.setTimeout(() => {
      document.getElementById("pay-step")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };

  // The last step: everything, checked here so the server only sees a complete form.
  const checkAll = (): boolean => {
    const errs: Record<string, string> = {};
    checkStart(errs);
    if (form.name.trim().length < 2) errs.name = "Please enter your full name";
    if (form.line1.trim().length < 4) errs.line1 = "Please enter the house / flat and street";
    if (form.city.trim().length < 2) errs.city = "City is required";
    if (!form.state) errs.state = "State is required";
    if (!signedIn && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      errs.email = "Please enter a valid email address";
    setFieldErrors(errs);
    return focusFirst(errs);
  };

  const submit = async (how: CheckoutMethod) => {
    setError(null);
    if (!checkAll()) return;
    setPending(how);
    track("add_payment_info", { payment_type: how, currency: "INR" });

    const result = await placeOrder({
      ...form,
      email,
      phone,
      subscribe: optIn,
      coupon: applied?.code ?? "",
      method: how,
      items: cart.map((item) => ({ slug: item.slug, qty: item.qty })),
    });

    if (!result.ok) {
      setError(result.error);
      setFieldErrors(result.fieldErrors ?? {});
      setPending(null);
      if (result.fieldErrors) focusFirst(result.fieldErrors);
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
      // "form": mobile and PIN; "review": delivery, payment and address are open.
      const stage = pending ? "paying" : open ? "review" : "form";
      if (!lastField.current && stage === "form") return null; // not touched yet
      const fields = [
        "phone",
        "postalCode",
        "name",
        "line1",
        "line2",
        "city",
        "state",
        ...(signedIn ? [] : ["email"]),
        "note",
      ];
      const value = (k: string) => String((form as Record<string, string>)[k] ?? "");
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
  }, [open, pending, fieldErrors, sendProgress]);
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

  const soldOutNote = soldOut.length > 0 && (
    <p role="alert" className="mt-6 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">
      {soldOut.length === 1 ? `${soldOut[0].name} has` : `${soldOut.length} pieces have`} sold out
      since you added {soldOut.length === 1 ? "it" : "them"}. Remove to continue.
    </p>
  );
  const busy = pending !== null;
  const blocked = busy || soldOut.length > 0 || pricing;
  const stepCls = "rounded-3xl border-2 border-earth/30 bg-cream p-6 md:p-8";
  const stepNo =
    "grid h-7 w-7 shrink-0 place-items-center rounded-full bg-earth text-xs font-semibold text-cream";

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-5">
      <form
        className="lg:col-span-3 flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!open) continueOn();
          else if (!blocked) void submit(chosen);
        }}
        onFocusCapture={trackField}
        onBlurCapture={trackField}
        noValidate
      >
        {/* ---- 1. mobile and PIN, with what it comes to ---- */}
        <section className={stepCls}>
          <div className="flex items-center gap-3">
            <span className={stepNo}>1</span>
            <h2 className="font-display text-2xl text-earth">Mobile &amp; PIN code</h2>
          </div>

          {/* What a first-time visitor wants to know before typing anything. */}
          <div className="mt-5 rounded-2xl bg-sand/70 px-4 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs tracking-widest uppercase text-earth/70">Total</span>
              <span className="font-display text-2xl text-earth">{totalWord}</span>
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-earth">
              {freeDelivery && <li>✓ Free delivery</li>}
              {codAvailable && (
                <li>
                  ✓ Cash on delivery available
                  {codFeePaise > 0 ? ` · ${formatPaise(codFeePaise)} COD charge` : ""}
                </li>
              )}
              <li>✓ UPI &amp; cards</li>
            </ul>
          </div>

          <div className="mt-6 grid gap-5 sm:grid-cols-2">
            <Field id="phone" label="Mobile (WhatsApp)" error={fieldErrors.phone}>
              <div className="relative">
                <span className="pointer-events-none absolute left-4 top-1/2 mt-1 -translate-y-1/2 text-earth/60">
                  +91
                </span>
                <input
                  id="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel-national"
                  value={form.phone}
                  onChange={(e) => set("phone")(e.target.value)}
                  onBlur={() => shareContact()}
                  placeholder="98xxx xxxxx"
                  aria-invalid={Boolean(fieldErrors.phone)}
                  className={`${inputCls} pl-12`}
                />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                For delivery updates on WhatsApp.
              </p>
            </Field>

            <Field id="postalCode" label="PIN code" error={fieldErrors.postalCode}>
              <input
                id="postalCode"
                inputMode="numeric"
                autoComplete="postal-code"
                maxLength={6}
                value={form.postalCode}
                onChange={(e) => set("postalCode")(e.target.value.replace(/\D/g, ""))}
                placeholder="110001"
                aria-invalid={Boolean(fieldErrors.postalCode)}
                className={`${inputCls} tracking-[0.15em]`}
              />
              {!fieldErrors.postalCode && pinReady && (
                <p aria-live="polite" className="mt-1.5 text-xs text-earth/75">
                  {pricing ? (
                    "Checking delivery…"
                  ) : live?.serviceable === false ? (
                    <span className="text-red-700">{live.error}</span>
                  ) : (
                    <>
                      We deliver to {form.city || pin}
                      {arrives ? (
                        <>
                          {" "}
                          · arrives <b className="text-earth">{arrives}</b>
                        </>
                      ) : (
                        ""
                      )}
                    </>
                  )}
                </p>
              )}
            </Field>
          </div>

          {!open && soldOutNote}
          {!open && (
            <button
              type="submit"
              disabled={pricing || soldOut.length > 0}
              className="mt-6 w-full inline-flex items-center justify-center bg-earth text-cream px-6 py-4 rounded-full text-xs tracking-widest uppercase hover:bg-clay transition-colors disabled:opacity-60"
            >
              {pricing ? "Checking delivery…" : "Continue"}
            </button>
          )}

          {!signedIn && (
            <div className="mt-6 border-t border-earth/10 pt-5">
              <p className="text-center text-xs text-muted-foreground">
                {offerPercent > 0
                  ? `Or one tap with Google: details filled in, and ${offerPercent}% off`
                  : "Or one tap with Google to fill in your details"}
              </p>
              {/* Signs in on this page (no redirect), so the basket and anything typed stay. */}
              <GoogleSignInButton
                next="/checkout"
                onSignedIn={() => router.refresh()}
                className="mt-3"
              />
              <p className="mt-3 text-center text-xs text-muted-foreground">
                No account needed.{" "}
                <Link href={SIGN_IN_HREF} className="underline underline-offset-2 hover:text-earth">
                  Other ways to sign in
                </Link>
              </p>
            </div>
          )}
        </section>

        {open && (
          <>
            {/* ---- 2. when it comes and how to pay ---- */}
            <section id="pay-step" className={`${stepCls} scroll-mt-24`}>
              <div className="flex items-center gap-3">
                <span className={stepNo}>2</span>
                <h2 className="font-display text-2xl text-earth">Delivery &amp; payment</h2>
              </div>

              <div className="mt-5 grid grid-cols-3 gap-2" aria-live="polite">
                <div className="rounded-2xl border border-earth/20 px-3 py-3">
                  <div className={labelCls}>Arrives</div>
                  <div className="mt-1 font-display text-xl leading-tight text-earth">
                    {arrives || "In a few days"}
                  </div>
                </div>
                <div className="rounded-2xl border border-earth/20 px-3 py-3">
                  <div className={labelCls}>Delivery</div>
                  <div className="mt-1 font-display text-xl leading-tight text-earth">
                    {deliveryWord}
                  </div>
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
                  Your pieces are in different studios, so they come in {ready.parcels.length}{" "}
                  parcels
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

              <fieldset className="mt-6">
                <legend className={labelCls}>How would you like to pay?</legend>
                <div className="mt-3 space-y-3">
                  {codAvailable && (
                    <PayChoice
                      value="cod"
                      checked={chosen === "cod"}
                      onPick={setMethod}
                      title="Cash on delivery"
                      note={
                        codFeePaise > 0
                          ? `Pay when it arrives · includes the ${formatPaise(codFeePaise)} COD charge`
                          : "Pay in cash when it arrives"
                      }
                      amount={formatPaise(codPaise)}
                    />
                  )}
                  <PayChoice
                    value="gateway"
                    checked={chosen === "gateway"}
                    onPick={setMethod}
                    title="Pay online"
                    note="UPI, cards or net banking"
                    amount={formatPaise(payNowPaise)}
                  />
                  {!codAvailable && pinReady && !pricing && (
                    <p className="text-xs text-muted-foreground">
                      Cash on delivery isn&apos;t offered at {pin}.
                    </p>
                  )}
                </div>
              </fieldset>
            </section>

            {/* ---- 3. the address, last ---- */}
            <section className={stepCls}>
              <div className="flex items-center gap-3">
                <span className={stepNo}>3</span>
                <h2 className="font-display text-2xl text-earth">Delivery address</h2>
              </div>
              {signedIn && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {fromLastOrder
                    ? "Pre-filled from your saved address. "
                    : "We'll save this address for your next order. "}
                  Updates go to {defaults.email}.{" "}
                  <button
                    type="button"
                    onClick={async () => {
                      await signOut();
                      router.push("/sign-in?next=/checkout");
                      router.refresh();
                    }}
                    className="underline underline-offset-2 hover:text-earth"
                  >
                    Not you?
                  </button>
                </p>
              )}

              <div className="mt-6 grid gap-5 sm:grid-cols-2">
                <div className="sm:col-span-2">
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
                </div>

                <div className="sm:col-span-2">
                  <Field id="line1" label="House / flat, street" error={fieldErrors.line1}>
                    <input
                      id="line1"
                      autoComplete="address-line1"
                      value={form.line1}
                      onChange={(e) => set("line1")(e.target.value)}
                      placeholder="B-12, Rose Apartments, MG Road"
                      className={inputCls}
                    />
                  </Field>
                </div>

                <div className="sm:col-span-2">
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

                {!signedIn && (
                  <div className="sm:col-span-2">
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
                        Your order receipt goes here.
                      </p>
                    </Field>
                    <label className="mt-3 flex cursor-pointer items-center gap-3 text-sm text-earth">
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
                  </div>
                )}

                <div className="sm:col-span-2">
                  <Field
                    id="note"
                    label="Anything we should know? (optional)"
                    error={fieldErrors.note}
                  >
                    <textarea
                      id="note"
                      rows={2}
                      value={form.note}
                      onChange={(e) => set("note")(e.target.value)}
                      placeholder="Gift wrap, delivery timing, a message to the potter…"
                      className={`${inputCls} rounded-2xl`}
                    />
                  </Field>
                </div>
              </div>

              {soldOutNote}
              {error && (
                <p
                  role="alert"
                  className="mt-6 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800"
                >
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={blocked}
                className="mt-6 w-full rounded-full bg-earth px-6 py-4 text-cream transition-colors hover:bg-clay disabled:opacity-60"
              >
                <span className="flex items-center justify-center gap-3 text-xs tracking-widest uppercase">
                  {busy
                    ? "Placing order…"
                    : pricing
                      ? "Checking delivery…"
                      : chosen === "cod"
                        ? `Place order · ${formatPaise(codPaise)}`
                        : `Pay ${formatPaise(payNowPaise)}`}
                </span>
              </button>
              <p className="mt-3 text-center text-[11px] text-muted-foreground">
                {chosen === "cod"
                  ? "Nothing to pay now. Pay when it arrives."
                  : "You'll pay securely with UPI, card or net banking next."}
              </p>
              <button
                type="button"
                onClick={() => !blocked && void submit("whatsapp")}
                disabled={blocked}
                className="mt-4 w-full text-center text-xs tracking-widest uppercase text-earth/75 underline underline-offset-4 hover:text-earth disabled:opacity-60"
              >
                {pending === "whatsapp" ? "Placing order…" : "Or confirm on WhatsApp"}
              </button>
            </section>
          </>
        )}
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
            <span className="font-medium">{deliveryWord}</span>
          </div>
          {open && chosen === "cod" && codFeePaise > 0 && (ready || !live) && (
            <div className="flex justify-between text-earth">
              <span>COD charge</span>
              <span className="font-medium">{formatPaise(codFeePaise)}</span>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-baseline justify-between border-t-2 border-earth/25 pt-5">
          <span className="text-xs tracking-[0.3em] uppercase text-muted-foreground">Total</span>
          <span className="font-display text-3xl text-earth">
            {open && chosen === "cod" && (ready || !live) ? formatPaise(codPaise) : totalWord}
          </span>
        </div>
        {codAvailable && (
          <p className="mt-2 text-right text-xs font-medium text-earth/80">
            Cash on delivery available
            {codFeePaise > 0 ? ` · ${formatPaise(codFeePaise)} COD charge` : ""}
          </p>
        )}
      </aside>
    </div>
  );
}

/** One way to pay, as a big tappable card. */
function PayChoice({
  value,
  checked,
  onPick,
  title,
  note,
  amount,
}: {
  value: "cod" | "gateway";
  checked: boolean;
  onPick: (value: "cod" | "gateway") => void;
  title: string;
  note: string;
  amount: string;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center gap-4 rounded-2xl border-2 px-4 py-4 transition-colors ${
        checked ? "border-earth bg-sand/70" : "border-earth/25 bg-background hover:border-earth/60"
      }`}
    >
      <input
        type="radio"
        name="pay"
        value={value}
        checked={checked}
        onChange={() => onPick(value)}
        className="h-5 w-5 shrink-0 accent-earth"
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-earth">{title}</span>
        <span className="block text-xs text-earth/75">{note}</span>
      </span>
      <span className="font-display text-xl text-earth">{amount}</span>
    </label>
  );
}
