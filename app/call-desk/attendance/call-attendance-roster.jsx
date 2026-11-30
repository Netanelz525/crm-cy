"use client";

import { useEffect, useRef, useState } from "react";

export default function CallAttendanceRoster({ title, request, initialStatus, onBack }) {
  const [roster, setRoster] = useState(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(() => String(initialStatus || "").split(",").filter(Boolean));
  const [selected, setSelected] = useState([]);
  const [bulkStatus, setBulkStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await request({ kind: "attendance_list" });
      setRoster(result);
      setFilters(values => values.filter(value => result.statusOptions.some(([status]) => status === value)));
      setSelected([]);
    } catch (failure) {
      setError(failure.message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function update(students, status) {
    if (inFlight.current || !status || !students.length) return;
    inFlight.current = true;
    setBusy(true); setError(""); setMessage("");
    const ids = students.map(student => student.id);
    try {
      const result = await request({ kind: "attendance_update", studentIds: ids, status });
      const updated = new Set(result.studentIds || ids);
      setRoster(current => ({ ...current, students: current.students.map(row =>
        updated.has(row.id) ? { ...row, status: result.status } : row) }));
      setSelected([]);
      setMessage(students.length === 1 ? `הנוכחות של ${students[0].name} נשמרה.` : `עודכן סטטוס הנוכחות של ${updated.size} תלמידים.`);
    } catch (failure) { setError(failure.message); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function toggleFilter(value) {
    setFilters(current => !value ? [] : current.includes(value) ? current.filter(status => status !== value) : [...current, value]);
    setSelected([]);
  }

  const term = query.trim().toLocaleLowerCase("he");
  const rows = roster?.students.filter((student) =>
    (!filters.length || filters.includes(student.status)) &&
    `${student.name} ${student.classLabel || ""}`.toLocaleLowerCase("he").includes(term));
  return <section className="card call-attendance-roster">
    <button type="button" className="quick-action-btn quick-action-outline" disabled={busy} onClick={onBack}>חזרה למצב שיחות</button>
    <h1>ניהול נוכחות</h1>
    <p>{title}</p>
    <div className="call-attendance-roster-filters">
      <label>חיפוש לפי שם או כיתה<input type="search" value={query} disabled={busy} onChange={(event) => { setQuery(event.target.value); setSelected([]); }} /></label>
      <fieldset className="call-attendance-status-filters" disabled={busy}>
        <legend>סטטוסים להצגה — אפשר לבחור כמה</legend>
        <button type="button" className="quick-action-btn quick-action-outline" aria-pressed={!filters.length} onClick={() => toggleFilter("")}>כל הסטטוסים</button>
        {roster?.statusOptions.map(([value, label]) => <label key={value}>
          <input type="checkbox" checked={filters.includes(value)} onChange={() => toggleFilter(value)} />{label}
        </label>)}
      </fieldset>
      <button type="button" className="quick-action-btn quick-action-outline" disabled={busy} onClick={load}>רענון רשימה</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p role="status">{message}</p>}
    {rows ? <>
      <p className="muted">{rows.length} מתוך {roster.students.length} מוזמנים</p>
      {rows.length ? <div className="call-attendance-bulk-actions">
        <label className="call-attendance-selection"><input type="checkbox" disabled={busy} checked={rows.length > 0 && rows.every(student => selected.includes(student.id))}
          onChange={event => setSelected(event.target.checked ? rows.map(student => student.id) : [])} />בחר את כל התלמידים בתצוגה ({rows.length})</label>
        <span role="status">נבחרו {selected.length} תלמידים</span>
        {selected.length ? <>
          <label>סטטוס לעדכון מרוכז<select value={bulkStatus} disabled={busy} onChange={event => setBulkStatus(event.target.value)}>
            <option value="">בחר סטטוס</option>
            {roster.statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <button type="button" className="quick-action-btn" disabled={busy || !bulkStatus} onClick={() => update(rows.filter(student => selected.includes(student.id)), bulkStatus)}>
            {busy ? "שומר…" : `עדכן ${selected.length} תלמידים`}
          </button>
          <button type="button" className="quick-action-btn quick-action-outline" disabled={busy} onClick={() => setSelected([])}>נקה בחירה</button>
        </> : null}
      </div> : null}
      {rows.length ? <ul className="call-attendance-roster-list">
        {rows.map((student) => <li key={student.id}>
          <label className="call-attendance-selection"><input type="checkbox" aria-label={`בחר את ${student.name}`} disabled={busy} checked={selected.includes(student.id)}
            onChange={event => setSelected(current => event.target.checked ? [...current, student.id] : current.filter(id => id !== student.id))} />
            <span><strong>{student.name}</strong> <small className="muted">{student.classLabel}</small></span></label>
          <select aria-label={`סטטוס נוכחות של ${student.name}`} value={student.status}
            disabled={busy} onChange={(event) => update([student], event.target.value)}>
            {roster.statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </li>)}
      </ul> : <p>אין מוזמנים שתואמים לסינון.</p>}
    </> : busy && <p role="status">טוען רשימת נוכחות…</p>}
  </section>;
}
