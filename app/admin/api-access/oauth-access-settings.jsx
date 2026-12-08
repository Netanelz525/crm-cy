import { redirect } from "next/navigation";
import { oauthAccessSettings, saveOAuthAccessSettings } from "../../../lib/oauth-access-settings";
import { parseOAuthAccessSettings } from "../../../lib/oauth-access-policy.mjs";
import { requireSuperAdmin } from "../../../lib/rbac";

async function save(form) {
  "use server";
  await requireSuperAdmin();
  const value = String(form.get("clients") || "");
  let clients;
  try {
    if (value.length > 50000) throw new Error("Value too long");
    clients = parseOAuthAccessSettings(value);
  } catch {
    redirect("/admin/api-access?oauth=invalid#oauth-access");
  }
  try {
    await saveOAuthAccessSettings(clients);
  } catch {
    redirect("/admin/api-access?oauth=error#oauth-access");
  }
  redirect("/admin/api-access?oauth=saved#oauth-access");
}

export default async function OAuthAccessSettings({ status }) {
  const raw = await oauthAccessSettings().catch(() => null);
  let display = raw;
  try { display = JSON.stringify(JSON.parse(raw), null, 2); } catch {}
  return <section className="card" id="oauth-access">
    <h2>חיבורי OAuth למערכות חיצוניות</h2>
    <p>לכל מזהה לקוח ב־Clerk, הגדירו את המוסדות המותרים. אפשר לאשר העברת כיתה לשיוך לקבוצות ושם מאומת לקביעת שם המכשיר.</p>
    {status === "saved" && <p role="status">הגדרות OAuth נשמרו.</p>}
    {status === "invalid" && <p role="alert">בדקו שמבנה ההגדרה תקין ושכל מזהה מופיע פעם אחת.</p>}
    {status === "error" && <p role="alert">שמירת ההגדרות נכשלה.</p>}
    {raw == null ? <p role="alert">לא ניתן לטעון את חיבורי OAuth.</p> : <form action={save}>
      <label htmlFor="oauth-clients">לקוחות מורשים</label>
      <textarea id="oauth-clients" name="clients" rows={7} dir="ltr" spellCheck={false}
        defaultValue={display} aria-describedby="oauth-clients-example" required />
      <p id="oauth-clients-example"><code dir="ltr">{'[{"clientId":"CLIENT_ID","institutions":["CY"],"includeClass":true,"includeName":true}]'}</code></p>
      <button className="btn primary">שמירת הרשאות OAuth</button>
    </form>}
  </section>;
}
