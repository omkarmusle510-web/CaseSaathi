export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

export function safeMimeType(value: string | null | undefined): string {
  const mime = (value || "application/octet-stream").trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime) ? mime : "application/octet-stream";
}

export function safeFilename(value: string): string {
  const base = value.replace(/\\/g, "/").split("/").pop() || "evidence.bin";
  const normalized = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180);
  return normalized || "evidence.bin";
}

export function validateEvidenceType(filename: string, mimeType: string): void {
  const extension = filename.toLowerCase().split(".").pop() || "";
  const forbiddenExtensions = new Set(["exe", "dll", "com", "bat", "cmd", "ps1", "vbs", "js", "jar", "msi", "scr", "docm", "xlsm", "pptm"]);
  const forbiddenMimeTypes = new Set(["application/x-msdownload", "application/x-dosexec", "application/x-sh", "application/javascript", "text/javascript"]);
  if (forbiddenExtensions.has(extension) || forbiddenMimeTypes.has(mimeType)) throw new Error("Executable and macro-enabled evidence types are not accepted.");
}
