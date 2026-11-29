// Server refreshes may arrive while a newer local edit is still being typed.
export function mergeAttendanceRows(incomingRows, currentRows, drafts, focusedNotes = new Set()) {
  const currentById = new Map(currentRows.map(row => [row.id, row]));
  return incomingRows.map(incoming => {
    const current = currentById.get(incoming.id);
    const draft = drafts.get(incoming.id);
    if (!current || !draft) return incoming;
    if (draft.saved && !focusedNotes.has(incoming.id) && String(incoming.noteText || "").trim() === String(current.noteText || "").trim() && incoming.status === current.status) {
      drafts.delete(incoming.id);
      return incoming;
    }
    return { ...incoming, noteText: current.noteText, status: current.status, statusLabel: current.statusLabel };
  });
}

export function mergeAttendanceLiveState(currentRows, records, replies, drafts, focusedNotes = new Set()) {
  const recordsById = new Map((records || []).map(record => [record.id, record]));
  const repliesById = new Map();
  for (const reply of replies || []) {
    const id = String(reply?.student_id || "").trim();
    if (!id) continue;
    if (!repliesById.has(id)) repliesById.set(id, []);
    repliesById.get(id).push(reply);
  }
  const incoming = (currentRows || []).map(row => ({
    ...row,
    ...(recordsById.get(row.id) || {}),
    whatsappReplies: repliesById.get(row.id) || []
  }));
  return mergeAttendanceRows(incoming, currentRows || [], drafts, focusedNotes);
}

export function attendanceSessionVersionChanged(current, incoming) {
  if (!current || !incoming) return false;
  const before = new Date(current).getTime();
  const after = new Date(incoming).getTime();
  return Number.isFinite(before) && Number.isFinite(after) && before !== after;
}
