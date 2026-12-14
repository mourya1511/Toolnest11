const fs = require("fs");

const url = String(process.env.SUPABASE_URL || "").trim();
const publishableKey = String(process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
const configured = /^https:\/\/.+\.supabase\.co\/?$/.test(url) && publishableKey.length > 20;

const config = {
  url,
  publishableKey,
  configured
};

fs.writeFileSync(
  "app/supabase-config.json",
  JSON.stringify(config, null, 2) + "\n"
);

if (!configured) {
  console.warn("Supabase browser config is disabled: set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY for the Netlify build context.");
}
