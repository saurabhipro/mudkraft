import { describe, expect, it } from "vitest";

import { ispName, lookupIp } from "./geoip";
import { cleanHit, deviceModel, osVersion } from "./site-hits";

describe("geoip", () => {
  it("names providers the way an owner knows them", () => {
    expect(ispName("Reliance Jio Infocomm Limited")).toBe("Jio");
    expect(ispName("Bharti Airtel Limited")).toBe("Airtel");
    expect(ispName("Vodafone Idea Ltd")).toBe("Vi");
    expect(ispName("Some Broadband Private Limited")).toBe("Some Broadband");
    expect(ispName("")).toBe("");
  });

  it("gives nothing for private or broken addresses, and when the files are missing", async () => {
    expect(await lookupIp("192.168.1.5")).toEqual({
      city: "",
      region: "",
      countryCode: "",
      isp: "",
    });
    expect(await lookupIp("not-an-ip")).toEqual({ city: "", region: "", countryCode: "", isp: "" });
  });
});

describe("device details", () => {
  const samsung =
    "Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36";
  const chrome =
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

  it("reads the model and OS version, preferring the browser's own hints", () => {
    expect(deviceModel(samsung)).toBe("SM-S911B");
    expect(deviceModel(chrome)).toBe("");
    expect(deviceModel(chrome, "Pixel 8")).toBe("Pixel 8");
    expect(deviceModel(iphone)).toBe("iPhone");
    expect(osVersion(samsung)).toBe("13");
    expect(osVersion(chrome, "14.0.0")).toBe("14");
    expect(osVersion(iphone)).toBe("17.5");
  });

  it("passes place, provider and device on, never the IP", () => {
    const hit = cleanHit(
      {
        event: "page_view",
        path: "/",
        visitor: "visitor-1",
        session: "session-1",
        lang: "en-IN",
        scr: "412x915",
        net: "4g",
        model: "Pixel 8",
        osv: "14.0.0",
        tz: "Asia/Kolkata",
      },
      {
        ua: chrome,
        country: null,
        geo: { city: "Pune", region: "Maharashtra", countryCode: "IN", isp: "Jio" },
      },
    );
    expect(hit).toMatchObject({
      city: "Pune",
      region: "Maharashtra",
      isp: "Jio",
      country: "India",
      model: "Pixel 8",
      os_version: "14",
      lang: "en-IN",
      screen: "412x915",
      net: "4g",
    });
    expect(JSON.stringify(hit)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});
