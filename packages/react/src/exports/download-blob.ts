const DEFAULT_MIME = "application/octet-stream";

/**
 * Triggers a browser download. Strings/Uint8Arrays are wrapped in a Blob.
 * No-op outside the browser (no document).
 */
export const downloadBlob = (
  content: Blob | string | Uint8Array,
  fileName: string,
  mimeType: string = DEFAULT_MIME,
): void => {
  if (typeof document === "undefined") return;

  const blob =
    content instanceof Blob ? content : new Blob([content as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
};
