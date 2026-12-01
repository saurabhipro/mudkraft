"use client";

import { useEffect, useState } from "react";

/**
 * Is a product photo a scene (its own background, made to fill the frame) or a product shot on a
 * plain white or see-through background (made to stand on the plinth, whole)? Read from the
 * photo's edges in the browser, once per picture.
 *
 *   scene: most of the border is coloured or textured → fill the frame (object-cover).
 *   plain: the border is near-white and grey, or transparent → show it whole, blended.
 *
 * Until the photo has been read, and whenever it can't be read, it counts as plain: a whole
 * picture is never wrong, a cropped one can be.
 */
export type PhotoKind = "scene" | "plain";

const known = new Map<string, PhotoKind>();
const pending = new Map<string, Promise<PhotoKind>>();

function read(src: string): Promise<PhotoKind> {
  const hit = known.get(src);
  if (hit) return Promise.resolve(hit);
  const wait = pending.get(src);
  if (wait) return wait;
  const job = new Promise<PhotoKind>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      try {
        const n = 32;
        const canvas = document.createElement("canvas");
        canvas.width = n;
        canvas.height = n;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return resolve("plain");
        ctx.drawImage(img, 0, 0, n, n);
        const px = ctx.getImageData(0, 0, n, n).data;
        let border = 0;
        let plain = 0;
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            if (x > 1 && x < n - 2 && y > 1 && y < n - 2) continue;
            const i = (y * n + x) * 4;
            const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
            border++;
            const light = (r + g + b) / 3;
            const spread = Math.max(r, g, b) - Math.min(r, g, b);
            if (a < 200 || (light > 222 && spread < 28)) plain++;
          }
        }
        resolve(plain / border >= 0.55 ? "plain" : "scene");
      } catch {
        resolve("plain");
      }
    };
    img.onerror = () => resolve("plain");
    img.src = src;
  }).then((kind) => {
    known.set(src, kind);
    pending.delete(src);
    return kind;
  });
  pending.set(src, job);
  return job;
}

/** The kind of the photo at `src`; "plain" until it has been read. Cutouts need no reading. */
export function usePhotoKind(src: string | null | undefined, skip = false): PhotoKind {
  // Answers are kept per picture, so switching photos never shows the last one's answer.
  const [read_, setRead] = useState<{ src: string; kind: PhotoKind } | null>(null);
  useEffect(() => {
    if (!src || skip || known.has(src)) return;
    let live = true;
    read(src).then((kind) => {
      if (live) setRead({ src, kind });
    });
    return () => {
      live = false;
    };
  }, [src, skip]);
  if (!src || skip) return "plain";
  return known.get(src) ?? (read_?.src === src ? read_.kind : "plain");
}
