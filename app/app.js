(async function () {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  let supabase = null;
  let config = { configured: false };
  let profile = null;
  let employment = null;
  let otEntries = [];
  let leaveEntries = [];
  let realtime = null;
  let initializationPromise = null;
  let configLoadError = false;

  try {
    const response = await fetch("/app/supabase-config.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Configuration request failed with status ${response.status}.`);
    config = await response.json();
  } catch (_) {
    configLoadError = true;
  }

  if (!config.configured || !window.supabase) {
    $("#configMsg").textContent = configLoadError
      ? "Could not load cloud configuration. Check the Netlify build and try again."
      : "Cloud authentication is not configured. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in Netlify, then redeploy.";
  } else {
    supabase = window.supabase.createClient(config.url, config.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
  }

  let authMode = "login";
  let confirmationPending = false;
  const resendConfirmation = $("#resendConfirmation");
  function updateResendConfirmationVisibility() {
    resendConfirmation.classList.toggle("hidden", !confirmationPending || authMode === "forgot");
  }
  function setAuthMode(mode) {
    authMode = mode;
    document.querySelectorAll("[data-auth-tab]").forEach((button) => button.classList.toggle("active", button.dataset.authTab === mode));
    $("#signupName").classList.toggle("hidden", mode !== "signup");
    $("#confirmField").classList.toggle("hidden", mode !== "signup");
    $("#passwordFields").classList.toggle("hidden", mode === "forgot");
    $("#password").required = mode !== "forgot";
    $("#password").autocomplete = mode === "signup" ? "new-password" : "current-password";
    $("#authSubmit").textContent = mode === "signup" ? "Create account" : mode === "forgot" ? "Send reset link" : "Login";
    if (resendConfirmation) updateResendConfirmationVisibility();
  }
  document.querySelectorAll("[data-auth-tab]").forEach((button) => button.onclick = () => setAuthMode(button.dataset.authTab));
  setAuthMode("login");

  function authMessage(message, success = false) {
    $("#authMsg").textContent = message;
    $("#authMsg").className = success ? "status-success" : "status-error";
  }
  function appMessage(message) {
    $("#connectionStatus").textContent = message;
  }
  function formatError(error) {
    const message = String(error?.message || error || "");
    if (/failed to fetch|network|load failed|dns/i.test(message)) return "Network or server unavailable. Check your connection and retry.";
    if (/invalid login|invalid credentials/i.test(message)) return "Incorrect email or password.";
    if (/email not confirmed/i.test(message)) return "Verify your email address before logging in.";
    if (/confirmation email|email.*smtp|smtp.*email/i.test(message)) return "The confirmation email could not be sent. Check the Supabase project's email/SMTP settings, then retry.";
    if (/already registered|user already exists|duplicate/i.test(message)) return "An account already exists for this email.";
    if (/expired|session/i.test(message)) return "Your session expired. Log in again.";
    if (/row-level|permission|rls|policy/i.test(message)) return "Permission denied. Your account does not have access to this record.";
    if (/rate limit|too many/i.test(message)) return "Too many attempts. Wait briefly and try again.";
    return message || "The request could not be completed.";
  }

  resendConfirmation.addEventListener("click", async () => {
    if (!supabase) return authMessage("Cloud authentication is not configured.");
    const email = $("#email").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return authMessage("Enter a valid email address.");
    resendConfirmation.disabled = true;
    authMessage("Sending confirmation email...");
    try {
      const { error } = await supabase.auth.resend({
        type: "signup",
        email,
        options: { emailRedirectTo: `${location.origin}/app/` }
      });
      if (error) throw error;
      authMessage("If confirmation is still pending, a new link has been sent. Check your inbox and spam folder. If it does not arrive, ask the site administrator to configure Supabase email/SMTP delivery.", true);
    } catch (error) {
      authMessage(formatError(error));
    } finally {
      resendConfirmation.disabled = false;
    }
  });

  $("#authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!supabase) return authMessage("Cloud authentication is not configured.");
    const submit = $("#authSubmit");
    submit.disabled = true;
    authMessage("Please wait...");
    const email = $("#email").value.trim();
    const password = $("#password").value;
    try {
      if (authMode === "signup") {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
        if (password.length < 8) throw new Error("Password must be at least 8 characters.");
        if (password !== $("#confirmPassword").value) throw new Error("Passwords do not match.");
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${location.origin}/app/`,
            data: { full_name: $("#fullNameAuth").value.trim() }
          }
        });
        if (error) throw error;
        confirmationPending = !data.session;
        updateResendConfirmationVisibility();
        authMessage(data.session
          ? "Account created successfully."
          : "Account created, but email confirmation is required before login. Check your inbox and spam folder, or resend below. If no email arrives, the site administrator must configure Supabase Auth email delivery.", true);
        if (data.session) await initializeApp();
      } else if (authMode === "forgot") {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/app/?reset=1` });
        if (error) throw error;
        authMessage("If an eligible account exists for this address, Supabase will send a reset email; otherwise, no email is sent. This message does not reveal whether an account exists.", true);
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        confirmationPending = false;
        updateResendConfirmationVisibility();
        await initializeApp();
      }
    } catch (error) {
      if (/email not confirmed/i.test(String(error?.message || error || ""))) {
        confirmationPending = true;
        updateResendConfirmationVisibility();
      }
      const message = formatError(error);
      if ($("#app").classList.contains("hidden")) authMessage(message);
      else appMessage(message);
    } finally {
      submit.disabled = false;
    }
  });

  document.querySelectorAll("[data-panel]").forEach((button) => button.onclick = () => {
    document.querySelectorAll(".panel").forEach((panel) => panel.classList.remove("active"));
    document.querySelectorAll("[data-panel]").forEach((item) => item.classList.remove("active"));
    $("#" + button.dataset.panel).classList.add("active");
    button.classList.add("active");
    $("#pageTitle").textContent = button.textContent.trim();
  });

  function initializeApp() {
    if (!supabase) return;
    if (!initializationPromise) {
      initializationPromise = (async () => {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!sessionData.session) {
          $("#app").classList.add("hidden");
          $("#auth").classList.remove("hidden");
          return;
        }
        $("#auth").classList.add("hidden");
        $("#app").classList.remove("hidden");
        await registerDevice();
        await loadCloudData();
        await subscribeRealtime();
        if (location.hash === "#account") $('[data-panel="account"]').click();
      })();
    }
    return initializationPromise.finally(() => {
      initializationPromise = null;
    });
  }

  function deviceIdentifier() {
    const key = "toolnest-device-id";
    let id;
    try { id = localStorage.getItem(key); } catch (_) {}
    if (!id) {
      id = (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
      try { localStorage.setItem(key, id); } catch (_) {}
    }
    return id;
  }
  function browserInfo() {
    const ua = navigator.userAgent;
    let browser = "Unknown browser";
    if (/Edg\//.test(ua)) browser = "Microsoft Edge";
    else if (/Chrome\//.test(ua)) browser = "Chrome";
    else if (/Firefox\//.test(ua)) browser = "Firefox";
    else if (/Safari\//.test(ua)) browser = "Safari";
    const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Other";
    return { browser, os, name: `${browser} on ${os}` };
  }

  async function registerDevice() {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData?.user) throw new Error("Your session expired. Log in again.");
    const info = browserInfo();
    const identifier = deviceIdentifier();
    const { data: existing, error: lookupError } = await supabase.from("user_devices").select("id,last_login_at").eq("user_id", userData.user.id).eq("device_identifier", identifier).maybeSingle();
    if (lookupError) throw lookupError;
    const record = {
      user_id: userData.user.id,
      device_identifier: identifier,
      device_name: info.name,
      browser_name: info.browser,
      operating_system: info.os,
      last_seen_at: new Date().toISOString(),
      last_login_at: new Date().toISOString()
    };
    if (existing) {
      const { error } = await supabase.from("user_devices").update(record).eq("id", existing.id);
      if (error) throw error;
    } else {
      record.first_seen_at = new Date().toISOString();
      const { error } = await supabase.from("user_devices").insert(record);
      if (error) throw error;
      await notify("new_device_login", "New login detected on your ToolNest account.", `A new login was detected for ${info.name}. Review registered devices in Account > Devices.`);
    }
  }

  async function loadCloudData() {
    appMessage("Cloud status: loading");
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData?.user) throw new Error(formatError(userError));
    const [profileResult, employmentResult, otResult, leaveResult, devicesResult, prefsResult, activityResult] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", userData.user.id).maybeSingle(),
      supabase.from("employment_settings").select("*").eq("user_id", userData.user.id).maybeSingle(),
      supabase.from("overtime_entries").select("*").eq("user_id", userData.user.id).order("work_date", { ascending: false }),
      supabase.from("leave_entries").select("*").eq("user_id", userData.user.id).order("start_date", { ascending: false }),
      supabase.from("user_devices").select("*").eq("user_id", userData.user.id).order("last_login_at", { ascending: false }),
      supabase.from("notification_preferences").select("*").eq("user_id", userData.user.id).maybeSingle(),
      supabase.from("activity_history").select("*").eq("user_id", userData.user.id).order("created_at", { ascending: false }).limit(20)
    ]);
    for (const result of [profileResult, employmentResult, otResult, leaveResult, devicesResult, prefsResult, activityResult]) {
      if (result.error) throw result.error;
    }
    if (!profileResult.data || !employmentResult.data || !prefsResult.data) {
      throw new Error("Account setup is incomplete. Apply the Supabase migrations, then sign in again.");
    }
    profile = profileResult.data;
    employment = employmentResult.data;
    otEntries = otResult.data || [];
    leaveEntries = leaveResult.data || [];
    fillSettings(profile, employment);
    fillPreferences(prefsResult.data);
    renderOt();
    renderLeaves();
    renderDevices(devicesResult.data || []);
    renderActivity(activityResult.data || []);
    renderDashboard();
    appMessage("Cloud status: connected");
  }

  function currencyAmount(value) {
    return `${employment?.currency || "INR"} ${Number(value || 0).toFixed(2)}`;
  }
  function fillSettings(profileData, employmentData) {
    $("#fullName").value = profileData.full_name || "";
    $("#timezone").value = profileData.timezone || "Asia/Kolkata";
    $("#currency").value = employmentData.currency || profileData.currency || "INR";
    $("#companyName").value = employmentData.company_name || "";
    $("#salary").value = employmentData.monthly_salary || 0;
    $("#workingDays").value = employmentData.monthly_working_days || 26;
    $("#workingHours").value = employmentData.daily_working_hours || 9;
    $("#otMultiplier").value = employmentData.overtime_multiplier || 1;
    $("#leaveEntitlement").value = employmentData.paid_leave_entitlement || 0;
  }
  function fillPreferences(preferences) {
    $("#emailNotifications").checked = preferences?.email_notifications !== false;
    $("#deviceAlerts").checked = preferences?.new_device_alerts === true;
    $("#otAlerts").checked = preferences?.ot_notifications !== false;
    $("#leaveAlerts").checked = preferences?.leave_notifications !== false;
    $("#profileAlerts").checked = preferences?.profile_notifications !== false;
    $("#smsPhone").value = preferences?.phone_number || "";
  }
  function renderDashboard() {
    const otHours = otEntries.reduce((sum, entry) => sum + Number(entry.overtime_hours || 0), 0);
    const otAmount = otEntries.reduce((sum, entry) => sum + Number(entry.overtime_amount || 0), 0);
    const paidLeave = leaveEntries.filter((entry) => entry.paid_or_unpaid === "paid").reduce((sum, entry) => sum + Number(entry.total_days || 0), 0);
    const balance = Math.max(0, Number(employment.paid_leave_entitlement || 0) - paidLeave);
    $("#summaryCards").innerHTML = [
      ["Name", profile.full_name || "Not set"], ["Company", employment.company_name || "Not set"],
      ["Monthly salary", currencyAmount(employment.monthly_salary)], ["OT hours", `${otHours.toFixed(2)} h`],
      ["OT earnings", currencyAmount(otAmount)], ["Leave balance", `${balance.toFixed(1)} day(s)`]
    ].map((item) => `<div class="card"><span>${item[0]}</span><b>${escapeHtml(item[1])}</b></div>`).join("");
  }
  function renderOt() {
    $("#otTable").innerHTML = otEntries.map((entry) => `<tr><td>${escapeHtml(entry.work_date)}</td><td>${Number(entry.overtime_hours).toFixed(2)}</td><td>${currencyAmount(entry.overtime_amount)}</td><td>${escapeHtml(entry.description)}</td><td><button class="btn" data-edit-ot="${entry.id}">Edit</button> <button class="btn danger" data-delete-ot="${entry.id}">Delete</button></td></tr>`).join("");
    const hours = otEntries.reduce((sum, entry) => sum + Number(entry.overtime_hours || 0), 0);
    const amount = otEntries.reduce((sum, entry) => sum + Number(entry.overtime_amount || 0), 0);
    const salary = Number(employment.monthly_salary || 0);
    const days = Number(employment.monthly_working_days || 26);
    const workingHours = Number(employment.daily_working_hours || 9);
    const hourly = days > 0 && workingHours > 0 ? salary / days / workingHours : 0;
    $("#otSummary").innerHTML = `<strong>Hourly rate:</strong> ${currencyAmount(hourly)}<br><strong>Total OT hours:</strong> ${hours.toFixed(2)} h<br><strong>OT earnings:</strong> ${currencyAmount(amount)}<br><strong>Estimated monthly total:</strong> ${currencyAmount(salary + amount)}<p class="note">Based on the configured salary, working days, daily hours and OT multiplier.</p>`;
  }
  function renderLeaves() {
    $("#leaveTable").innerHTML = leaveEntries.map((entry) => `<tr><td>${escapeHtml(entry.start_date)}${entry.end_date !== entry.start_date ? ` to ${escapeHtml(entry.end_date)}` : ""}</td><td>${escapeHtml(entry.leave_type)}</td><td>${Number(entry.total_days).toFixed(1)}</td><td>${escapeHtml(entry.status)}</td><td><button class="btn" data-edit-leave="${entry.id}">Edit</button> <button class="btn danger" data-delete-leave="${entry.id}">Delete</button></td></tr>`).join("");
    const paid = leaveEntries.filter((entry) => entry.paid_or_unpaid === "paid").reduce((sum, entry) => sum + Number(entry.total_days || 0), 0);
    const unpaid = leaveEntries.filter((entry) => entry.paid_or_unpaid === "unpaid").reduce((sum, entry) => sum + Number(entry.total_days || 0), 0);
    const entitlement = Number(employment.paid_leave_entitlement || 0);
    $("#leaveSummary").innerHTML = `<strong>Paid days used:</strong> ${paid.toFixed(1)}<br><strong>Unpaid days:</strong> ${unpaid.toFixed(1)}<br><strong>Remaining configured entitlement:</strong> ${Math.max(0, entitlement - paid).toFixed(1)} day(s)`;
  }
  function renderDevices(devices) {
    $("#deviceTable").innerHTML = devices.map((device) => `<tr><td>${escapeHtml(device.device_name)}</td><td>${escapeHtml(device.browser_name)}</td><td>${escapeHtml(device.operating_system)}</td><td>${escapeHtml(new Date(device.last_login_at).toLocaleString())}</td><td><button class="btn danger" data-remove-device="${device.id}">Remove</button></td></tr>`).join("");
  }
  function renderActivity(activity) {
    $("#activityTable").innerHTML = activity.map((item) => `<tr><td>${escapeHtml(new Date(item.created_at).toLocaleString())}</td><td>${escapeHtml(item.event_type)}</td><td>${escapeHtml(item.description)}</td></tr>`).join("");
  }
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[character]));
  }
  async function activity(eventType, description, recordId = null) {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) return;
    await supabase.from("activity_history").insert({ user_id: userData.user.id, event_type: eventType, description, record_id: recordId });
  }
  async function notify(eventType, subject, text) {
    try {
      await supabase.functions.invoke("send-notification", { body: { event_type: eventType, subject, text, idempotency_key: `${eventType}:${crypto.randomUUID()}` } });
    } catch (_) {}
  }

  $("#saveSettings").onclick = async () => {
    const submit = $("#saveSettings");
    submit.disabled = true;
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      const userId = userData.user.id;
      const profileUpdate = { full_name: $("#fullName").value.trim(), timezone: $("#timezone").value.trim(), currency: $("#currency").value.trim() || "INR" };
      const employmentUpdate = {
        company_name: $("#companyName").value.trim(),
        monthly_salary: Number($("#salary").value),
        monthly_working_days: Number($("#workingDays").value),
        daily_working_hours: Number($("#workingHours").value),
        overtime_multiplier: Number($("#otMultiplier").value),
        paid_leave_entitlement: Number($("#leaveEntitlement").value),
        currency: $("#currency").value.trim() || "INR"
      };
      if (employmentUpdate.monthly_salary < 0 || employmentUpdate.monthly_working_days <= 0 || employmentUpdate.daily_working_hours <= 0) throw new Error("Enter valid salary and employment values.");
      const profileResult = await supabase.from("profiles").update(profileUpdate).eq("id", userId);
      if (profileResult.error) throw profileResult.error;
      const employmentResult = await supabase.from("employment_settings").update(employmentUpdate).eq("user_id", userId);
      if (employmentResult.error) throw employmentResult.error;
      await activity("employment_settings_changed", "Employment settings updated.");
      await notify("profile_changed", "Your ToolNest profile was updated.", "Salary, company or employment settings were updated.");
      await loadCloudData();
      appMessage("Cloud status: settings saved");
    } catch (error) {
      alert(formatError(error));
    } finally {
      submit.disabled = false;
    }
  };

  $("#addOt").onclick = async () => {
    const submit = $("#addOt");
    submit.disabled = true;
    try {
      const workDate = $("#otDate").value;
      let hours = Number($("#otHours").value);
      if ($("#otStart").value && $("#otEnd").value) {
        const [sh, sm] = $("#otStart").value.split(":").map(Number);
        const [eh, em] = $("#otEnd").value.split(":").map(Number);
        hours = (eh * 60 + em - sh * 60 - sm) / 60;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || !Number.isFinite(hours) || hours <= 0 || hours > 24) throw new Error("Enter a valid work date and positive OT hours.");
      const hourly = Number(employment.monthly_salary || 0) / Number(employment.monthly_working_days || 26) / Number(employment.daily_working_hours || 9);
      const amount = hourly * hours * Number(employment.overtime_multiplier || 1);
      const { data: userData } = await supabase.auth.getUser();
      const { data, error } = await supabase.from("overtime_entries").insert({
        user_id: userData.user.id, work_date: workDate, start_time: $("#otStart").value || null, end_time: $("#otEnd").value || null,
        overtime_hours: hours, overtime_amount: amount, description: $("#otDesc").value.trim()
      }).select().single();
      if (error) throw error;
      await activity("ot_created", `Overtime created for ${workDate}: ${hours.toFixed(2)} hours.`, data.id);
      await notify("ot_created", "Overtime entry added.", `Work date: ${workDate}\nOT hours: ${hours.toFixed(2)}\nEstimated amount: ${currencyAmount(amount)}`);
      $("#otHours").value = "";
      $("#otDesc").value = "";
      await loadCloudData();
    } catch (error) {
      alert(formatError(error));
    } finally {
      submit.disabled = false;
    }
  };

  document.addEventListener("click", async (event) => {
    const otEdit = event.target.closest("[data-edit-ot]");
    if (otEdit) {
      const entry = otEntries.find((item) => item.id === otEdit.dataset.editOt);
      if (!entry) return;
      const workDate = prompt("Work date (YYYY-MM-DD):", entry.work_date);
      const hoursText = prompt("Overtime hours:", String(entry.overtime_hours));
      const description = prompt("Description:", entry.description || "");
      if (!workDate || !hoursText) return;
      const hours = Number(hoursText);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || !Number.isFinite(hours) || hours <= 0 || hours > 24) return alert("Enter a valid date and OT hours.");
      const hourly = Number(employment.monthly_salary || 0) / Number(employment.monthly_working_days || 26) / Number(employment.daily_working_hours || 9);
      const amount = hourly * hours * Number(employment.overtime_multiplier || 1);
      const { error } = await supabase.from("overtime_entries").update({ work_date: workDate, overtime_hours: hours, overtime_amount: amount, description: String(description || "").trim() }).eq("id", entry.id);
      if (error) return alert(formatError(error));
      await activity("ot_updated", `Overtime updated from ${entry.work_date} / ${Number(entry.overtime_hours).toFixed(2)} hours to ${workDate} / ${hours.toFixed(2)} hours.`, entry.id);
      await notify("ot_updated", "Overtime entry updated.", `Previous date: ${entry.work_date}\nPrevious hours: ${Number(entry.overtime_hours).toFixed(2)}\nUpdated date: ${workDate}\nUpdated hours: ${hours.toFixed(2)}\nEstimated amount: ${currencyAmount(amount)}`);
      await loadCloudData();
    }
    const otButton = event.target.closest("[data-delete-ot]");
    if (otButton && confirm("Delete this overtime record?")) {
      const id = otButton.dataset.deleteOt;
      const entry = otEntries.find((item) => item.id === id);
      const { error } = await supabase.from("overtime_entries").delete().eq("id", id);
      if (error) return alert(formatError(error));
      await notify("ot_deleted", "Overtime entry deleted.", `Work date: ${entry?.work_date || "unknown"}\nDeleted hours: ${Number(entry?.overtime_hours || 0).toFixed(2)}`);
      await loadCloudData();
    }
    const leaveEdit = event.target.closest("[data-edit-leave]");
    if (leaveEdit) {
      const entry = leaveEntries.find((item) => item.id === leaveEdit.dataset.editLeave);
      if (!entry) return;
      const start = prompt("Leave start date (YYYY-MM-DD):", entry.start_date);
      const end = prompt("Leave end date (YYYY-MM-DD):", entry.end_date);
      if (!start || !end || end < start) return alert("Enter a valid leave date range.");
      const totalDays = ((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86400000) + 1;
      const reason = prompt("Reason:", entry.reason || "");
      const { error } = await supabase.from("leave_entries").update({ start_date: start, end_date: end, total_days: totalDays, reason: String(reason || "").trim() }).eq("id", entry.id);
      if (error) return alert(formatError(error));
      await activity("leave_updated", `Leave updated from ${entry.start_date} to ${entry.end_date}, now ${start} to ${end}.`, entry.id);
      await notify("leave_updated", "Leave entry updated.", `Previous dates: ${entry.start_date} to ${entry.end_date}\nUpdated dates: ${start} to ${end}\nDays: ${totalDays.toFixed(1)}`);
      await loadCloudData();
    }
    const leaveButton = event.target.closest("[data-delete-leave]");
    if (leaveButton && confirm("Delete this leave record?")) {
      const id = leaveButton.dataset.deleteLeave;
      const entry = leaveEntries.find((item) => item.id === id);
      const { error } = await supabase.from("leave_entries").delete().eq("id", id);
      if (error) return alert(formatError(error));
      await notify("leave_deleted", "Leave entry deleted.", `Leave type: ${entry?.leave_type || "unknown"}\nDates: ${entry?.start_date || ""} to ${entry?.end_date || ""}`);
      await loadCloudData();
    }
    const deviceButton = event.target.closest("[data-remove-device]");
    if (deviceButton) {
      const { error } = await supabase.from("user_devices").delete().eq("id", deviceButton.dataset.removeDevice);
      if (error) alert(formatError(error)); else await loadCloudData();
    }
  });

  $("#addLeave").onclick = async () => {
    const submit = $("#addLeave");
    submit.disabled = true;
    try {
      const start = $("#leaveStart").value;
      const end = $("#leaveEnd").value;
      if (!start || !end || end < start) throw new Error("Enter a valid leave date range.");
      const startDate = new Date(`${start}T00:00:00Z`);
      const endDate = new Date(`${end}T00:00:00Z`);
      const totalDays = ((endDate - startDate) / 86400000) + 1;
      const { data: userData } = await supabase.auth.getUser();
      const { data, error } = await supabase.from("leave_entries").insert({
        user_id: userData.user.id, leave_type: $("#leaveType").value, start_date: start, end_date: end,
        total_days: totalDays, paid_or_unpaid: $("#leavePaid").value, reason: $("#leaveReason").value.trim()
      }).select().single();
      if (error) throw error;
      await activity("leave_created", `Leave created: ${totalDays.toFixed(1)} day(s).`, data.id);
      await notify("leave_created", "Leave entry added.", `Leave type: ${$("#leaveType").value}\nDates: ${start} to ${end}\nDays: ${totalDays.toFixed(1)}`);
      $("#leaveReason").value = "";
      await loadCloudData();
    } catch (error) {
      alert(formatError(error));
    } finally {
      submit.disabled = false;
    }
  };

  $("#saveNotifications").onclick = async () => {
    try {
      const { data: userData } = await supabase.auth.getUser();
      const { error } = await supabase.from("notification_preferences").upsert({
        user_id: userData.user.id,
        email_notifications: $("#emailNotifications").checked,
        new_device_alerts: $("#deviceAlerts").checked,
        ot_notifications: $("#otAlerts").checked,
        leave_notifications: $("#leaveAlerts").checked,
        profile_notifications: $("#profileAlerts").checked,
        sms_notifications: false,
        phone_number: null
      });
      if (error) throw error;
      appMessage("Cloud status: preferences saved");
    } catch (error) {
      alert(formatError(error));
    }
  };

  $("#changePassword").onclick = async () => {
    const password = $("#newPassword").value;
    if (password.length < 8) return alert("Password must be at least 8 characters.");
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return alert(formatError(error));
    $("#newPassword").value = "";
    await activity("password_changed", "Password changed successfully.");
    await notify("password_changed", "Your ToolNest password was changed.", "A password change was completed. If you did not perform this action, reset your password and review registered devices.");
    alert("Password changed.");
  };
  $("#changeEmail").onclick = async () => {
    const email = $("#newEmail").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return alert("Enter a valid email address.");
    const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: `${location.origin}/app/` });
    if (error) return alert(formatError(error));
    await activity("email_change_requested", "Email change verification requested.");
    alert("Check both email addresses for confirmation where required.");
  };
  $("#revokeSessions").onclick = async () => {
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) alert(formatError(error)); else alert("Other sessions were signed out.");
  };
  $("#logout").onclick = async () => {
    try {
      if (realtime) await supabase.removeChannel(realtime);
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } catch (error) {
      alert(formatError(error));
    }
  };
  $("#exportData").onclick = async () => {
    try {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user.id;
      const [profileData, employmentData, otData, leaveData, activityData] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", userId),
        supabase.from("employment_settings").select("*").eq("user_id", userId),
        supabase.from("overtime_entries").select("*").eq("user_id", userId),
        supabase.from("leave_entries").select("*").eq("user_id", userId),
        supabase.from("activity_history").select("*").eq("user_id", userId)
      ]);
      const payload = { exportedAt: new Date().toISOString(), profile: profileData.data, employment: employmentData.data, overtime: otData.data, leave: leaveData.data, activity: activityData.data };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "toolnest-account-data.json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      alert(formatError(error));
    }
  };
  $("#deleteAccount").onclick = async () => {
    if (!confirm("Permanently delete this account and all cloud records?")) return;
    const password = prompt("For safety, enter your current password to confirm:");
    if (!password) return;
    const { data: userData } = await supabase.auth.getUser();
    const email = userData?.user?.email;
    if (!email) return alert("Could not verify the current account.");
    const { error: verifyError } = await supabase.auth.signInWithPassword({ email, password });
    if (verifyError) return alert("The password confirmation was incorrect.");
    const { error } = await supabase.functions.invoke("delete-account");
    if (error) return alert(formatError(error));
    location.reload();
  };

  async function subscribeRealtime() {
    if (!supabase || realtime) return;
    const { data: userData, error } = await supabase.auth.getUser();
    if (error) throw error;
    if (!userData?.user) throw new Error("Your session expired. Log in again.");
    const userId = userData.user.id;
    const channel = supabase.channel(`toolnest-account-sync-${userId}`);
    const subscriptions = [
      ["profiles", "id", ["INSERT", "UPDATE"]],
      ["employment_settings", "user_id", ["INSERT", "UPDATE"]],
      ["overtime_entries", "user_id", ["INSERT", "UPDATE"]],
      ["leave_entries", "user_id", ["INSERT", "UPDATE"]],
      ["user_devices", "user_id", ["INSERT", "UPDATE"]],
      ["notification_preferences", "user_id", ["INSERT", "UPDATE"]],
      ["activity_history", "user_id", ["INSERT"]]
    ];
    for (const [table, column, events] of subscriptions) {
      for (const event of events) {
        channel.on("postgres_changes", {
          event,
          schema: "public",
          table,
          filter: `${column}=eq.${userId}`
        }, () => loadCloudData().catch((loadError) => appMessage(formatError(loadError))));
      }
    }
    realtime = channel.subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        appMessage("Cloud live sync is unavailable. Refresh to retry.");
      }
    });
  }

  if (supabase) {
    supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION" || event === "PASSWORD_RECOVERY") {
        setTimeout(() => {
          initializeApp().then(() => {
            if (event === "PASSWORD_RECOVERY" && !$("#app").classList.contains("hidden")) {
              $('[data-panel="account"]').click();
              appMessage("Recovery link verified. Set your new password in Account.");
            }
          }).catch((error) => {
            if ($("#app").classList.contains("hidden")) authMessage(formatError(error));
            else appMessage(formatError(error));
          });
        }, 0);
      }
      if (event === "SIGNED_OUT") {
        if (realtime) supabase.removeChannel(realtime);
        realtime = null;
        $("#app").classList.add("hidden");
        $("#auth").classList.remove("hidden");
      }
    });
  }

  const url = new URL(location.href);
  if (url.searchParams.get("reset") === "1" && supabase) {
    authMessage("Enter a new password using the Change password section after signing in.");
  }
})();
