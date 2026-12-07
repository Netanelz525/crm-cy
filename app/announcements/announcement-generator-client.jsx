"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

const BW_PRINT_PLANS = [
  { value: "corner-staple-bw", label: "שחור לבן, A4 הידוק פינה" },
  { value: "duplex-bw", label: "שחור לבן, A4 דו-צדדי" },
  { value: "booklet-bw", label: "שחור לבן, חוברת A3" },
  { value: "single-a4-bw", label: "שחור לבן, A4 צד אחד" },
  { value: "single-a3-bw", label: "שחור לבן, A3 צד אחד" },
  { value: "convert-pdf", label: "המרת קובץ ל-PDF" }
];
const COLOR_PRINT_PLANS = [
  { value: "corner-staple-color", label: "צבע, A4 הידוק פינה" },
  { value: "duplex-color", label: "צבע, A4 דו-צדדי" },
  { value: "booklet-color", label: "צבע, חוברת A3" },
  { value: "single-a4-color", label: "צבע, A4 צד אחד" },
  { value: "single-a3-color", label: "צבע, A3 צד אחד" }
];

const FAVORITES_STORAGE_KEY = "crm-announcement-template-favorites";

function categoryLabel(value) {
  if (value === "letter") return "מכתב";
  if (value === "sources") return "מראה מקומות";
  return "מודעה";
}

function SubmitButton({ outputMode }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="btn btn-primary announcement-submit-wide" disabled={pending}>
      {pending ? "מכין קובץ..." : outputMode === "download" ? "צור והורד PDF" : outputMode === "print" ? "צור ושלח להדפסה" : "צור ושלח במייל"}
    </button>
  );
}

export default function AnnouncementGeneratorClient({ templates, signatures = [], action, initialTemplateId = "", canUseColor = false, sharedText = "" }) {
  const formRef = useRef(null);
  const [sharedField, setSharedField] = useState("");
  const [replaceSharedField, setReplaceSharedField] = useState("");
  const [sharedTextNotice, setSharedTextNotice] = useState("");
  const printPlans = canUseColor ? [...BW_PRINT_PLANS, ...COLOR_PRINT_PLANS] : BW_PRINT_PLANS;
  const initialSelectedId = templates.some((template) => template.id === initialTemplateId)
    ? initialTemplateId
    : templates[0]?.id || "";
  const [selectedId, setSelectedId] = useState(initialSelectedId);
  const [outputMode, setOutputMode] = useState("download");
  const [favoriteIds, setFavoriteIds] = useState([]);

  useEffect(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(FAVORITES_STORAGE_KEY) || "[]");
      if (Array.isArray(parsed)) setFavoriteIds(parsed.filter(Boolean));
    } catch {
      setFavoriteIds([]);
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favoriteIds));
    } catch {
      // Local preference only; ignore browsers that block storage.
    }
  }, [favoriteIds]);

  useEffect(() => {
    if (initialTemplateId && templates.some((template) => template.id === initialTemplateId)) {
      setSelectedId(initialTemplateId);
    }
  }, [initialTemplateId, templates]);

  const favoriteIdSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const favoriteTemplates = useMemo(
    () => templates.filter((template) => favoriteIdSet.has(template.id)),
    [templates, favoriteIdSet]
  );
  const regularTemplates = useMemo(
    () => templates.filter((template) => !favoriteIdSet.has(template.id)),
    [templates, favoriteIdSet]
  );
  const selectedTemplate = useMemo(
    () => templates.find((template) => template.id === selectedId) || templates[0],
    [templates, selectedId]
  );

  function toggleFavorite(templateId) {
    setFavoriteIds((current) => (
      current.includes(templateId)
        ? current.filter((id) => id !== templateId)
        : [...current, templateId]
    ));
  }

  function renderTemplateOption(template) {
    const isFavorite = favoriteIdSet.has(template.id);
    return (
      <div
        key={template.id}
        className={`announcement-template-option${selectedTemplate?.id === template.id ? " active" : ""}`}
      >
        <input
          className="announcement-template-radio"
          type="radio"
          name="templateId"
          value={template.id}
          checked={selectedTemplate?.id === template.id}
          onChange={() => { setSelectedId(template.id); setSharedField(""); }}
        />
        <button type="button" className="announcement-template-select" onClick={() => { setSelectedId(template.id); setSharedField(""); }}>
          <strong>{template.name}</strong>
          <span>{categoryLabel(template.category)}</span>
        </button>
        <button
          type="button"
          className={`announcement-template-favorite${isFavorite ? " active" : ""}`}
          aria-label={isFavorite ? "הסר ממועדפות" : "הוסף למועדפות"}
          title={isFavorite ? "הסר ממועדפות" : "הוסף למועדפות"}
          onClick={() => toggleFavorite(template.id)}
        >
          {isFavorite ? "★" : "☆"}
        </button>
      </div>
    );
  }

  if (!templates.length) {
    return <div className="muted">לא נמצאו תבניות פעילות.</div>;
  }

  return (
    <form ref={formRef} action={action} className="announcement-generator-form" encType="multipart/form-data">
      {sharedText && <section className="card" style={{display:'grid',gap:12}}>
        <label>הטקסט ששיתפתם<textarea readOnly value={sharedText} rows={5}/></label>
        <label>לאיזה שדה בתבנית להכניס את הטקסט?
          <select value={sharedField} onChange={e=>{ setSharedField(e.target.value); setReplaceSharedField(""); setSharedTextNotice(""); }}>
            <option value="">בחרו שדה</option>
            {(selectedTemplate?.fields || []).filter(field=>field.type!=='image').map(field=><option key={field.key} value={field.key}>{field.label}</option>)}
          </select>
        </label>
        <button type="button" className="btn" disabled={!sharedField} onClick={()=>{
          const input = formRef.current?.elements.namedItem(`field:${sharedField}`);
          if (!input || !('value' in input)) return;
          if (input.maxLength > 0 && sharedText.length > input.maxLength) {
            setSharedTextNotice(`השדה מאפשר עד ${input.maxLength} תווים. בחרו שדה אחר או שתפו טקסט קצר יותר.`);
            return;
          }
          const fieldId = `${selectedId}:${sharedField}`;
          if (input.value && replaceSharedField !== fieldId) {
            setReplaceSharedField(fieldId);
            setSharedTextNotice("כבר יש טקסט בשדה. לחצו שוב כדי להחליף אותו.");
            return;
          }
          setReplaceSharedField("");
          setSharedTextNotice("הטקסט הוכנס לשדה שבחרתם.");
          input.value = sharedText;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          input.focus();
        }}>{replaceSharedField === `${selectedId}:${sharedField}` ? "החלף את הטקסט בשדה" : "הכנס את הטקסט לשדה הנבחר"}</button>
        {sharedTextNotice && <p role="status">{sharedTextNotice}</p>}
      </section>}

      <div className="announcement-template-picker">
        <div className="announcement-template-picker-title">
          <strong>תבניות להכנה</strong>
          <span className="muted">סמן כוכב כדי לשמור תבנית מועדפת להכנה מהירה.</span>
        </div>
        {favoriteTemplates.length ? (
          <div className="announcement-template-section favorite-section">
            <div className="announcement-template-section-title">מועדפות</div>
            <div className="announcement-template-section-grid">
              {favoriteTemplates.map(renderTemplateOption)}
            </div>
          </div>
        ) : null}
        {regularTemplates.length || !favoriteTemplates.length ? (
          <div className="announcement-template-section">
            <div className="announcement-template-section-title">{favoriteTemplates.length ? "שאר התבניות" : "כל התבניות"}</div>
            <div className="announcement-template-section-grid">
              {(favoriteTemplates.length ? regularTemplates : templates).map(renderTemplateOption)}
            </div>
          </div>
        ) : null}
      </div>

      <div className="announcement-generator-panel">
        <div>
          <h3>{selectedTemplate?.name}</h3>
          <p className="muted">{selectedTemplate?.generatorName || "תבנית PDF מקומית"} · {categoryLabel(selectedTemplate?.category)}</p>
        </div>

        <label>
          <span>שם רשומה / שם קובץ *</span>
          <input
            name="recordName"
            required
            maxLength={140}
            placeholder="לדוגמה: נציב יום - יז תמוז"
          />
        </label>

        <div className="announcement-fields-grid">
          {(selectedTemplate?.fields || []).map((field) => {
            if (field.type === "image") {
              return (
                <div key={field.key} className="announcement-image-field announcement-field-span">
                  <span>{field.label}{field.required ? " *" : ""}</span>
                  <div className="announcement-image-field-grid">
                    <label>
                      <span className="muted">מקור תמונה</span>
                      <select name={`fieldImageSource:${field.key}`} defaultValue="signature">
                        <option value="signature">מאגר חתימות</option>
                        <option value="manual">קישור חיצוני</option>
                        <option value="upload">קובץ מצורף</option>
                      </select>
                    </label>
                    <label>
                      <span className="muted">חתימה מהמאגר</span>
                      <select name={`fieldSignatureId:${field.key}`} defaultValue="">
                        <option value="">בחר חתימה</option>
                        {signatures.map((signature) => (
                          <option key={signature.id} value={signature.id}>
                            {signature.name} ({signature.width}×{signature.height})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="muted">קישור חיצוני</span>
                      <input name={`fieldImageUrl:${field.key}`} placeholder="https://example.com/signature.png" />
                    </label>
                    <label>
                      <span className="muted">קובץ תמונה</span>
                      <input name={`fieldImageFile:${field.key}`} type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
                    </label>
                    <label>
                      <span className="muted">רוחב</span>
                      <input name={`fieldImageWidth:${field.key}`} type="number" min="1" max="2000" defaultValue="180" />
                    </label>
                    <label>
                      <span className="muted">גובה</span>
                      <input name={`fieldImageHeight:${field.key}`} type="number" min="1" max="2000" defaultValue="70" />
                    </label>
                  </div>
                </div>
              );
            }
            return (
              <label key={field.key} className={field.type === "multiline" ? "announcement-field-span" : ""}>
                <span>{field.label}{field.required ? " *" : ""}</span>
                {field.type === "multiline" ? (
                  <textarea
                    name={`field:${field.key}`}
                    rows={field.maxLength > 1200 ? 8 : 5}
                    maxLength={field.maxLength || undefined}
                    required={Boolean(field.required)}
                  />
                ) : (
                  <input
                    name={`field:${field.key}`}
                    maxLength={field.maxLength || undefined}
                    required={Boolean(field.required)}
                  />
                )}
              </label>
            );
          })}
        </div>

        {selectedTemplate?.docxObjectKey ? (
          <label>
            <span>חתימה בסוף מסמך Word</span>
            <select name="docxSignatureId" defaultValue="">
              <option value="">ללא חתימה</option>
              {signatures.map((signature) => (
                <option key={signature.id} value={signature.id}>{signature.name}</option>
              ))}
            </select>
          </label>
        ) : null}

        <div className="announcement-delivery-mode">
          <label className={outputMode === "download" ? "active" : ""}>
            <input
              type="radio"
              name="outputMode"
              value="download"
              checked={outputMode === "download"}
              onChange={() => setOutputMode("download")}
            />
            <span>
              <strong>הורדה ישירה</strong>
              <small>המחשב יוריד מיד את ה־PDF שנוצר מהתבנית, בלי לשלוח לשרת המקומי.</small>
            </span>
          </label>
          <label className={outputMode === "email" ? "active" : ""}>
            <input
              type="radio"
              name="outputMode"
              value="email"
              checked={outputMode === "email"}
              onChange={() => setOutputMode("email")}
            />
            <span>
              <strong>שליחה במייל בלבד</strong>
              <small>ה־PDF יישלח לתור השרת המקומי, ומשם במייל.</small>
            </span>
          </label>
          <label className={outputMode === "print" ? "active" : ""}>
            <input
              type="radio"
              name="outputMode"
              value="print"
              checked={outputMode === "print"}
              onChange={() => setOutputMode("print")}
            />
            <span>
              <strong>הדפסה</strong>
              <small>בחר רק אם צריך להדפיס פיזית.</small>
            </span>
          </label>
        </div>

        <div className={`announcement-print-options${outputMode === "print" ? "" : " muted-options"}`}>
          <label>
            <span>סוג הדפסה</span>
            <select name="printPlan" defaultValue="corner-staple-bw" disabled={outputMode !== "print"}>
              {printPlans.map((plan) => (
                <option key={plan.value} value={plan.value}>{plan.label}</option>
              ))}
            </select>
          </label>
          <label>
            <span>כמות עותקים</span>
            <input type="number" name="copies" min="1" max="99" defaultValue="1" disabled={outputMode !== "print"} />
          </label>
        </div>

        <SubmitButton outputMode={outputMode} />
      </div>
    </form>
  );
}
