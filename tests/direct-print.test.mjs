import test from 'node:test';
import assert from 'node:assert/strict';
import { directPrintPlan, submitDirectPrint } from '../lib/direct-print.mjs';
const request = { buffer: Buffer.from('%PDF-test'), fileName: 'test.pdf', contentType: 'application/pdf', printPlan: 'duplex-bw', copies: 2, jobId: 'test-id' };
const env = { BOOKLET_PRINTER_API_KEY: 'test-only-secret' };
test('all ten print plans map to the server contract; conversion cannot print', () => {
 for (const plan of ['booklet','duplex','corner-staple','single-a4','single-a3']) {
  assert.equal(directPrintPlan(`${plan}-bw`), plan);
  assert.equal(directPrintPlan(`${plan}-color`),`${plan}-color`);
 }
 assert.throws(()=>directPrintPlan('convert-pdf'));
});
test('uses existing conversion token, multipart body and one stable external identifier', async () => {
 let calls=0;
 const result=await submitDirectPrint(request,{env,fetchImpl:async(url,options)=>{
  calls++;
  assert.equal(url,'https://unifi.kfilter.net/booklet-printer/api/print');
  assert.equal(options.headers.Authorization,'Bearer test-only-secret');
  assert.equal(options.headers['Content-Type'],undefined);
  assert.equal(options.redirect,'error');
  assert.equal(options.body.get('print_plan'),'duplex');
  assert.equal(options.body.get('copies'),'2');
  assert.equal(options.body.get('job_id'),'crm-test-id');
  assert.equal(await options.body.get('file').text(),'%PDF-test');
  return Response.json({job_id:'printer-42',pages:5,status:'queued'},{status:202});
 }});
 assert.equal(result.providerJobId,'printer-42');assert.equal(result.pageCount,5);assert.equal(calls,1);
});
for (const [name,reply] of [
 ['timeout',()=>{throw new TypeError('connection reset');}],
 ['HTML login',()=>new Response('<html>sign in</html>')],
 ['missing job ID',()=>Response.json({ok:true},{status:202})],
 ['server error',()=>Response.json({error:'temporary'},{status:503})],
 ['failed acceptance',()=>Response.json({id:'x',status:'failed'},{status:202})]
]) test(`${name} stays uncertain and is never automatically retried`,async()=>{
 let calls=0;
 await assert.rejects(submitDirectPrint(request,{env,fetchImpl:async()=>{calls++;return reply();}}),error=>error.deliveryUnknown===true);
 assert.equal(calls,1);
});
test('explicit authorization failure is rejected, not a successful print',async()=>{
 await assert.rejects(submitDirectPrint(request,{env,fetchImpl:async()=>new Response('',{status:401})}),error=>error.rejected===true);
});
test('missing key fails before touching the network',async()=>{
 let calls=0;await assert.rejects(submitDirectPrint(request,{env:{},fetchImpl:async()=>{calls++;}}));assert.equal(calls,0);
});
