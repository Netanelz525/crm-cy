import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createHash} from 'node:crypto';

async function fixture() {
  const rows = new Map();
  const sql = async (parts, ...values) => {
    const text = parts.join('?'), key = values[0];
    if (text.startsWith('INSERT')) { if(!rows.has(key)) rows.set(key,{next:0}); return []; }
    if (text.startsWith('SELECT')) return rows.has(key) ? [rows.get(key)] : [];
    if (text.includes("INTERVAL '60 seconds'")) {
      const manual=values[0], account=values[1], row=rows.get(account);
      if(row.running || (row.next>Date.now() && !(manual && (!row.probed || row.probed<=Date.now()-300000))))return[];
      row.running=true;row.next=Date.now()+60000;if(manual)row.probed=Date.now();return[{account_key:account}];
    }
    if (text.includes('SET templates=')) {
      Object.assign(rows.get(values[1]),{templates:JSON.parse(values[0]),fetched_at:new Date(),next:Date.now()+21600000,running:false}); return[];
    }
    if (text.includes('last_error_code=')) { Object.assign(rows.get(values[2]),{next:Date.now()+values[0]*1000,running:false}); return[]; }
    return [];
  };
  const context=vm.createContext({Date,Number,String,Array,Object,JSON,Math,Error});
  const module=new vm.SourceTextModule(await fs.readFile(new URL('../lib/whatsapp-template-cache.js',import.meta.url),'utf8'),{context});
  const stubs={'node:crypto':{createHash},'./db':{sql,ensureDbFeature:async()=>{}}};
  await module.link(async name=>new vm.SyntheticModule(Object.keys(stubs[name]),function(){for(const[k,v]of Object.entries(stubs[name]))this.setExport(k,v);},{context}));
  await module.evaluate();return{...module.namespace,rows};
}

test('concurrent catalog requests share a lease and subsequent requests reuse persisted approved templates',async()=>{
  const f=await fixture();let calls=0,release;
  const wait=new Promise(resolve=>{release=resolve;});
  const first=f.cachedWhatsAppTemplates('account-A',async()=>{calls++;await wait;return[{name:'approved'}];});
  await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(f.cachedWhatsAppTemplates('account-A',async()=>{calls++;return[];}),/מושהית/);
  release();await first;
  const result=await f.cachedWhatsAppTemplates('account-A',async()=>{calls++;return[];});
  assert.equal(result[0].name,'approved');assert.equal(calls,1);
  await f.cachedWhatsAppTemplates('account-B',async()=>{calls++;return[];});assert.equal(calls,2);
});

test('rate limiting creates a shared cooldown instead of retrying on every page view',async()=>{
  const f=await fixture();let calls=0;
  const load=async()=>{calls++;throw Object.assign(new Error('Meta 80008'),{providerCode:80008,retrySeconds:3600});};
  await assert.rejects(f.cachedWhatsAppTemplates('account',load),/80008/);
  await assert.rejects(f.cachedWhatsAppTemplates('account',load),/מושהית/);
  assert.equal(calls,1);
});

test('recent known catalog survives a provider failure but stale catalogs expire after one day',async()=>{
  const f=await fixture();await f.cachedWhatsAppTemplates('account',async()=>[{name:'approved'}]);
  const row=[...f.rows.values()][0]; row.fetched_at=new Date(Date.now()-7*3600000);row.next=0;
  const fail=async()=>{throw Object.assign(new Error('blocked'),{retrySeconds:3600});};
  assert.equal((await f.cachedWhatsAppTemplates('account',fail))[0].name,'approved');
  row.fetched_at=new Date(Date.now()-25*3600000);
  await assert.rejects(f.cachedWhatsAppTemplates('account',fail),/מושהית/);
});

test('cooldown respects provider estimates without storing credentials or account identifiers',async()=>{
  const f=await fixture();
  assert.equal(f.templateRetrySeconds({get:()=>null},{error:{code:80008}}),3600);
  assert.equal(f.templateRetrySeconds({get:name=>name==='x-business-use-case-usage'?JSON.stringify({account:[{estimated_time_to_regain_access:90}]}):null},{error:{code:80008}}),5400);
  await f.cachedWhatsAppTemplates('https://example/account/templates',async()=>[]);
  assert.match([...f.rows.keys()][0],/^[a-f0-9]{64}$/);
});

test('explicit manual probe can check recovery during cooldown, at most once in five minutes',async()=>{
  const f=await fixture();let calls=0;
  const blocked=async()=>{calls++;throw Object.assign(new Error('Meta 80008'),{providerCode:80008,retrySeconds:3600});};
  await assert.rejects(f.cachedWhatsAppTemplates('account',blocked),/80008/);
  await assert.rejects(f.cachedWhatsAppTemplates('account',blocked,{manualProbe:true}),/80008/);
  await assert.rejects(f.cachedWhatsAppTemplates('account',blocked,{manualProbe:true}),/מושהית/);
  assert.equal(calls,2);
  [...f.rows.values()][0].probed=Date.now()-301000;
  const recovered=await f.cachedWhatsAppTemplates('account',async()=>{calls++;return[{name:'approved'}];},{manualProbe:true});
  assert.equal(recovered[0].name,'approved');assert.equal(calls,3);
  assert.equal((await f.cachedWhatsAppTemplates('account',blocked))[0].name,'approved');
});
