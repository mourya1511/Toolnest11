const fs = require("fs");

const url = String(process.env.SUPABASE_URL || "").trim();
const publishableKey = String(process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();

const config = {
  url,
  publishableKey,
  configured: /^https:\/\/.+\.supabase\.co\/?$/.test(url) && publishableKey.length > 20
};

fs.writeFileSync(
  "app/supabase-config.json",
  JSON.stringify(config, null, 2) + "\n"
);
