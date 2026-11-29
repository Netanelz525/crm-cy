// Read from this account's approved template editor in Dualhook on 2026-11-29.
// This is an emergency metadata snapshot, not permission to send: /messages
// still validates the template's actual approval and acknowledges each send.
export function verifiedAttendanceTemplateSnapshot(config, now = Date.now()) {
  if (config.wabaId !== '517070405651023' || config.phoneNumberId !== '3071001589598042') return [];
  if (now >= Date.parse('2026-11-30T08:30:00Z')) return [];
  return [{
    name: 'attendance_status_update_v1', language: 'he', status: 'APPROVED', category: 'UTILITY',
    components: [
      { type: 'BODY', text: 'שלום {{1}}, עדכון לגבי המפגש {{2}}: {{3}} עבור {{4}}, נא לבחור אחת משתי האפשרויות: אפשרות 1: {{5}} אפשרות 2: {{6}} תודה על העדכון.' },
      { type: 'FOOTER', text: 'הבחירה תעדכן את סטטוס התלמיד במערכת' },
      { type: 'BUTTONS', buttons: [{type:'QUICK_REPLY', text:'אפשרות 1'}, {type:'QUICK_REPLY', text:'אפשרות 2'}] }
    ]
  }];
}
