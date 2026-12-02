import { existsSync } from "node:fs";
import path from "node:path";

import maxmind, { type AsnResponse, type CityResponse, type Reader } from "maxmind";

/**
 * Roughly where a visitor is, from their IP address: city, state and their internet provider
 * (Jio, Airtel…), for Bikriup › Analytics. Looked up on this server in DB-IP's free "Lite"
 * databases (CC BY 4.0, https://db-ip.com), so the address never leaves the site and is never
 * stored or passed on: only the place and provider names go to Bikriup.
 *
 * The files live in GEOIP_DIR (default /var/lib/mudkraft/geoip): dbip-city-lite.mmdb and
 * dbip-asn-lite.mmdb, refreshed monthly by scripts/geoip-update.sh. Missing files just mean no
 * city; the reader notices a refreshed file by itself. Accuracy: the city is usually right for
 * broadband, often only the state (or a nearby city) for mobile data.
 */

export type Geo = { city: string; region: string; countryCode: string; isp: string };

const NONE: Geo = { city: "", region: "", countryCode: "", isp: "" };
const DIR = process.env.GEOIP_DIR || "/var/lib/mudkraft/geoip";

type Readers = { city: Reader<CityResponse> | null; asn: Reader<AsnResponse> | null };
const g = globalThis as unknown as { __mkGeo?: Promise<Readers> };

async function open<T extends CityResponse | AsnResponse>(file: string): Promise<Reader<T> | null> {
  const full = path.join(DIR, file);
  if (!existsSync(full)) return null;
  try {
    return await maxmind.open<T>(full, {
      watchForUpdates: true,
      watchForUpdatesNonPersistent: true,
    });
  } catch (error) {
    console.error(`[geoip] could not open ${full}:`, error);
    return null;
  }
}

function readers(): Promise<Readers> {
  g.__mkGeo ??= Promise.all([
    open<CityResponse>("dbip-city-lite.mmdb"),
    open<AsnResponse>("dbip-asn-lite.mmdb"),
  ]).then(([city, asn]) => ({ city, asn }));
  return g.__mkGeo;
}

/** "Reliance Jio Infocomm Limited" → "Jio": the names an owner knows. */
const ISPS: Array<[RegExp, string]> = [
  [/reliance jio/i, "Jio"],
  [/bharti airtel|airtel/i, "Airtel"],
  [/vodafone idea|vodafone|idea cellular/i, "Vi"],
  [/bharat sanchar|bsnl/i, "BSNL"],
  [/mahanagar telephone|mtnl/i, "MTNL"],
  [/atria convergence|\bact\b/i, "ACT Fibernet"],
  [/hathway/i, "Hathway"],
  [/tata (tele|communications|play)/i, "Tata"],
  [/excitel/i, "Excitel"],
  [/you broadband/i, "YOU Broadband"],
  [/spectra/i, "Spectra"],
];

export function ispName(org: string): string {
  const raw = org.trim();
  if (!raw) return "";
  for (const [re, name] of ISPS) if (re.test(raw)) return name;
  return raw
    .replace(/[,.]?\s*\b(private|pvt|limited|ltd|llc|inc|corporation|corp|co)\b\.?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 60);
}

const PRIVATE =
  /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd]|fe80:|localhost|local$)/i;

export async function lookupIp(ip: string): Promise<Geo> {
  const addr = ip.trim().replace(/^::ffff:/i, "");
  if (!addr || PRIVATE.test(addr) || !maxmind.validate(addr)) return NONE;
  try {
    const { city, asn } = await readers();
    const c = city?.get(addr);
    const a = asn?.get(addr);
    return {
      city: c?.city?.names?.en ?? "",
      region: c?.subdivisions?.[0]?.names?.en ?? "",
      countryCode: c?.country?.iso_code ?? "",
      isp: ispName(a?.autonomous_system_organization ?? ""),
    };
  } catch {
    return NONE;
  }
}
