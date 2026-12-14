import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

type NotificationPayload = {
  event_type: string;
  subject: string;
  text: string;
  idempotency_key?: string;
};

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Authentication required." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json({ error: "Notification backend is not configured." }, 503);

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const userClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY") || "", {
    global: { headers: { Authorization: authHeader } }
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) return json({ error: "Expired or invalid session." }, 401);

  const body = await req.json() as NotificationPayload;
  if (!body.event_type || !body.subject || !body.text) return json({ error: "Invalid notification payload." }, 400);

  const { data: prefs } = await supabase
    .from("notification_preferences")
    .select("email_notifications,new_device_alerts,ot_notifications,leave_notifications,profile_notifications")
    .eq("user_id", userData.user.id)
    .maybeSingle();
  if (!prefs?.email_notifications) return json({ ok: true, skipped: true });
  if (body.event_type === "new_device_login" && prefs.new_device_alerts !== true) return json({ ok: true, skipped: true });
  if (body.event_type.startsWith("ot_") && prefs.ot_notifications !== true) return json({ ok: true, skipped: true });
  if (body.event_type.startsWith("leave_") && prefs.leave_notifications !== true) return json({ ok: true, skipped: true });
  if ((body.event_type.startsWith("profile_") || body.event_type === "password_changed") && prefs.profile_notifications !== true) return json({ ok: true, skipped: true });

  const resendKey = Deno.env.get("RESEND_API_KEY");
  const sender = Deno.env.get("RESEND_FROM");
  if (!resendKey || !sender) {
    await log("failed", "Email provider is not configured.");
    return json({ error: "Email delivery is not configured." }, 503);
  }

  const idempotencyKey = body.idempotency_key || `${userData.user.id}:${body.event_type}:${crypto.randomUUID()}`;
  const existing = await supabase
    .from("notification_logs")
    .select("id")
    .eq("user_id", userData.user.id)
    .eq("event_type", body.event_type)
    .eq("provider_message_id", idempotencyKey)
    .maybeSingle();
  if (!existing.error && existing.data) return json({ ok: true, duplicate: true });

  const delivery = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({
      from: sender,
      to: [userData.user.email],
      subject: body.subject,
      text: body.text
    })
  });

  if (!delivery.ok) {
    const errorText = await delivery.text();
    await log("failed", `Provider returned ${delivery.status}: ${errorText.slice(0, 500)}`);
    return json({ error: "Email delivery failed.", status: delivery.status }, 502);
  }

  const deliveryResult = await delivery.json();
  await log("sent", "", String(deliveryResult.id || idempotencyKey));
  return json({ ok: true, providerMessageId: deliveryResult.id });

  async function log(status: "sent" | "failed", errorMessage = "", providerMessageId = "") {
    await supabase.from("notification_logs").insert({
      user_id: userData.user.id,
      event_type: body.event_type,
      delivery_channel: "email",
      delivery_status: status,
      provider_message_id: providerMessageId || null,
      error_message: errorMessage || null
    });
  }

  function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  }
});
