import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedAttendanceTemplateSnapshot} from '../lib/attendance-template-snapshot.mjs';
const account={wabaId:'517070405651023',phoneNumberId:'3071001589598042'};
const observed=Date.parse('2026-11-29T08:30:00Z');
test('verified snapshot is limited to the exact observed account, template, and recovery period',()=>{
 const [template]=verifiedAttendanceTemplateSnapshot(account,observed);
 assert.equal(template.name,'attendance_status_update_v1');
 assert.equal(template.status,'APPROVED');
 assert.equal(template.components[0].text.match(/\{\{\d\}\}/g).length,6);
 assert.equal(template.components[2].buttons.length,2);
 assert.deepEqual(verifiedAttendanceTemplateSnapshot({...account,wabaId:'other'},observed),[]);
 assert.deepEqual(verifiedAttendanceTemplateSnapshot({...account,phoneNumberId:'other'},observed),[]);
 assert.deepEqual(verifiedAttendanceTemplateSnapshot(account,observed+86400000),[]);
});
