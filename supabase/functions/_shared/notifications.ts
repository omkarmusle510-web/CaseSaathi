export type SmsDeliveryStatus = "sent" | "failed" | "not_configured";

export type SmsDeliveryResult = {
  status: SmsDeliveryStatus;
  provider: string;
  providerMessageId?: string;
  errorCode?: string;
};

type Environment = (name: string) => string | undefined;
type Fetcher = typeof fetch;

function configured(getEnv: Environment): boolean {
  return Boolean(
    getEnv("TWILIO_ACCOUNT_SID")?.trim()
      && getEnv("TWILIO_AUTH_TOKEN")?.trim()
      && getEnv("TWILIO_FROM_NUMBER")?.trim(),
  );
}

function basicAuth(username: string, password: string): string {
  const encoded = btoa(`${username}:${password}`);
  return `Basic ${encoded}`;
}

export async function sendSms(
  to: string,
  body: string,
  options: { getEnv?: Environment; fetchImpl?: Fetcher } = {},
): Promise<SmsDeliveryResult> {
  const getEnv = options.getEnv || ((name: string) => Deno.env.get(name));
  const fetchImpl = options.fetchImpl || fetch;
  const provider = (getEnv("ZENOM_SMS_PROVIDER") || "twilio").trim().toLowerCase();
  if (provider !== "twilio" || !configured(getEnv)) {
    return { status: "not_configured", provider };
  }

  const accountSid = getEnv("TWILIO_ACCOUNT_SID")!.trim();
  const authToken = getEnv("TWILIO_AUTH_TOKEN")!.trim();
  const from = getEnv("TWILIO_FROM_NUMBER")!.trim();
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const params = new URLSearchParams({ To: to, From: from, Body: body });
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: basicAuth(accountSid, authToken),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: params.toString(),
    });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.ok) {
      const sid = payload && typeof payload === "object" && typeof (payload as { sid?: unknown }).sid === "string"
        ? (payload as { sid: string }).sid
        : undefined;
      return { status: "sent", provider, providerMessageId: sid };
    }
    const code = payload && typeof payload === "object" && (typeof (payload as { code?: unknown }).code === "string" || typeof (payload as { code?: unknown }).code === "number")
      ? String((payload as { code: string | number }).code).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80)
      : `http_${response.status}`;
    return { status: "failed", provider, errorCode: code || `http_${response.status}` };
  } catch {
    return { status: "failed", provider, errorCode: "network_error" };
  }
}
