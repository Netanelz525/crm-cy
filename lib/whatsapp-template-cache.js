import { createHash } from 'node:crypto';
import { sql, ensureDbFeature } from './db';

const FRESH_MS = 6 * 60 * 60 * 1000;
const STALE_MS = 24 * 60 * 60 * 1000;

export function templateRetrySeconds(headers, data) {
  const seconds = Number(headers?.get?.('retry-after'));
  let minutes = 0;
  try {
    const usage = JSON.parse(headers?.get?.('x-business-use-case-usage') || '{}');
    for (const entries of Object.values(usage)) for (const entry of Array.isArray(entries) ? entries : []) {
      minutes = Math.max(minutes, Number(entry.estimated_time_to_regain_access) || 0);
    }
  } catch { /* Some providers do not forward Meta's usage headers. */ }
  return Math.min(86400, Math.max(60, seconds || 0, minutes * 60, Number(data?.error?.code) === 80008 ? 3600 : 300));
}

// Shared across server instances and deployments. A lease prevents a burst of
// page views or webhooks from simultaneously refreshing the same WABA catalog.
export async function cachedWhatsAppTemplates(accountUrl, load, { manualProbe = false } = {}) {
  await ensureDbFeature('whatsapp-template-cache', '2', async () => {
    await sql`CREATE TABLE IF NOT EXISTS whatsapp_template_catalog_cache (
      account_key TEXT PRIMARY KEY, templates JSONB, fetched_at TIMESTAMPTZ,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_error_code TEXT
    )`;
    await sql`ALTER TABLE whatsapp_template_catalog_cache ADD COLUMN IF NOT EXISTS last_manual_probe_at TIMESTAMPTZ`;
    await sql`ALTER TABLE whatsapp_template_catalog_cache ADD COLUMN IF NOT EXISTS refresh_started_at TIMESTAMPTZ`;
  });
  const key = createHash('sha256').update(accountUrl).digest('hex');
  await sql`INSERT INTO whatsapp_template_catalog_cache(account_key) VALUES(${key}) ON CONFLICT DO NOTHING`;
  const rows = await sql`SELECT templates, fetched_at FROM whatsapp_template_catalog_cache WHERE account_key=${key}`;
  const row = rows[0];
  const age = row?.fetched_at ? Date.now() - new Date(row.fetched_at).getTime() : Infinity;
  const known = Array.isArray(row?.templates) && age < STALE_MS ? row.templates : null;
  if (known && age < FRESH_MS) return known;
  const claim = await sql`UPDATE whatsapp_template_catalog_cache SET next_attempt_at=NOW()+INTERVAL '60 seconds',
      refresh_started_at=NOW(), last_manual_probe_at=CASE WHEN ${manualProbe} THEN NOW() ELSE last_manual_probe_at END
    WHERE account_key=${key} AND (refresh_started_at IS NULL OR refresh_started_at<=NOW()-INTERVAL '60 seconds')
      AND (next_attempt_at<=NOW() OR (${manualProbe} AND (last_manual_probe_at IS NULL OR last_manual_probe_at<=NOW()-INTERVAL '5 minutes')))
    RETURNING account_key`;
  if (!claim.length) {
    if (known) return known;
    const error = new Error('טעינת תבניות WhatsApp מושהית זמנית בעקבות הגבלת הספק. המערכת ממתינה לפני פנייה נוספת; לא נשלחו הודעות.');
    error.providerCode = 'catalog_cooldown';
    throw error;
  }
  try {
    const templates = await load();
    await sql`UPDATE whatsapp_template_catalog_cache SET templates=${JSON.stringify(templates)}::jsonb,
      fetched_at=NOW(), next_attempt_at=NOW()+INTERVAL '6 hours', last_error_code=NULL, refresh_started_at=NULL WHERE account_key=${key}`;
    return templates;
  } catch (error) {
    const seconds = Number(error?.retrySeconds) || 300;
    const code = String(error?.providerCode || 'catalog_error');
    await sql`UPDATE whatsapp_template_catalog_cache SET next_attempt_at=NOW()+(${seconds}*INTERVAL '1 second'),
      last_error_code=${code}, refresh_started_at=NULL WHERE account_key=${key}`;
    if (known) return known;
    throw error;
  }
}
