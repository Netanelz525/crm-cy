import Link from "next/link";
import { redirect } from "next/navigation";
import {
  canAccessPrintFeature,
  getPrintCreditBalance,
  hasUnlimitedPrintCredit,
  listPrintCreditTransactions,
  listPrintJobs,
  listPrintUsageByUser,
  MAX_PRINT_FILE_BYTES,
  PRINT_CREDIT_PACKAGES
} from "../../lib/print-jobs";
import { canUseColorPrint } from "../../lib/print-jobs";
import { requireAuthenticatedUser } from "../../lib/rbac";
import { getStudentById } from "../../lib/twenty";
import PrintCreditPurchaseClient from "./print-credit-purchase-client";
import PrintUploadClient from "./print-upload-client";

function clean(value) {
  return String(value || "").trim();
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
}

function formatSize(bytes) {
  const size = Number(bytes || 0);
  if (!Number.isFinite(size) || size <= 0) return "-";
  if (size < 1024 * 1024) return `${Math.round(size / 102.4) / 10}KB`;
  return `${Math.round((size / 1024 / 1024) * 10) / 10}MB`;
}

function statusLabel(status) {
  switch (clean(status)) {
    case "delivery_unknown":
      return "נדרש בירור בשרת לפני שליחה חוזרת";
    case "completed":
      return "הושלם ונשמר לרישום";
    case "failed":
      return "הבקשה נכשלה — יש לבדוק את פרטי העבודה";
    case "claimed":
      return "נשלח לשרת ההדפסות";
    case "pending":
    default:
      return "עבודה ישנה — ממתינה לבדיקה";
  }
}

function printJobSourceLabel(job) {
  const metadata = job?.sourceMetadata && typeof job.sourceMetadata === "object" ? job.sourceMetadata : {};
  const template = metadata.template && typeof metadata.template === "object" ? metadata.template : null;
  if (clean(job?.sourceType) === "announcement" && template) {
    return `תבנית: ${clean(template.name) || clean(template.templateKey) || "מודעה"}`;
  }
  if (clean(job?.sourceType) === "announcement") return "מודעה";
  return "העלאת קובץ";
}

function phoneText(phone) {
  const callingCode = clean(phone?.primaryPhoneCallingCode);
  const number = clean(phone?.primaryPhoneNumber);
  return [callingCode, number].filter(Boolean).join(" ");
}

function buildInitialPayerDetails(user, student) {
  const studentName = clean(student?.name) || clean(student?.label);
  const studentEmail = clean(student?.email?.primaryEmail);
  const studentPhone = phoneText(student?.phone);
  return {
    fullName: studentName,
    email: studentEmail || clean(user?.email),
    phone: studentPhone,
    identityNumber: clean(student?.tznum).replace(/\D+/g, "")
  };
}

export default async function PrintPage({ searchParams }) {
  const user = await requireAuthenticatedUser();
  if (!canAccessPrintFeature(user)) redirect("/unauthorized");
  const resolvedSearchParams = await searchParams;
  const uploaded = clean(resolvedSearchParams?.uploaded) === "1";
  const creditAdded = clean(resolvedSearchParams?.credit) === "1";
  const error = clean(resolvedSearchParams?.error);
  const isSuperAdmin = Boolean(user.is_super_admin);
  const unlimitedPrintCredit = hasUnlimitedPrintCredit(user);
  const linkedStudentId = clean(user.linked_student_id);
  const [linkedStudent, jobs, usageByUser, creditBalance, creditTransactions] = await Promise.all([
    linkedStudentId ? getStudentById(linkedStudentId).catch(() => null) : Promise.resolve(null),
    isSuperAdmin ? listPrintJobs({ limit: 200 }) : Promise.resolve([]),
    isSuperAdmin ? listPrintUsageByUser({ limit: 30 }) : Promise.resolve([]),
    unlimitedPrintCredit ? Promise.resolve(null) : getPrintCreditBalance(user.clerk_user_id),
    unlimitedPrintCredit ? Promise.resolve([]) : listPrintCreditTransactions(user.clerk_user_id, { limit: 8 })
  ]);
  const initialPayerDetails = buildInitialPayerDetails(user, linkedStudent);
  const pendingJobs = jobs.filter((job) => job.status === "pending").length;
  const claimedJobs = jobs.filter((job) => job.status === "claimed").length;
  const completedJobs = jobs.filter((job) => job.status === "completed").length;
  const totalTrackedPages = user.is_super_admin
    ? usageByUser.reduce((sum, row) => sum + row.totalPrintPages, 0)
    : 0;

  return (
    <>
      <div className="card glass print-hero">
        <div>
          <h1>שליחה להדפסה</h1>
          <p className="muted">
            מעלים מסמך עד {formatSize(MAX_PRINT_FILE_BYTES)}. המסמך נשמר זמנית ב-Neon עד שהשרת המקומי אוסף אותו, שולח אישור במייל ושומר את נתוני ההדפסה לכרטיסיות עתידיות.
          </p>
        </div>
        <div className="quick-actions">
          {user.is_marei_mekomot ? (
            <Link className="quick-action-btn quick-action-outline" href="/announcements">חזרה למראה מקומות</Link>
          ) : !user.is_print_only ? (
            <Link className="quick-action-btn quick-action-outline" href="/neon">חזרה לתלמידים</Link>
          ) : null}
          {isSuperAdmin ? <Link className="quick-action-btn quick-action-outline" href="/admin/api-access">טוקנים לשרת מקומי</Link> : null}
        </div>
      </div>

      {uploaded ? <div className="ok">המסמך התקבל בהצלחה בשירות.</div> : null}
      {creditAdded ? <div className="ok">חבילת ההדפסה נקלטה והקרדיט עודכן.</div> : null}
      {error ? <div className="error">{error}</div> : null}

      <section className="card">
        <div className="summary-row">
          <div>
            <h3 style={{ marginTop: 0 }}>קרדיט הדפסה</h3>
            <p className="muted" style={{ marginBottom: 0 }}>
              {unlimitedPrintCredit
                ? "למשתמש הזה יש הרשאת הדפסה ללא הגבלת קרדיט."
                : "כל משתמש רגיל מתחיל עם 0 דפים וצריך יתרה כדי לשלוח להדפסה."}
            </p>
          </div>
          <span className="meta-chip meta-chip-strong">
            {unlimitedPrintCredit ? "ללא הגבלה" : `${creditBalance || 0} דפים`}
          </span>
        </div>
        {!unlimitedPrintCredit ? (
          <>
            <PrintCreditPurchaseClient packages={PRINT_CREDIT_PACKAGES} initialPayerDetails={initialPayerDetails} />
            {creditTransactions.length ? (
              <div style={{ marginTop: 12 }}>
                <b>תנועות אחרונות</b>
                <div className="print-usage-grid" style={{ marginTop: 8 }}>
                  {creditTransactions.map((tx) => (
                    <div key={tx.id} className="linked-record-card">
                      <div className="linked-record-card-top">
                        <b>{tx.deltaPages > 0 ? `+${tx.deltaPages}` : tx.deltaPages} דפים</b>
                        <span className="linked-record-pill">יתרה: {tx.balanceAfter}</span>
                      </div>
                      <div className="linked-record-meta">{tx.reason === "purchase" ? "רכישת חבילה" : "הדפסה"}</div>
                      <div className="linked-record-meta">{formatDateTime(tx.createdAt)}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </section>

      <section className="print-dashboard-grid">
        <div className="card print-upload-card">
          <h3>מסמך חדש להדפסה</h3>
          <PrintUploadClient
            maxFileBytes={MAX_PRINT_FILE_BYTES}
            creditBalance={creditBalance || 0}
            unlimitedPrintCredit={unlimitedPrintCredit}
            canUseColor={canUseColorPrint(user)}
          />
        </div>

        {isSuperAdmin ? (
          <div className="card print-stats-card">
            <h3>מצב העבודות</h3>
            <div className="print-stat-grid">
              <div><b>{pendingJobs}</b><span>עבודות ישנות</span></div>
              <div><b>{claimedJobs}</b><span>בשליחה</span></div>
              <div><b>{completedJobs}</b><span>הושלמו</span></div>
              <div><b>{totalTrackedPages}</b><span>עמודים רשומים</span></div>
            </div>
          </div>
        ) : null}
      </section>

      {isSuperAdmin ? (
        <section className="card">
          <h3>עבודות הדפסה</h3>
          {!jobs.length ? (
            <p className="muted">אין כרגע מסמכים בתור ההדפסה.</p>
          ) : (
            <div className="desktop-table">
              <table>
                <thead>
                  <tr>
                    <th>קובץ</th>
                    <th>מקור</th>
                    <th>גודל</th>
                    <th>עותקים</th>
                    <th>סוג הדפסה</th>
                    <th>עמודים</th>
                    <th>סה"כ</th>
                    <th>סטטוס</th>
                    <th>מייל אישור</th>
                    <th>נשלח על ידי</th>
                    <th>נוצר</th>
                    <th>עודכן</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr key={job.id}>
                      <td>{job.fileName}</td>
                      <td>
                        {clean(job.sourceType) === "announcement" && job.sourceId ? (
                          <Link href={`/announcements/${job.sourceId}`}>{printJobSourceLabel(job)}</Link>
                        ) : printJobSourceLabel(job)}
                      </td>
                      <td>{formatSize(job.fileSizeBytes)}</td>
                      <td>{job.copies}</td>
                      <td>{job.printPlanLabel}</td>
                      <td>{job.pageCount || "-"}</td>
                      <td>{job.creditPagesCharged || job.printedPageCount || (job.pageCount ? job.pageCount * job.copies : "-")}</td>
                      <td>{statusLabel(job.status)}{job.queueAckError ? <div className="linked-record-meta">{job.queueAckError}</div> : null}{job.sourceMetadata?.directDelivery?.providerJobId ? <div className="linked-record-meta">מזהה בשרת: {job.sourceMetadata.directDelivery.providerJobId}</div> : null}</td>
                      <td>{job.receiptSentAt ? "נשלח" : job.receiptError ? "נכשל" : "-"}</td>
                      <td>{job.uploadedByDisplayName}{job.uploadedByEmail ? ` | ${job.uploadedByEmail}` : ""}</td>
                      <td>{formatDateTime(job.createdAt)}</td>
                      <td>{formatDateTime(job.completedAt || job.claimedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {isSuperAdmin ? (
        <section className="card">
          <h3>ספירת עמודים לפי משתמש</h3>
          {!usageByUser.length ? (
            <p className="muted">עדיין אין נתוני הדפסה לפי משתמש.</p>
          ) : (
            <div className="print-usage-grid">
              {usageByUser.map((row) => (
                <div key={row.uploadedByUserId || row.uploadedByEmail || row.uploadedByDisplayName} className="linked-record-card">
                  <div className="linked-record-card-top">
                    <b>{row.uploadedByDisplayName}</b>
                    <span className="linked-record-pill">{row.totalPrintPages} עמודים</span>
                  </div>
                  <div className="linked-record-meta">{row.uploadedByEmail || "-"}</div>
                  <div className="linked-record-meta">עבודות: {row.jobsCount} | הושלמו: {row.completedJobsCount}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </>
  );
}
