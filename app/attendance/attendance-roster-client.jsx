"use client";

import Link from "next/link";
import { attendanceSessionVersionChanged, mergeAttendanceLiveState, mergeAttendanceRows } from "../../lib/attendance-roster-sync.mjs";
import { startVisiblePolling } from "../../lib/visible-polling.js";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { saveAttendanceRecordAction } from "./actions";
import StudentQuickEmailForm from "../student-quick-email-form";

const POLL_INTERVAL_MS = 30000;
const EXIT_HIGHLIGHT_MS = 1800;
const FLASH_HIGHLIGHT_MS = 2200;

function clean(value) {
  return String(value || "").trim();
}

function normalizeDigits(value) {
  return clean(value).replace(/[^\d]/g, "");
}

function phoneText(phoneObj) {
  if (!phoneObj?.primaryPhoneNumber) return "";
  return [clean(phoneObj.primaryPhoneCallingCode), clean(phoneObj.primaryPhoneNumber)].filter(Boolean).join(" ");
}

function emailText(emailObj) {
  if (typeof emailObj === "string") return clean(emailObj);
  return clean(emailObj?.primaryEmail || emailObj?.email);
}

function phoneHref(phoneObj) {
  const number = normalizeDigits(phoneObj?.primaryPhoneNumber);
  if (!number) return "";
  const calling = clean(phoneObj?.primaryPhoneCallingCode).replace(/[^\d+]/g, "");
  const prefix = calling || "+";
  return `tel:${prefix}${number}`.replace(/\s+/g, "");
}

function whatsappHref(phoneObj) {
  const number = normalizeDigits(phoneObj?.primaryPhoneNumber);
  if (!number) return "";
  const calling = clean(phoneObj?.primaryPhoneCallingCode).replace(/[^\d]/g, "");
  const fullNumber = `${calling}${number}`.replace(/^0+/, "").replace(/[^\d]/g, "");
  return fullNumber ? `https://wa.me/${fullNumber}` : "";
}

function StudentNameLink({ student }) {
  const studentId = clean(student?.id);
  if (!studentId) return <div className="attendance-student-name">{student?.label || "-"}</div>;
  return (
    <Link className="attendance-student-name attendance-student-link" href={`/neon/students/${studentId}`}>
      {student?.label || "-"}
    </Link>
  );
}

function hasPhone(phoneObj) {
  return Boolean(normalizeDigits(phoneObj?.primaryPhoneNumber));
}

function hasEmail(emailObj) {
  return Boolean(emailText(emailObj));
}

function storageKey(sessionId) {
  return `attendance-roster-state:${clean(sessionId)}`;
}

function buildLiveStats(rows, statusOptions) {
  const counts = Object.fromEntries((statusOptions || []).map(([value]) => [value, 0]));
  for (const row of rows || []) {
    const status = clean(row?.status).toLowerCase();
    if (counts[status] !== undefined) counts[status] += 1;
  }
  return {
    totalStudents: Array.isArray(rows) ? rows.length : 0,
    counts
  };
}

function rowMatchesFilters(row, selectedFilters, query, contactFilter = "all") {
  const normalizedQuery = clean(query).toLowerCase();
  const matchesStatus = !selectedFilters.length
    || selectedFilters.includes(String(row?.status || "").trim().toLowerCase());
  if (!matchesStatus) return false;
  const studentContactMissing = !hasPhone(row?.phone);
  const parentContactMissing = !hasPhone(row?.dadPhone) || !hasPhone(row?.momPhone);
  const studentEmailMissing = !hasEmail(row?.email);
  const parentEmailMissing = !hasEmail(row?.fatherEmail) || !hasEmail(row?.motherEmail);
  if (contactFilter === "student_missing" && !studentContactMissing) return false;
  if (contactFilter === "parents_missing" && !parentContactMissing) return false;
  if (contactFilter === "student_email_missing" && !studentEmailMissing) return false;
  if (contactFilter === "parents_email_missing" && !parentEmailMissing) return false;
  if (contactFilter === "student_present" && studentContactMissing) return false;
  if (contactFilter === "parents_present" && parentContactMissing) return false;
  if (contactFilter === "student_email_present" && studentEmailMissing) return false;
  if (contactFilter === "parents_email_present" && parentEmailMissing) return false;
  if (!normalizedQuery) return true;

  return [
    row?.label,
    row?.classLabel,
    row?.class,
    phoneText(row?.phone),
    phoneText(row?.dadPhone),
    phoneText(row?.momPhone),
    emailText(row?.email),
    emailText(row?.fatherEmail),
    emailText(row?.motherEmail)
  ].some((value) => clean(value).toLowerCase().includes(normalizedQuery));
}

export default function AttendanceRosterClient({ sessionId, sessionUpdatedAt = "", students, statusOptions, activeStatusFilters = [], isLocked = false, canSendEmails = false, canEmailParents = true, defaultReplyTo = "", returnTo = "" }) {
  const [rows, setRows] = useState(students);
  const [sessionChanged, setSessionChanged] = useState(false);
  const [locked, setLocked] = useState(Boolean(isLocked));
  const [selectedFilters, setSelectedFilters] = useState(activeStatusFilters);
  const [contactFilter, setContactFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [copyNotice, setCopyNotice] = useState("");
  const [saveStates, setSaveStates] = useState({});
  const saveQueueRef = useRef(new Map());
  const saveVersionRef = useRef(new Map());
  const [flashRowIds, setFlashRowIds] = useState([]);
  const [exitingRows, setExitingRows] = useState([]);
  const [externalNotices, setExternalNotices] = useState([]);
  const [, startTransition] = useTransition();
  const noteTimersRef = useRef(new Map());
  const localDirtyRowsRef = useRef(new Map());
  const focusedNotesRef = useRef(new Set());
  const flashTimersRef = useRef(new Map());
  const pollAbortRef = useRef(null);
  const rowsRef = useRef(rows);

  useEffect(() => {
    const merged = mergeAttendanceRows(students, rowsRef.current, localDirtyRowsRef.current, focusedNotesRef.current);
    rowsRef.current = merged;
    setRows(merged);
  }, [students]);

  useEffect(() => {
    setLocked(Boolean(isLocked));
  }, [isLocked]);

  useEffect(() => {
    function handleManualStudentChanged(event) {
      const detail = event?.detail || {};
      const studentId = clean(detail.studentId);
      const student = detail.student;
      if (!studentId || !student) return;
      setRows((current) => {
        const exists = current.some((row) => clean(row?.id) === studentId);
        if (detail.selected && !exists) {
          const missingStatus = statusOptions.find(([value]) => value === "missing") || statusOptions[0] || ["missing", "לא נמצא"];
          return [...current, {
            ...student,
            status: missingStatus[0],
            statusLabel: missingStatus[1],
            noteText: "",
            hasSavedRecord: false
          }];
        }
        if (!detail.selected && exists && (detail.removeFromRoster || !students.some((row) => clean(row?.id) === studentId))) {
          return current.filter((row) => clean(row?.id) !== studentId);
        }
        return current;
      });
    }

    window.addEventListener("attendance-manual-student-changed", handleManualStudentChanged);
    return () => window.removeEventListener("attendance-manual-student-changed", handleManualStudentChanged);
  }, [statusOptions, students]);

  useEffect(() => {
    for (const timer of noteTimersRef.current.values()) clearTimeout(timer);
    noteTimersRef.current.clear();
    if (typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(storageKey(sessionId));
      if (!raw) {
        setSelectedFilters(activeStatusFilters);
        setQuery("");
        setContactFilter("all");
        return;
      }
      const parsed = JSON.parse(raw);
      const nextFilters = Array.isArray(parsed?.selectedFilters)
        ? parsed.selectedFilters.map((value) => clean(value).toLowerCase()).filter(Boolean)
        : activeStatusFilters;
      const nextQuery = clean(parsed?.query);
      const nextContactFilter = ["all", "student_missing", "parents_missing", "student_email_missing", "parents_email_missing", "student_present", "parents_present", "student_email_present", "parents_email_present"].includes(parsed?.contactFilter)
        ? parsed.contactFilter
        : "all";
      setSelectedFilters(nextFilters);
      setQuery(nextQuery);
      setContactFilter(nextContactFilter);
    } catch {
      setSelectedFilters(activeStatusFilters);
      setQuery("");
      setContactFilter("all");
    }
  }, [sessionId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.sessionStorage.setItem(storageKey(sessionId), JSON.stringify({
      selectedFilters,
      query,
      contactFilter
    }));
  }, [sessionId, selectedFilters, query, contactFilter]);

  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  useEffect(() => () => {
    for (const timer of noteTimersRef.current.values()) clearTimeout(timer);
    noteTimersRef.current.clear();
    for (const timer of flashTimersRef.current.values()) clearTimeout(timer);
    flashTimersRef.current.clear();
    if (pollAbortRef.current) pollAbortRef.current.abort();
  }, []);

  const filteredRows = useMemo(() => {
    return rows.filter((row) => rowMatchesFilters(row, selectedFilters, query, contactFilter));
  }, [rows, selectedFilters, query, contactFilter]);

  const liveStats = useMemo(() => buildLiveStats(rows, statusOptions), [rows, statusOptions]);

  function persistRow(row) {
    if (!row?.id || locked) return;
    const version = (saveVersionRef.current.get(row.id) || 0) + 1;
    saveVersionRef.current.set(row.id, version);
    // Keep unsaved values visible even when live polling receives older server data.
    localDirtyRowsRef.current.set(row.id, { saved: false });
    setSaveStates(current => ({ ...current, [row.id]: 'saving' }));
    const previous = saveQueueRef.current.get(row.id) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      if (saveVersionRef.current.get(row.id) !== version) return;
      try {
        await saveAttendanceRecordAction({
          sessionId, studentId: row.id, studentName: row.label,
          studentClass: row.class, status: row.status, noteText: row.noteText
        });
        if (saveVersionRef.current.get(row.id) === version) {
          localDirtyRowsRef.current.set(row.id, { saved: true });
          setSaveStates(current => ({ ...current, [row.id]: 'saved' }));
        }
      } catch {
        if (saveVersionRef.current.get(row.id) === version) {
          setSaveStates(current => ({ ...current, [row.id]: 'error' }));
        }
      } finally {
        if (saveQueueRef.current.get(row.id) === operation) saveQueueRef.current.delete(row.id);
      }
    });
    saveQueueRef.current.set(row.id, operation);
    startTransition(async () => { await operation; });
  }

  function updateRow(studentId, patch) {
    // Invalidate an earlier save as soon as typing starts, before the debounce.
    saveVersionRef.current.set(studentId, (saveVersionRef.current.get(studentId) || 0) + 1);
    localDirtyRowsRef.current.set(studentId, { saved: false });
    setSaveStates(current => ({ ...current, [studentId]: "editing" }));
    const currentRows = rowsRef.current;
    let nextRow = null;
    const nextRows = currentRows.map((row) => {
      if (row.id !== studentId) return row;
      nextRow = { ...row, ...patch };
      return nextRow;
    });
    rowsRef.current = nextRows;
    setRows(nextRows);
    return nextRow;
  }

  function handleStatusChange(studentId, nextStatus) {
    if (locked) return;
    const nextRow = updateRow(studentId, { status: nextStatus });
    if (nextRow) persistRow(nextRow);
  }

  function scheduleNoteSave(studentId) {
    if (locked) return;
    const existing = noteTimersRef.current.get(studentId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      noteTimersRef.current.delete(studentId);
      const row = rowsRef.current.find((item) => item.id === studentId);
      if (row) persistRow(row);
    }, 700);
    noteTimersRef.current.set(studentId, timer);
  }

  function handleNoteChange(studentId, nextNote) {
    if (locked) return;
    updateRow(studentId, { noteText: nextNote });
    scheduleNoteSave(studentId);
  }

  function handleNoteBlur(studentId) {
    focusedNotesRef.current.delete(studentId);
    if (locked) return;
    const existing = noteTimersRef.current.get(studentId);
    if (existing) {
      clearTimeout(existing);
      noteTimersRef.current.delete(studentId);
    }
    const row = rowsRef.current.find((item) => item.id === studentId);
    if (row) persistRow(row);
  }

  function toggleFilter(statusValue) {
    setSelectedFilters((current) => (
      current.includes(statusValue)
        ? current.filter((value) => value !== statusValue)
        : [...current, statusValue]
    ));
  }

  async function copyFilteredNames() {
    const text = filteredRows
      .map((student, index) => `${index + 1}. ${clean(student?.label) || "ללא שם"}`)
      .join("\n");
    if (!text) {
      setCopyNotice("אין שמות להעתקה במסנן הנוכחי");
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }

    setCopyNotice(`${filteredRows.length} שמות הועתקו`);
    window.setTimeout(() => setCopyNotice(""), 3000);
  }

  function flashRow(studentId) {
    setFlashRowIds((current) => (current.includes(studentId) ? current : [...current, studentId]));
    const existing = flashTimersRef.current.get(studentId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      flashTimersRef.current.delete(studentId);
      setFlashRowIds((current) => current.filter((value) => value !== studentId));
    }, FLASH_HIGHLIGHT_MS);
    flashTimersRef.current.set(studentId, timer);
  }

  function queueExitingRow(row) {
    const key = `${row.id}:${Date.now()}`;
    setExitingRows((current) => [...current, { ...row, _transientKey: key }]);
    const timer = setTimeout(() => {
      setExitingRows((current) => current.filter((item) => item._transientKey !== key));
      flashTimersRef.current.delete(key);
    }, EXIT_HIGHLIGHT_MS);
    flashTimersRef.current.set(key, timer);
  }

  function pushExternalNotice(text) {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setExternalNotices((current) => [...current, { id, text }]);
    const timer = setTimeout(() => {
      setExternalNotices((current) => current.filter((item) => item.id !== id));
      flashTimersRef.current.delete(id);
    }, 3200);
    flashTimersRef.current.set(id, timer);
  }

  const liveFiltersRef=useRef({selectedFilters,query,contactFilter});
  liveFiltersRef.current={selectedFilters,query,contactFilter};

  useEffect(() => {
    let cancelled = false;

    async function pollRoster() {
      if (pollAbortRef.current) pollAbortRef.current.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;

      try {
        const response = await fetch(`/api/attendance/sessions/${encodeURIComponent(sessionId)}?view=live`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal
        });
        if (!response.ok) return;
        const payload = await response.json();
        if (cancelled) return;
        if (attendanceSessionVersionChanged(sessionUpdatedAt, payload?.item?.sessionUpdatedAt)) {
          setSessionChanged(true);
        }
        setLocked(Boolean(payload?.item?.isLocked));

        const currentRows = rowsRef.current;
        const currentMap = new Map(currentRows.map((row) => [row.id, row]));
        const nextRows = mergeAttendanceLiveState(
          currentRows,
          payload?.item?.records,
          payload?.item?.replies,
          localDirtyRowsRef.current,
          focusedNotesRef.current
        );

        const changedRows = [];
        for (const incoming of nextRows) {
          const current = currentMap.get(incoming.id);
          if (!current) continue;
          if (
            clean(current.status) !== clean(incoming.status)
            || clean(current.noteText) !== clean(incoming.noteText)
            || current.presenceSource !== incoming.presenceSource
            || String(current.networkMarkedAt || "") !== String(incoming.networkMarkedAt || "")
            || JSON.stringify(current.whatsappReplies || []) !== JSON.stringify(incoming.whatsappReplies || [])
          ) {
            changedRows.push({ previous: current, next: incoming });
          }
        }

        if (!changedRows.length) return;

        const {selectedFilters,query,contactFilter}=liveFiltersRef.current;
        const nextVisible = [];
        for (const change of changedRows) {
          const wasVisible = rowMatchesFilters(change.previous, selectedFilters, query, contactFilter);
          const isVisible = rowMatchesFilters(change.next, selectedFilters, query, contactFilter);
          if (wasVisible && !isVisible) {
            queueExitingRow(change.next);
            pushExternalNotice(`${change.next.label} עודכן על ידי API וירד מהסינון הנוכחי`);
          }
          if (isVisible) nextVisible.push(change.next.id);
        }

        rowsRef.current = nextRows;
        setRows(nextRows);
        nextVisible.forEach(flashRow);
      } catch (error) {
        if (error?.name !== "AbortError") {
          console.error("Attendance roster polling failed", error);
        }
      }
    }

    const stopPolling=startVisiblePolling(pollRoster,{intervalMs:locked ? 300000 : POLL_INTERVAL_MS,onPause:()=>pollAbortRef.current?.abort()});

    return () => {
      cancelled = true;
      stopPolling();
      if (pollAbortRef.current) pollAbortRef.current.abort();
    };
  }, [sessionId, sessionUpdatedAt, locked]);

  return (
    <>
      {sessionChanged ? <div className="attendance-lock-banner" role="status">הגדרות המפגש השתנו. אפשר להשלים את הפעולה הנוכחית ואז <button type="button" onClick={() => window.location.reload()}>לרענן את המפגש</button>.</div> : null}
      {externalNotices.length ? (
        <div className="attendance-live-notices" aria-live="polite">
          {externalNotices.map((notice) => (
            <div key={notice.id} className="attendance-live-notice">{notice.text}</div>
          ))}
        </div>
      ) : null}
      <div className="card attendance-roster-card">
        <div className="attendance-roster-head">
          <h3>הזנת נוכחות</h3>
          {locked ? <div className="attendance-roster-lock-note">המפגש נעול. אפשר לצפות בנתונים, אך אי אפשר לשנות סטטוסים או הערות.</div> : null}
          <div className="attendance-stats">
            <span className="meta-chip">תלמידים: {liveStats.totalStudents}</span>
            {statusOptions.map(([value, label]) => (
              <span key={`stat-${value}`} className="meta-chip">{label}: {liveStats.counts[value] || 0}</span>
            ))}
          </div>
        </div>
        <div className="attendance-toolbar-grid">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="חיפוש לפי שם תלמיד, שיעור או מספר טלפון"
          />
          <div className="quick-actions" style={{ marginTop: 0 }}>
            <div className="muted attendance-toolbar-count">
              מוצגים כרגע {filteredRows.length} מתוך {rows.length}
            </div>
            <button
              type="button"
              className="quick-action-btn quick-action-outline"
              onClick={copyFilteredNames}
              disabled={!filteredRows.length}
            >
              העתק שמות ({filteredRows.length})
            </button>
          </div>
        </div>
        {copyNotice ? <div className="ok" role="status" aria-live="polite">{copyNotice}</div> : null}
        <div className="attendance-filter-toolbar">
          <button
            type="button"
            className={`attendance-filter-chip${selectedFilters.length ? "" : " active"}`}
            onClick={() => setSelectedFilters([])}
          >
            הכל
          </button>
          {statusOptions.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`attendance-filter-chip${selectedFilters.includes(value) ? " active" : ""}`}
              onClick={() => toggleFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <details className="attendance-contact-filter-panel">
          <summary>סינון לפי פרטי קשר{contactFilter !== 'all' ? ' · מסנן פעיל' : ''}</summary>
          <div className="attendance-contact-filter" role="group" aria-label="סינון לפי פרטי קשר">
          {[
            ["all", "כל התלמידים"],
            ["student_missing", "חסר מספר לתלמיד"],
            ["parents_missing", "חסר מספר אצל הורה"],
            ["student_email_missing", "חסר מייל לתלמיד"],
            ["parents_email_missing", "חסר מייל אצל הורה"],
            ["student_present", "יש מספר לתלמיד"],
            ["parents_present", "יש מספרים להורים"],
            ["student_email_present", "יש מייל לתלמיד"],
            ["parents_email_present", "יש מיילים להורים"]
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`attendance-filter-chip${contactFilter === value ? " active" : ""}`}
              onClick={() => setContactFilter(value)}
            >
              {label}
            </button>
          ))}
          </div>
        </details>
        <div className="attendance-table-wrap">
          <table className="attendance-table">
            <thead>
              <tr>
                <th>שם</th>
                <th>שיעור</th>
                <th>סטטוס</th>
                <th>הערה</th>
                {canSendEmails ? <th>מייל</th> : null}
              </tr>
            </thead>
            <tbody>
              {exitingRows.map((student) => (
                <tr key={student._transientKey} className="attendance-row-exit-highlight">
                  <td className="attendance-student-cell">
                    <StudentNameLink student={student} />
                  </td>
                  <td className="attendance-class-cell">{student.classLabel}</td>
                  <td className="attendance-status-cell">
                    <div className="attendance-row-exit-text">עודכן מבחוץ ולכן ירד מהסינון הנוכחי</div>
                  </td>
                  <td className="attendance-note-cell">
                    {student.firstResponseText ? <div className="attendance-first-response"><strong>תגובה ראשונית ב-WhatsApp:</strong> {student.firstResponseText}</div> : null}
                    <WhatsAppReplyHistory replies={student.whatsappReplies} />
                    {student.noteText || ""}
                  </td>
                  {canSendEmails ? <td /> : null}
                </tr>
              ))}
              {filteredRows.map((student) => (
                <tr key={student.id} className={flashRowIds.includes(student.id) ? "attendance-row-live-highlight" : ""}>
                  <td className="attendance-student-cell">
                    <StudentNameLink student={student} />
                    <div className="attendance-contact-actions">
                      <ContactActionButton href={phoneHref(student.phone)} label="חיוג" />
                      <ContactActionButton href={whatsappHref(student.phone)} label="WhatsApp" external />
                      <details className="attendance-contact-details">
                        <summary>▾</summary>
                        <div className="attendance-contact-details-body">
                          <ContactLine label="תלמיד" phoneObj={student.phone} />
                          <ContactLine label="אב" phoneObj={student.dadPhone} />
                          <ContactLine label="אם" phoneObj={student.momPhone} />
                          <div className="attendance-contact-line"><div className="attendance-contact-line-top"><b>מייל תלמיד</b><span>{emailText(student.email) || "-"}</span></div></div>
                          <div className="attendance-contact-line"><div className="attendance-contact-line-top"><b>מייל אב</b><span>{emailText(student.fatherEmail) || "-"}</span></div></div>
                          <div className="attendance-contact-line"><div className="attendance-contact-line-top"><b>מייל אם</b><span>{emailText(student.motherEmail) || "-"}</span></div></div>
                        </div>
                      </details>
                    </div>
                  </td>
                  <td className="attendance-class-cell">{student.classLabel}</td>
                  <td className="attendance-status-cell">
                    <div role="status" aria-live="polite" className="attendance-save-state">
                      {saveStates[student.id] === 'editing' ? 'ממתין לשמירה…' : saveStates[student.id] === 'saving' ? 'שומר…' : saveStates[student.id] === 'saved' ? '✓ נשמר' : null}
                      {saveStates[student.id] === 'error' ? <span className="error">לא נשמר. <button type="button" className="btn btn-ghost" onClick={() => persistRow(rowsRef.current.find(row => row.id === student.id))}>נסה לשמור שוב</button></span> : null}
                    </div>
                    {student.networkMarkedAt ? <small className="attendance-wifi-origin">{student.presenceSource === 'wifi' ? 'סומן אוטומטית מה־Wi-Fi' : 'זוהה בעבר ב־Wi-Fi'} · {new Date(student.networkMarkedAt).toLocaleTimeString('he-IL', {timeZone:'Asia/Jerusalem', hour:'2-digit',minute:'2-digit'})}</small> : null}
                    <div className="attendance-status-group" role="radiogroup" aria-label={`סטטוס נוכחות עבור ${student.label}`} aria-disabled={locked}>
                      {statusOptions.map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={student.status === value}
                          className={`attendance-status-option${student.status === value ? " active" : ""}`}
                          disabled={locked}
                          onClick={() => handleStatusChange(student.id, value)}
                        >{label}</button>
                      ))}
                    </div>
                  </td>
                  <td className="attendance-note-cell">
                    {student.firstResponseText ? <div className="attendance-first-response"><strong>תגובה ראשונית ב-WhatsApp:</strong> {student.firstResponseText}</div> : null}
                    <WhatsAppReplyHistory replies={student.whatsappReplies} />
                    <input
                      value={student.noteText || ""}
                      onFocus={() => focusedNotesRef.current.add(student.id)}
                      onChange={(event) => handleNoteChange(student.id, event.target.value)}
                      onBlur={() => handleNoteBlur(student.id)}
                      placeholder="הערה קצרה"
                      disabled={locked}
                    />
                  </td>
                  {canSendEmails ? (
                    <td className="attendance-email-cell">
                      <StudentQuickEmailForm student={student} returnTo={returnTo || `/attendance/${sessionId}`} canSendEmails={canSendEmails} canEmailParents={canEmailParents} defaultReplyTo={defaultReplyTo} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function ContactActionButton({ href, label, external = false }) {
  if (!href) {
    return <span className="attendance-contact-btn disabled">{label}</span>;
  }

  return (
    <a
      className="attendance-contact-btn"
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noreferrer" : undefined}
    >
      {label}
    </a>
  );
}

function ContactLine({ label, phoneObj }) {
  const text = phoneText(phoneObj);
  const hasValue = hasPhone(phoneObj);

  return (
    <div className="attendance-contact-line">
      <div className="attendance-contact-line-top">
        <b>{label}</b>
        <span>{text || "-"}</span>
      </div>
      <div className="attendance-contact-line-actions">
        <ContactActionButton href={phoneHref(phoneObj)} label="חיוג" />
        <ContactActionButton href={whatsappHref(phoneObj)} label="WhatsApp" external />
        {!hasValue ? <span className="muted">אין מספר</span> : null}
      </div>
    </div>
  );
}


function WhatsAppReplyHistory({ replies = [] }) {
  if (!replies.length) return null;
  return <details className="attendance-first-response">
    <summary>תגובות WhatsApp ({replies.length} אחרונות)</summary>
    <ul style={{ margin: "8px 0", paddingInlineStart: 20 }}>
      {replies.map((reply, index) => <li key={`${reply.received_at}-${index}`} style={{ marginBottom: 8 }}>
        <small className="muted">{new Date(reply.received_at).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })} · {reply.response_status ? "כפתור" : "טקסט"}</small>
        <div style={{ whiteSpace: "pre-wrap" }}>{reply.response_text}</div>
      </li>)}
    </ul>
  </details>;
}
