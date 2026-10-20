import { createClient } from "@supabase/supabase-js";

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);
export const supabase = supabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null;

let appUnlockToken = "";

export function setAppUnlockToken(token) {
  appUnlockToken = typeof token === "string" ? token : "";
}

export function clearAppUnlockToken() {
  appUnlockToken = "";
}

export function appUnlockHeaders() {
  return appUnlockToken ? { "x-zenom-app-lock": appUnlockToken } : {};
}

export function configurationMessage() {
  return "Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.local; no case or evidence is stored in this browser-only state.";
}
