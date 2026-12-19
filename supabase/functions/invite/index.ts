// Owner-only invite / remove. Called from the website's Access screen.
// The caller must be signed in and have role 'owner' in public.members.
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
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user?.email) return json({ error: "Not signed in" }, 401);
  const { data: me } = await admin.from("members").select("role").ilike("email", user.email).maybeSingle();
  if (me?.role !== "owner") return json({ error: "Only the owner can manage access" }, 403);

  const { action, email, redirectTo } = await req.json();
  const addr = String(email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) return json({ error: "Invalid email" }, 400);

  if (action === "invite") {
    const { error: e1 } = await admin.from("members").upsert({ email: addr, role: "member" }, { onConflict: "email", ignoreDuplicates: true });
    if (e1) return json({ error: e1.message }, 500);
    // Email them a sign-in link right away (creates their login on first use).
    const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
    const { error: e2 } = await anon.auth.signInWithOtp({ email: addr, options: { shouldCreateUser: true, emailRedirectTo: redirectTo } });
    if (e2) return json({ error: "Added, but the email could not be sent: " + e2.message }, 500);
    return json({ ok: true });
  }
  if (action === "remove") {
    const { data: row } = await admin.from("members").select("role").eq("email", addr).maybeSingle();
    if (row?.role === "owner") return json({ error: "Cannot remove the owner" }, 400);
    await admin.from("members").delete().eq("email", addr);
    await admin.from("votes").delete().eq("user_email", addr);
    // Delete their login too, so the session ends everywhere.
    const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
    const u = list?.users.find((x) => x.email?.toLowerCase() === addr);
    if (u) await admin.auth.admin.deleteUser(u.id);
    return json({ ok: true });
  }
  return json({ error: "Unknown action" }, 400);
});
