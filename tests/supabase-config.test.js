const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const generator = path.join(__dirname, "..", "scripts", "generate-supabase-config.js");

async function generateConfig(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "toolnest-supabase-config-"));
  fs.mkdirSync(path.join(directory, "app"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const result = spawnSync(process.execPath, [generator], {
    cwd: directory,
    env: {
      ...process.env,
      SUPABASE_URL: "",
      SUPABASE_PUBLISHABLE_KEY: "",
      SUPABASE_SERVICE_ROLE_KEY: "",
      ...overrides
    },
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  return {
    config: JSON.parse(fs.readFileSync(path.join(directory, "app", "supabase-config.json"), "utf8")),
    warning: result.stderr
  };
}

test("generates configured browser settings from Netlify public variables only", async (t) => {
  const serviceRole = "server-only-test-secret";
  const { config, warning } = await generateConfig(t, {
    SUPABASE_URL: "https://example-project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key_long_enough",
    SUPABASE_SERVICE_ROLE_KEY: serviceRole
  });

  assert.equal(config.configured, true);
  assert.equal(config.url, "https://example-project.supabase.co");
  assert.equal(config.publishableKey, "sb_publishable_test_key_long_enough");
  assert.equal(Object.hasOwn(config, "serviceRoleKey"), false);
  assert.equal(JSON.stringify(config).includes(serviceRole), false);
  assert.equal(warning, "");
});

test("does not treat Vite variable names as configured Netlify settings", async (t) => {
  const { config, warning } = await generateConfig(t, {
    VITE_SUPABASE_URL: "https://example-project.supabase.co",
    VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key_long_enough"
  });

  assert.equal(config.configured, false);
  assert.equal(config.url, "");
  assert.equal(config.publishableKey, "");
  assert.match(warning, /SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY/);
});
