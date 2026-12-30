function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Failed to read image data."));
    };
    reader.onerror = () => reject(reader.error || new Error("FileReader error."));
    reader.readAsDataURL(blob);
  });
}

async function inlineExternalImages(root: HTMLElement): Promise<Array<() => void>> {
  const imgs = Array.from(root.querySelectorAll("img"));
  const restorers: Array<() => void> = [];

  await Promise.all(
    imgs.map(async (img) => {
      const origSrc = img.getAttribute("src") || "";
      if (!origSrc || origSrc.startsWith("data:")) return;

      try {
        const res = await fetch(origSrc, { mode: "cors", cache: "no-cache" });
        if (!res.ok) return;
        const blob = await res.blob();
        const dataUrl = await blobToDataUrl(blob);
        img.setAttribute("src", dataUrl);
        restorers.push(() => {
          img.setAttribute("src", origSrc);
        });
      } catch {
        // biarkan src asli jika gagal di-fetch
      }
    })
  );

  return restorers;
}

export async function downloadElementAsPng(
  frameEl: HTMLElement,
  filename: string,
  themeContainer?: HTMLElement | null
): Promise<void> {
  const { toPng } = await import("html-to-image");
  const sourceForBg = themeContainer || frameEl;
  const computedBg = window.getComputedStyle(sourceForBg).backgroundColor;
  const resolvedBg =
    computedBg && computedBg !== "rgba(0, 0, 0, 0)" && computedBg !== "transparent"
      ? computedBg
      : "#0b0e15";

  frameEl.classList.add("weapon-export-capturing");
  const restorers = await inlineExternalImages(frameEl);

  try {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    let dataUrl: string;
    try {
      dataUrl = await toPng(frameEl, {
        pixelRatio: 2,
        cacheBust: false,
        backgroundColor: resolvedBg
      });
    } catch {
      dataUrl = await toPng(frameEl, {
        pixelRatio: 2,
        cacheBust: false,
        skipFonts: true,
        backgroundColor: resolvedBg
      });
    }

    const link = document.createElement("a");
    link.download = filename;
    link.href = dataUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    for (const restore of restorers) {
      restore();
    }
    frameEl.classList.remove("weapon-export-capturing");
  }
}
