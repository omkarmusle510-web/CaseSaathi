
export const corsHeaders = {
  "Access-Control-Allow-Origin": "https://zenom.vercel.app",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-zenom-app-lock",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

export function errorResponse(error: unknown): Response {
  const message =
    error instanceof Error ? error.message : "The operation failed.";

  const safeMessage =
    /token|secret|credential|authorization/i.test(message)
      ? "The configured provider authorization is unavailable or was rejected."
      : message;

  const explicitStatus =
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
      ? (error as { status: number }).status
      : null;

  const status =
    explicitStatus ||
    (/authorization|authentication/i.test(message)
      ? 401
      : /consent|not configured|disabled/i.test(message)
        ? 409
        : 400);

  return json({ error: safeMessage }, status);
}

export function requireText(
  value: FormDataEntryValue | null,
  field: string,
): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required.`);
  }
  return value.trim();
}
