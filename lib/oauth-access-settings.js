import { ensureDbFeature, sql } from "./db";

function ensureSettings() {
  return ensureDbFeature("oauth-access-settings", "1", () => sql`
    CREATE TABLE IF NOT EXISTS crm_oauth_access_settings (
      id integer PRIMARY KEY CHECK (id = 1),
      clients jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function oauthAccessSettings() {
  await ensureSettings();
  const [saved] = await sql`SELECT clients FROM crm_oauth_access_settings WHERE id = 1`;
  return saved ? JSON.stringify(saved.clients) : process.env.CRM_OAUTH_ACCESS_CLIENTS || "[]";
}

export async function saveOAuthAccessSettings(clients) {
  await ensureSettings();
  await sql`INSERT INTO crm_oauth_access_settings (id, clients) VALUES (1, ${JSON.stringify(clients)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET clients = EXCLUDED.clients, updated_at = now()`;
}
