import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrateAttendancePresence } from '../lib/attendance-presence-policy.mjs';
import { automaticPresenceChanged, setAutomaticPresence, runAutomaticPresence } from '../lib/attendance-presence-schedule.mjs';

test('browser refreshes the heavy meeting page only when an automatic sync actually ran', () => {
  assert.equal(automaticPresenceChanged({ processed: 0 }), false);
  assert.equal(automaticPresenceChanged(null), false);
  assert.equal(automaticPresenceChanged({ processed: 1 }), true);
});

test('automatic presence expires after four hours, runs only due jobs and can be disabled', async () => {
  const db = new PGlite();
  const sql = async (parts, ...values) => (await db.query(parts.reduce((text, part, i) => text + (i ? `$${i}` : '') + part, ''), values)).rows;
  await db.exec(`CREATE TABLE attendance_sessions (id TEXT PRIMARY KEY, is_locked BOOLEAN DEFAULT FALSE, session_date DATE DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jerusalem')::date), communication_audience TEXT DEFAULT 'student');`);
  await db.exec('CREATE TABLE attendance_records (session_id TEXT)');
  await migrateAttendancePresence(sql);
  await sql`INSERT INTO attendance_sessions (id) VALUES ('a'), ('b')`;
  await setAutomaticPresence({ sql, sessionId: 'a', enabled: true });
  const [enabled] = await sql`SELECT EXTRACT(EPOCH FROM (presence_auto_until-NOW())) AS remaining FROM attendance_sessions WHERE id='a'`;
  assert.ok(Number(enabled.remaining) > 14390 && Number(enabled.remaining) <= 14400);
  await assert.rejects(setAutomaticPresence({ sql, sessionId: 'a', enabled: true }));
  const calls = [];
  const sync = async id => calls.push(id);
  await runAutomaticPresence({sql, sync}); assert.equal(calls.length, 0);
  await sql`UPDATE attendance_sessions SET presence_auto_next_at=NOW()-INTERVAL '1 minute' WHERE id='a'`;
  await runAutomaticPresence({sql, sync}); assert.deepEqual(calls,['a']);
  await runAutomaticPresence({sql, sync}); assert.equal(calls.length,1);
  await sql`UPDATE attendance_sessions SET presence_auto_until=NOW()-INTERVAL '1 second', presence_auto_next_at=NOW()-INTERVAL '1 minute' WHERE id='a'`;
  await runAutomaticPresence({sql, sync}); assert.equal(calls.length,1);
  const [expired]=await sql`SELECT presence_auto_until FROM attendance_sessions WHERE id='a'`; assert.equal(expired.presence_auto_until,null);
  await setAutomaticPresence({sql,sessionId:'a',enabled:true});
  await setAutomaticPresence({sql,sessionId:'a',enabled:false});
  const [off]=await sql`SELECT presence_auto_until,presence_auto_next_at FROM attendance_sessions WHERE id='a'`; assert.deepEqual(off,{presence_auto_until:null,presence_auto_next_at:null});
  await setAutomaticPresence({sql,sessionId:'a',enabled:true});
  await setAutomaticPresence({sql,sessionId:'b',enabled:true});
  await sql`UPDATE attendance_sessions SET presence_auto_next_at=NOW()-INTERVAL '1 minute'`;
  calls.length=0;
  await runAutomaticPresence({sql,sync,sessionId:'b'}); assert.deepEqual(calls,['b']);
  await runAutomaticPresence({sql,sync,sessionId:'b'}); assert.deepEqual(calls,['b']);
  const [stillDue]=await sql`SELECT presence_auto_next_at < NOW() AS due FROM attendance_sessions WHERE id='a'`;
  assert.equal(stillDue.due,true);
  await setAutomaticPresence({sql,sessionId:'b',enabled:false});
  await sql`UPDATE attendance_sessions SET is_locked=TRUE WHERE id='b'`;
  await assert.rejects(setAutomaticPresence({sql,sessionId:'b',enabled:true}));
  await db.close();
});
