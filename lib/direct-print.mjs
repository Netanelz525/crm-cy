const DEFAULT_PRINT_URL = 'https://unifi.kfilter.net/booklet-printer/api/print';
const PLANS = new Set(['booklet', 'duplex', 'corner-staple', 'single-a4', 'single-a3']);
export function directPrintPlan(plan) {
  const value = String(plan || '').replace(/-bw$/, '');
  if (!PLANS.has(value.replace(/-color$/, ''))) throw new Error('Unsupported direct print plan');
  return value;
}
export async function submitDirectPrint({ buffer, fileName, contentType, printPlan, copies, jobId }, { env = process.env, fetchImpl = fetch } = {}) {
  const key = String(env.BOOKLET_PRINTER_API_KEY || '').trim();
  if (!key) throw new Error('חסר מפתח שירות ההמרה BOOKLET_PRINTER_API_KEY.');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), fileName);
  form.append('print_plan', directPrintPlan(printPlan));
  form.append('copies', String(copies));
  form.append('job_id', `crm-${jobId}`);
  let response;
  try {
    response = await fetchImpl(env.BOOKLET_PRINTER_PRINT_URL || DEFAULT_PRINT_URL, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      body: form, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60000)
    });
    if (!response.ok && response.status >= 400 && response.status < 500) {
      const details = await response.json().catch(() => ({}));
      const reason = typeof details.error === 'string' ? details.error.replace(/Bearer\s+[^\s]+/gi, 'Bearer [redacted]').slice(0, 400) : '';
      const error = new Error(`שרת ההדפסות דחה את הבקשה (${response.status})${reason ? `: ${reason}` : '.'}`);
      error.rejected = true;
      throw error;
    }
    const payload = await response.json();
    const providerJobId = payload.job_id ?? payload.jobId ?? payload.id ?? payload.job?.id;
    if (!response.ok || payload.ok === false || payload.success === false || !providerJobId || ['failed', 'error', 'rejected'].includes(payload.status)) {
      throw new Error('Print server did not return a confirmed acceptance');
    }
    return { providerJobId: String(providerJobId), status: String(payload.status || 'accepted'), pageCount: Number(payload.page_count ?? payload.pages ?? payload.pageCount) || null, acceptedAt: new Date().toISOString() };
  } catch (cause) {
    if (cause.rejected) throw cause;
    const error = new Error('לא התקבל אישור ברור משרת ההדפסות. ייתכן שהקובץ התקבל; אין לשלוח שוב לפני בדיקה בשרת.');
    error.deliveryUnknown = true;
    throw error;
  }
}
