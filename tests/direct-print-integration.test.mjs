import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { PDFDocument } from 'pdf-lib';
async function fixture({reject=false}={}) {
 const db=new PGlite();
 await db.exec(`CREATE TABLE app_users(clerk_user_id TEXT PRIMARY KEY,display_name TEXT,email TEXT); INSERT INTO app_users VALUES('user','Tester','test@example.com');
 CREATE TABLE print_jobs(id TEXT PRIMARY KEY,file_name TEXT,content_type TEXT,file_size_bytes INT,output_mode TEXT,source_type TEXT,source_id TEXT,source_metadata_json JSONB,copies INT,print_plan TEXT,page_count INT,credit_pages_charged INT,file_base64 TEXT,file_storage TEXT,r2_object_key TEXT,status TEXT,uploaded_by_user_id TEXT,created_at TIMESTAMPTZ,printed_page_count INT,queue_published_at TIMESTAMPTZ,queue_publish_error TEXT,queue_message_id TEXT,queue_lease_id TEXT,queue_lease_claimed_at TIMESTAMPTZ,queue_acknowledged_at TIMESTAMPTZ,queue_ack_error TEXT,claimed_by_token_id TEXT,claimed_at TIMESTAMPTZ,completed_at TIMESTAMPTZ,receipt_sent_at TIMESTAMPTZ,receipt_email_id TEXT,receipt_error TEXT);`);
 const sql=async(parts,...values)=>(await db.query(parts.reduce((q,p,i)=>q+(i?'$'+i:'')+p,''),values)).rows;
 const pdf=await PDFDocument.create();for(let i=0;i<5;i++)pdf.addPage();const buffer=Buffer.from(await pdf.save());
 const events=[];const noop=async()=>{};const context=vm.createContext({Buffer,Date,console});
 const stubs={
 'node:crypto':{default:{randomUUID:()=> 'fixture-job'}},'pdf-lib':{PDFDocument},
 './direct-print.mjs':{submitDirectPrint:async request=>{events.push('print');assert.equal(request.contentType,'application/pdf');if(reject){const e=Error('unclear');e.deliveryUnknown=true;throw e;}return {providerJobId:'server-job',pageCount:5};}},
 './announcement-converter':{convertAnnouncementDocxToPdf:async()=>{events.push('convert');return buffer;}},
 './cloudflare-queue':{ackPrintQueueMessage:noop,isPrintQueueConfigured:()=>false,publishPrintJobToQueue:()=>{throw Error('Must not publish');},pullPrintJobFromQueue:noop,retryPrintQueueMessage:noop},
 './announcement-signature-links':{revokeAnnouncementSignatureLinksForPrintJob:noop},
 './db':{initDb:noop,sql},
 './r2':{deleteObjectFromR2:noop,getObjectBytesFromR2:noop,isR2Configured:()=>false,uploadBufferToR2:noop},
 './resend':{buildResendFromAddress:()=> 'test@example.com',sendResendEmail:async()=>{events.push('email');return {id:'mail'};}}
 };
 const module=new vm.SourceTextModule(await fs.readFile(new URL('../lib/print-jobs.js',import.meta.url),'utf8'),{context});
 await module.link(async name=>{const values=stubs[name];assert(values, name);return new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v]of Object.entries(values))this.setExport(k,v);},{context});});await module.evaluate();
 return {db,sql,events,buffer,create:options=>module.namespace.createPrintJobFromBuffer({buffer,fileName:'fixture.pdf',contentType:'application/pdf',printPlan:'duplex-bw',copies:1,user:{is_super_admin:true},uploadedByUserId:'user',...options})};
}
test('accepted direct printing persists provider ID, sends receipt, completes and erases file without queue publication',async()=>{
 const f=await fixture();try{const job=await f.create();assert.equal(job.status,'completed');assert.equal(job.pageCount,5);assert.equal(job.sourceMetadata.directDelivery.providerJobId,'server-job');const [row]=await f.sql`SELECT * FROM print_jobs`;assert.equal(row.file_base64,'');assert.equal(row.queue_published_at,null);assert.deepEqual(f.events,['print','email']);}finally{await f.db.close();}
});
test('Word conversion happens before direct delivery; both receive actual PDF data',async()=>{
 const f=await fixture();try{const job=await f.create({buffer:Buffer.from('dummy-word'),fileName:'fixture.docx',contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});assert.equal(job.pageCount,5);assert.deepEqual(f.events,['convert','print','email']);}finally{await f.db.close();}
});
test('conversion-only emails the document and never prints',async()=>{
 const f=await fixture();try{const job=await f.create({buffer:Buffer.from('dummy-word'),fileName:'fixture.docx',printPlan:'convert-pdf'});assert.equal(job.status,'completed');assert.deepEqual(f.events,['convert','email']);}finally{await f.db.close();}
});
test('uncertain physical delivery retains file and never completes or sends success mail',async()=>{
 const f=await fixture({reject:true});try{await assert.rejects(f.create());const [row]=await f.sql`SELECT * FROM print_jobs`;assert.equal(row.status,'delivery_unknown');assert(row.file_base64.length>0);assert.equal(row.completed_at,null);assert.deepEqual(f.events,['print']);}finally{await f.db.close();}
});
