// Sends a sign-in link, but only to emails on the invite list (public.members).
// This is what keeps the site invite-only: the website never calls Supabase sign-up directly.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const { email, redirectTo } = await req.json().catch(() => ({}));
  const addr = String(email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) return json({ error: "Invalid email" }, 400);

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: member } = await admin.from("members").select("email").eq("email", addr).maybeSingle();
  if (!member) return json({ error: "not_invited" }, 403);

  const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
  const { error } = await anon.auth.signInWithOtp({ email: addr, options: { shouldCreateUser: true, emailRedirectTo: redirectTo } });
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true });
});
