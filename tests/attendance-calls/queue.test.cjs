const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID,randomBytes,createHash } = require('node:crypto');
const { buildAttendanceDashboard } = require('../../lib/attendance-dashboard.mjs');
const { PGlite } = require('@electric-sql/pglite');

test('attendance calls: SQL queue, leases, authorization, outcomes and atomic writes', async (t) => {
 const db = new PGlite();
 t.after(() => db.close());
 await db.exec(`CREATE TABLE app_users(clerk_user_id text primary key, linked_student_id text, access_status text, role text, display_name text,can_call_attendance boolean default true,linked_student_class text);
 CREATE TABLE attendance_sessions(id text primary key,title text,session_type text,session_date date DEFAULT CURRENT_DATE,responsible_user_ids text[],responsible_user_id text,created_at timestamptz default now(),updated_at timestamptz default '2026-09-08T00:00:00.123456Z',is_locked boolean default false);
 CREATE TABLE neon_students(student_id text primary key,full_name text,first_name text,last_name text,tznum text,class text,current_institution text,registration text,primary_email text,father_email text,mother_email text,student_phone text,father_phone text,mother_phone text,age_years int,children_count int,payload jsonb,synced_at timestamptz default now());
 CREATE TABLE attendance_records(session_id text,student_id text,student_name text,student_class text,status text,note_text text,marked_by_user_id text,marked_at timestamptz,updated_at timestamptz,primary key(session_id,student_id));
 CREATE TABLE student_contact_logs(id text primary key,student_id text,contact_date date,note_text text,created_by_user_id text,created_at timestamptz default now());
 INSERT INTO neon_students(student_id) VALUES ('caller-a'),('caller-b');
 INSERT INTO attendance_sessions(id,title) VALUES ('meeting','test');
 INSERT INTO app_users VALUES ('manager',null,'approved','admin','manager'),('a','caller-a','approved','viewer','A'),('b','caller-b','approved','viewer','B'),('a2','caller-a','approved','viewer','A2'),('outsider','caller-x','approved','viewer','X');`);
 function sql(strings,...values) {
   let text=''; strings.forEach((s,i)=>{text+=s; if(i<values.length)text+=`$${i+1}`;});
   return {text,values,then(resolve,reject){return db.query(text,values).then(r=>r.rows).then(resolve,reject);}};
 }
 sql.transaction=queries=>db.transaction(async tx=>{const results=[];for(const q of queries)results.push((await tx.query(q.text,q.values)).rows);return results;});
 let students=[1,2,3,4,5].map(n=>({id:`lead-${n}`,label:`Lead ${n}`,class:'A',classLabel:'A',phone:'0501234567',status:'missing'}));
 const roster=()=>({session:{id:'meeting',title:'test',updatedAt:new Date('2026-09-08T00:00:00.123Z'),statusOptions:[['found','נמצא'],['missing','לא נמצא']],isLocked:false},students});
 const source=fs.readFileSync(path.join(__dirname,'../../lib/attendance-calls.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
 const fieldSource=fs.readFileSync(path.join(__dirname,'../../lib/student-fields.js'),'utf8').replace(/export /g,'');
 const fieldHelpers=new Function(fieldSource+';return {FIELD_SECTIONS,ENUM_LABELS,studentToFormValues,normalizeStudentInput,getByPath,normalizeWeddingDate};')();
 const neonSource=fs.readFileSync(path.join(__dirname,'../../lib/neon-students.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
 const mirror=new Function('sql','initDb','randomUUID','normalizeWeddingDate',neonSource+';return buildStudentMirrorRecord;')(sql,async()=>{},randomUUID,fieldHelpers.normalizeWeddingDate);
 const getStudent=async id=>{const row=(await db.query('SELECT * FROM neon_students WHERE student_id=$1',[id])).rows[0];return row?{...row.payload,id,childrenCount:row.children_count}:null;};
 const deps={buildAttendanceDashboard,sql,initDb:async()=>{},getAttendanceRoster:async()=>roster(),listNeonStudentCallCards:async()=>[{id:'caller-a'},{id:'caller-b'}],randomUUID,randomBytes,createHash,getNeonStudentById:getStudent,buildStudentMirrorRecord:mirror,...fieldHelpers};
 const api=new Function('deps', 'const {'+Object.keys(deps).join(',')+'}=deps;'+source+'\nreturn {publicCallAction,publicCallState,publicCallSettings,setPublicCallLink,claimAttendanceCall,finishAttendanceCall,saveCallTeam,listMyCallSessions,canAccessCallDesk,filterCallRoster,getAttendanceCallDashboard,listAttendanceCalls,searchAttendanceCalls,getAttendanceCallStudent,updateAttendanceCallStudent};')(deps);
 await (await import('../../lib/attendance-presence-policy.mjs')).migrateAttendancePresence(sql);
 const manager={clerk_user_id:'manager',is_manager:true,access_status:'approved',can_call_attendance:true};
 const a={clerk_user_id:'a',linked_student_id:'caller-a',access_status:'approved',can_call_attendance:true};
 const b={clerk_user_id:'b',linked_student_id:'caller-b',access_status:'approved',can_call_attendance:true};
 await api.saveCallTeam('meeting',['caller-a','caller-b'],manager);
 assert.equal(api.filterCallRoster(roster(),'missing').students.length,students.length);assert.equal(api.filterCallRoster(roster(),'found').students.length,0);assert.throws(()=>api.filterCallRoster(roster(),'forged'));
 const mixed={...roster(),students:[{id:'m',status:'missing'},{id:'f',status:'found'},{id:'a',status:'available'}]};
 assert.deepEqual(api.filterCallRoster(mixed,'missing,found').students.map(s=>s.id),['m','f']);
 assert.deepEqual(api.filterCallRoster(mixed,['missing','found']).students.map(s=>s.id),['m','f']);
 assert.throws(()=>api.filterCallRoster(mixed,'missing,forged'));
 const emptyClaim=await api.claimAttendanceCall('meeting',a,'','found');assert.equal(emptyClaim.lead,null);assert.equal(emptyClaim.stats.total,0);

 assert.equal(await api.canAccessCallDesk(a),true);
 assert.equal(await api.canAccessCallDesk({...a,linked_student_id:'caller-x',clerk_user_id:'outsider'}),false);
 assert.equal(await api.canAccessCallDesk({...a,can_call_attendance:false}),false);
 assert.equal(await api.canAccessCallDesk({...a,access_status:'pending'}),false);
 assert.equal(await api.canAccessCallDesk(manager),true);
 await db.exec("UPDATE attendance_sessions SET responsible_user_ids=ARRAY['responsible'] WHERE id='meeting'");
 assert.equal(await api.canAccessCallDesk({...a,clerk_user_id:'responsible',linked_student_id:null}),true);
 await assert.rejects(api.saveCallTeam('meeting',[],a),e=>e.status===403);
 await assert.rejects(api.claimAttendanceCall('meeting',{...a,clerk_user_id:'outsider',linked_student_id:'caller-x'}),e=>e.status===403);
 await assert.rejects(api.claimAttendanceCall('meeting',{...a,access_status:'pending'}),e=>e.status===403);
 const claims=await Promise.all([api.claimAttendanceCall('meeting',a),api.claimAttendanceCall('meeting',b)]);
 assert.notEqual(claims[0].lead.studentId,claims[1].lead.studentId);
 const again=await api.claimAttendanceCall('meeting',a);
 assert.equal(again.lead.token,claims[0].lead.token);
 assert.equal(new Date(again.lead.expiresAt).getTime(),new Date(claims[0].lead.expiresAt).getTime());
 const linked=await api.claimAttendanceCall('meeting',{...a,clerk_user_id:'a2'});
 assert.equal(linked.lead.studentId,again.lead.studentId);
 assert.ok(new Date(again.lead.expiresAt)-Date.now()<=300000);
 assert.deepEqual(again.session.statusOptions,[{value:'found',label:'נמצא'},{value:'missing',label:'לא נמצא'}]);
 const payload={studentId:again.lead.studentId,token:again.lead.token,outcome:'completed',attendanceStatus:'found',note:'confirmed'};
 await assert.rejects(api.finishAttendanceCall('meeting',payload,b),e=>e.status===409);
 await assert.rejects(api.finishAttendanceCall('meeting',{...payload,attendanceStatus:'bogus'},a),e=>e.status===400);
 await api.finishAttendanceCall('meeting',payload,a);
 await api.finishAttendanceCall('meeting',payload,a); // retry is idempotent
 assert.equal((await db.query('SELECT * FROM student_contact_logs')).rows.length,1);
 assert.equal((await db.query('SELECT status FROM attendance_records')).rows[0].status,'found');
 const next=await api.claimAttendanceCall('meeting',a);
 assert.notEqual(next.lead.studentId,again.lead.studentId);
 await api.finishAttendanceCall('meeting',{studentId:next.lead.studentId,token:next.lead.token,outcome:'no_answer',attendanceStatus:'found'},a);
 let row=(await db.query('SELECT * FROM attendance_call_leads WHERE student_id=$1',[next.lead.studentId])).rows[0];
 assert.equal(row.caller_key,null); assert.equal(row.outcome,'no_answer'); assert.ok(new Date(row.available_at)-Date.now()<1000);
 assert.equal((await db.query('SELECT * FROM attendance_records')).rows.length,1);
 const deferred=await api.claimAttendanceCall('meeting',a);
 assert.notEqual(deferred.lead.studentId,next.lead.studentId); // Uncalled leads stay ahead of retries.
 await api.finishAttendanceCall('meeting',{studentId:deferred.lead.studentId,token:deferred.lead.token,outcome:'deferred'},a);
 row=(await db.query('SELECT * FROM attendance_call_leads WHERE student_id=$1',[deferred.lead.studentId])).rows[0];
 assert.ok(new Date(row.available_at)-Date.now()>290000);
 await db.query("UPDATE attendance_call_leads SET lease_until=now()-interval '1 second' WHERE caller_key='student:caller-b'");
 await assert.rejects(api.finishAttendanceCall('meeting',{studentId:claims[1].lead.studentId,token:claims[1].lead.token,outcome:'completed'},b),e=>e.status===409);
 const reclaimed=await api.claimAttendanceCall('meeting',b);
 assert.notEqual(reclaimed.lead.token,claims[1].lead.token);
 await api.saveCallTeam('meeting',['caller-a'],manager);
 assert.equal((await db.query("SELECT count(*)::int n FROM attendance_call_leads WHERE caller_key='student:caller-b'")).rows[0].n,0);
 await assert.rejects(api.finishAttendanceCall('meeting',{studentId:reclaimed.lead.studentId,token:reclaimed.lead.token,outcome:'completed'},b),e=>e.status===403);
 await db.query("UPDATE attendance_sessions SET is_locked=true");
 await assert.rejects(api.claimAttendanceCall('meeting',a),e=>e.status===403);
 await db.query("UPDATE attendance_sessions SET is_locked=false");
 const active=await api.claimAttendanceCall('meeting',a);
 students=students.filter(s=>s.id!==active.lead.studentId);
 await assert.rejects(api.finishAttendanceCall('meeting',{studentId:active.lead.studentId,token:active.lead.token,outcome:'completed'},a),e=>e.status===409);
 const fresh=await api.claimAttendanceCall('meeting',a);
 if(fresh.lead)assert.notEqual(fresh.lead.studentId,active.lead.studentId);
 // A database failure in contact logging must roll back release and status update.
 if(fresh.lead){
   await db.exec("ALTER TABLE student_contact_logs ADD CONSTRAINT reject_test CHECK (note_text NOT LIKE '%ROLLBACK%')");
   await assert.rejects(api.finishAttendanceCall('meeting',{studentId:fresh.lead.studentId,token:fresh.lead.token,outcome:'completed',attendanceStatus:'found',note:'ROLLBACK'},a));
   assert.equal((await api.claimAttendanceCall('meeting',a)).lead.token,fresh.lead.token);
 }

 // Manual selection includes completed invitees, preserves an existing lease if busy.
 await api.saveCallTeam('meeting',['caller-a','caller-b'],manager);
 assert.equal(await api.canAccessCallDesk(a),true);
 assert.equal(await api.canAccessCallDesk({...a,linked_student_id:'caller-x',clerk_user_id:'outsider'}),false);
 assert.equal(await api.canAccessCallDesk({...a,can_call_attendance:false}),false);
 assert.equal(await api.canAccessCallDesk({...a,access_status:'pending'}),false);
 assert.equal(await api.canAccessCallDesk(manager),true);
 await db.exec("UPDATE attendance_sessions SET responsible_user_ids=ARRAY['responsible'] WHERE id='meeting'");
 assert.equal(await api.canAccessCallDesk({...a,clerk_user_id:'responsible',linked_student_id:null}),true);
 const manual=await api.claimAttendanceCall('meeting',a,'lead-1');
 assert.equal(manual.lead.studentId,'lead-1');
 const other=await api.claimAttendanceCall('meeting',b);
 assert.ok(other.lead);
 await assert.rejects(api.claimAttendanceCall('meeting',a,other.lead.studentId),e=>e.status===409);
 assert.equal((await api.claimAttendanceCall('meeting',a)).lead.token,manual.lead.token);
 await assert.rejects(api.claimAttendanceCall('meeting',a,'not-in-roster'),e=>e.status===403);
 assert.ok((await api.searchAttendanceCalls('meeting','Lead',a)).students.some(s=>s.id===other.lead.studentId&&s.busy));
 const student={id:'lead-1',fullName:{firstName:'First',lastName:'Last'},class:'A',phone:{primaryPhoneNumber:'0501111111',primaryPhoneCallingCode:'+972'},email:{primaryEmail:'test@example.invalid'},note:'unchanged'};
 await db.query('INSERT INTO neon_students(student_id,payload,class) VALUES ($1,$2::jsonb,$3)',['lead-1',JSON.stringify(student),'A']);
 const identity={studentId:'lead-1',token:manual.lead.token};
 const detail=await api.getAttendanceCallStudent('meeting',identity,a);
 assert.equal(detail.values['fullName.lastName'],'Last');
 await assert.rejects(api.getAttendanceCallStudent('meeting',identity,b),e=>e.status===409);
 await assert.rejects(api.updateAttendanceCallStudent('meeting',{...identity,version:detail.version,fields:{role:'admin'}},a),e=>e.status===400);
 await assert.rejects(api.updateAttendanceCallStudent('meeting',{...identity,version:detail.version,fields:{class:'TEAM'}},a),e=>e.status===403);
 await assert.rejects(api.updateAttendanceCallStudent('meeting',{...identity,version:detail.version,fields:{dateofbirth:'2026-02-30'}},a),e=>e.status===400);
 await api.updateAttendanceCallStudent('meeting',{...identity,version:detail.version,fields:{'fullName.firstName':'Changed','phone.primaryPhoneNumber':'0502222222',note:''}},a);
 const updated=(await db.query('SELECT * FROM neon_students WHERE student_id=$1',['lead-1'])).rows[0];
 assert.equal(updated.full_name,'Changed Last');
 assert.equal(updated.student_phone,'0502222222');
 assert.equal(updated.payload.fullName.lastName,'Last');
 assert.equal(updated.payload.email.primaryEmail,'test@example.invalid');
 assert.equal(updated.payload.note,'');
 await assert.rejects(api.updateAttendanceCallStudent('meeting',{...identity,version:detail.version,fields:{note:'stale overwrite'}},a),e=>e.status===409);
 const latest=await api.getAttendanceCallStudent('meeting',identity,a);
 await db.query('UPDATE attendance_sessions SET is_locked=true');
 await assert.rejects(api.updateAttendanceCallStudent('meeting',{...identity,version:latest.version,fields:{note:'locked'}},a),e=>e.status===403);
 await db.query('UPDATE attendance_sessions SET is_locked=false');
 await db.query("UPDATE attendance_call_leads SET lease_until=now()-interval '1 second' WHERE student_id='lead-1'");
 await assert.rejects(api.updateAttendanceCallStudent('meeting',{...identity,version:latest.version,fields:{note:'expired'}},a),e=>e.status===409);
 // Existing session responsible users can join without being a student call-team member.
 await db.query("UPDATE attendance_sessions SET responsible_user_ids=ARRAY['outsider']");
 const responsible={clerk_user_id:'outsider',linked_student_id:'caller-x',access_status:'approved',can_call_attendance:true};
 assert.equal((await api.listMyCallSessions(responsible)).length,1);
 assert.ok((await api.claimAttendanceCall('meeting',responsible,'lead-1')).lead);
 // Secret link shares the authenticated queue, is scoped to the meeting and can be revoked.
 await db.query("UPDATE attendance_call_leads SET caller_key=NULL,lease_token=NULL,lease_until=NULL,outcome='pending',available_at=now()");
 assert.equal((await api.publicCallSettings('meeting',manager)).enabled,false);
 await assert.rejects(api.setPublicCallLink('meeting',true,a),e=>e.status===403);
 const open=await api.setPublicCallLink('meeting',true,manager);assert.equal(open.token.length,64);const stored=(await db.query('SELECT * FROM attendance_call_public_links')).rows[0];assert.notEqual(stored.token_hash,open.token);assert.equal(stored.enabled,true);
 const savedRoster=students;
 students=[{id:'status-found',label:'Found',status:'found',phone:'0501234567'},{id:'status-missing',label:'Missing',status:'missing',phone:'0501234567'}];
 const multiWindow=randomUUID();
 const firstMulti=await api.publicCallAction(open.token,multiWindow,{kind:'claim',attendanceStatus:'found,missing'});
 await api.publicCallAction(open.token,multiWindow,{kind:'finish',studentId:firstMulti.lead.studentId,token:firstMulti.lead.token,outcome:'completed'});
 const secondMulti=await api.publicCallAction(open.token,multiWindow,{kind:'claim',attendanceStatus:'found,missing'});
 assert.notEqual(firstMulti.lead.studentId,secondMulti.lead.studentId);
 assert.deepEqual([firstMulti.lead.status,secondMulti.lead.status].sort(),['found','missing']);
 await api.publicCallAction(open.token,multiWindow,{kind:'finish',studentId:secondMulti.lead.studentId,token:secondMulti.lead.token,outcome:'completed'});
 students=savedRoster;
 const w1=randomUUID(),w2=randomUUID();const guest1=await api.publicCallAction(open.token,w1,{kind:'claim'}),guest2=await api.publicCallAction(open.token,w2,{kind:'claim'});assert(guest1.lead);assert(guest2.lead);assert.notEqual(guest1.lead.studentId,guest2.lead.studentId);assert.equal(guest1.lead.email,null);assert.equal(guest1.lead.history.length,0);
 await assert.rejects(api.publicCallAction(open.token,w2,{kind:'finish',studentId:guest1.lead.studentId,token:guest1.lead.token,outcome:'completed'}),e=>e.status===409);
 await api.publicCallAction(open.token,w1,{kind:'finish',studentId:guest1.lead.studentId,token:guest1.lead.token,outcome:'completed',attendanceStatus:'found',note:'Public test'});assert.equal((await db.query('SELECT status FROM attendance_records WHERE student_id=$1',[guest1.lead.studentId])).rows[0].status,'found');
 const dashboard=await api.publicCallAction(open.token,w1,{kind:'dashboard'});
 assert.equal(dashboard.total,students.length);
 assert.equal(dashboard.statuses.reduce((total,item)=>total+item.count,0),students.length);
 const signedDashboard=await api.getAttendanceCallDashboard('meeting',a);
 assert.equal(signedDashboard.total,dashboard.total);
 // Public directory searches and lists only this meeting, without full cards or contact fields.
 const originalStudents=students;
 students=[...students,...Array.from({length:55},(_,i)=>({id:`directory-${i}`,label:`Directory ${i}`,classLabel:'A',status:'missing',phone:'0509999999',email:'hidden@example.invalid'})),{id:'no-phone',label:'No phone',status:'missing'}, {id:'not-available',label:'Unavailable',status:'unavailable',phone:'0501111111'}];
 const directory=await api.publicCallAction(open.token,w1,{kind:'list'});
 assert.equal((await api.publicCallAction(open.token,w1,{kind:'dashboard'})).total,students.length);
 assert.equal(directory.students.length,students.length);
 assert.equal(directory.students.find(s=>s.id===guest2.lead.studentId).busy,true);
 assert.equal(directory.students.find(s=>s.id===guest2.lead.studentId).inCall,true);
 assert.equal(directory.students.find(s=>s.id===guest1.lead.studentId).inCall,false);
 assert.equal(directory.students.find(s=>s.id==='no-phone').canCall,false);
 assert.equal(directory.students.find(s=>s.id==='not-available').canCall,false);
 assert.equal(directory.students.find(s=>s.id===guest1.lead.studentId).outcome,'completed');
 for(const entry of directory.students){assert.equal(entry.phone,undefined);assert.equal(entry.email,undefined);assert.equal(entry.payload,undefined);}
 const matches=await api.publicCallAction(open.token,w1,{kind:'search',query:'Directory'});
 assert.equal(matches.students.length,55);
 assert.equal((await api.publicCallAction(open.token,w1,{kind:'search',query:'050-999-9999'})).students.length,55);
 assert.equal((await api.publicCallAction(open.token,w1,{kind:'search',query:'x'})).students.length,0);
 await assert.rejects(api.publicCallAction(open.token,w1,{kind:'claim',studentId:'not-in-meeting'}),e=>e.status===403);
 await assert.rejects(api.publicCallAction(open.token,w1,{kind:'claim',studentId:guest2.lead.studentId}),e=>e.status===409);
 const chosen=await api.publicCallAction(open.token,w1,{kind:'claim',studentId:'directory-54'});
 assert.equal(chosen.lead.studentId,'directory-54');
 const ownRow=(await api.publicCallAction(open.token,w1,{kind:'list'})).students.find(s=>s.id==='directory-54');
 assert.equal(ownRow.inCall,true);assert.equal(ownRow.busy,false);
 students=originalStudents;
 for(const kind of ['details','update_student','invitation','team'])await assert.rejects(api.publicCallAction(open.token,w1,{kind}),e=>e.status===403);
 const attendance=await api.publicCallAction(open.token,w1,{kind:'attendance_list'});
 assert.equal(attendance.students.length,students.length);
 await assert.rejects(api.publicCallAction(open.token,w1,{kind:'attendance_update',studentId:'not-in-meeting',status:'missing'}),e=>e.status===403);
 await api.publicCallAction(open.token,w1,{kind:'attendance_update',studentId:guest1.lead.studentId,status:'missing'});
 const mark=(await db.query('SELECT status,note_text FROM attendance_records WHERE student_id=$1',[guest1.lead.studentId])).rows[0];
 assert.deepEqual(mark,{status:'missing',note_text:'Public test'});
 const batchIds=students.slice(0,3).map(student=>student.id);
 const beforeBatch=(await db.query('SELECT * FROM attendance_records ORDER BY student_id')).rows;
 for(const input of [
   {studentIds:[batchIds[0],'not-in-meeting'],status:'found'},
   {studentIds:batchIds,status:'forged'},
   {studentIds:[],status:'found'},
   {studentIds:'lead-1',status:'found'}
 ]) await assert.rejects(api.publicCallAction(open.token,w1,{kind:'attendance_update',...input}));
 assert.deepEqual((await db.query('SELECT * FROM attendance_records ORDER BY student_id')).rows,beforeBatch);
 const batch=await api.publicCallAction(open.token,w1,{kind:'attendance_update',studentIds:[...batchIds,batchIds[0]],status:'found'});
 assert.equal(batch.updatedCount,3);assert.deepEqual(batch.studentIds,batchIds);
 assert.equal((await db.query("SELECT COUNT(*)::int n FROM attendance_records WHERE student_id=ANY($1::text[]) AND status='found'",[batchIds])).rows[0].n,3);
 assert.equal((await db.query('SELECT note_text FROM attendance_records WHERE student_id=$1',[guest1.lead.studentId])).rows[0].note_text,'Public test');
 await db.query("UPDATE attendance_sessions SET is_locked=true");
 await assert.rejects(api.publicCallAction(open.token,w1,{kind:'attendance_update',studentIds:batchIds,status:'missing'}),e=>e.status===403);
 await db.query("UPDATE attendance_sessions SET is_locked=false");

 const rotated=await api.setPublicCallLink('meeting',true,manager);await assert.rejects(api.publicCallAction(open.token,w1,{kind:'claim'}),e=>e.status===403);
 for(const kind of ['list','search','dashboard','attendance_list','attendance_update'])await assert.rejects(api.publicCallAction(open.token,w1,{kind,query:'Lead'}),e=>e.status===403);
 assert.equal((await db.query("SELECT * FROM attendance_call_leads WHERE caller_key LIKE 'public:%'")).rows.length,0);
 assert((await api.publicCallState(rotated.token)).sessionId==='meeting');await api.setPublicCallLink('meeting',false,manager);await assert.rejects(api.publicCallState(rotated.token),e=>e.status===403);
 // No-answer remains claimable when all other leads are completed, even for
 // pre-deployment rows that still carry the old fifteen-minute timestamp.
 await db.query("UPDATE attendance_call_leads SET caller_key=NULL,lease_token=NULL,lease_until=NULL,outcome='completed'");
 await db.query("UPDATE attendance_call_leads SET outcome='no_answer',available_at=now()+interval '15 minutes' WHERE student_id='lead-1'");
 const retry=await api.claimAttendanceCall('meeting',a);
 assert.equal(retry.lead.studentId,'lead-1');
 await api.finishAttendanceCall('meeting',{studentId:retry.lead.studentId,token:retry.lead.token,outcome:'no_answer'},a);
 const immediate=await api.claimAttendanceCall('meeting',b);
 assert.equal(immediate.lead.studentId,'lead-1');
 assert.equal(immediate.stats.next_available_at,null);
 assert.equal((await api.claimAttendanceCall('meeting',a)).lead,null);
 await api.finishAttendanceCall('meeting',{studentId:immediate.lead.studentId,token:immediate.lead.token,outcome:'completed'},b);
 assert.equal((await api.claimAttendanceCall('meeting',a)).lead,null);
 // A newly added, never-called invitee must precede an older no-answer retry.
 // Once every invitee has one attempt, retries proceed in chronological order.
 const beforeFairness=students;
 students=[{id:'retry-old',label:'Retry',phone:'0501234567',status:'missing'},
   {id:'first-new',label:'New',phone:'0501234567',status:'missing'}];
 await db.query("INSERT INTO attendance_call_leads(session_id,student_id,outcome,available_at) VALUES('meeting','retry-old','no_answer',now()-interval '1 day')");
 await db.query("INSERT INTO attendance_call_attempts(token,session_id,student_id,caller_user_id,outcome) VALUES('fairness-old','meeting','retry-old','a','no_answer')");
 const firstContact=await api.claimAttendanceCall('meeting',a);
 assert.equal(firstContact.lead.studentId,'first-new');
 assert.equal((await api.claimAttendanceCall('meeting',a)).lead.token,firstContact.lead.token);
 await api.finishAttendanceCall('meeting',{studentId:firstContact.lead.studentId,token:firstContact.lead.token,outcome:'no_answer'},a);
 const secondRound=await api.claimAttendanceCall('meeting',a);
 assert.equal(secondRound.lead.studentId,'retry-old');
 await api.finishAttendanceCall('meeting',{studentId:secondRound.lead.studentId,token:secondRound.lead.token,outcome:'no_answer'},a);
 assert.equal((await api.claimAttendanceCall('meeting',a)).lead.studentId,'first-new');
 students=beforeFairness;
 const unlocked=await api.setPublicCallLink('meeting',true,manager);await db.query("UPDATE attendance_sessions SET is_locked=true");await assert.rejects(api.publicCallState(unlocked.token),e=>e.status===403);

});
