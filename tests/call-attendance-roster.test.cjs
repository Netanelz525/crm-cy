const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');

// Exercise the real component's handlers with deterministic hooks and an isolated API.
function harness(initialStatus='', failure=false) {
 const state=[],effects=[],requests=[];let cursor=0,mounted=false,tree;
 const react={useState(initial){const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return [state[i],value=>{state[i]=typeof value==='function'?value(state[i]):value;}];},useRef(initial){const [value]=react.useState(()=>({current:initial}));return value;},useEffect(effect){if(!mounted)effects.push(effect);}};
 const jsx=(type,props,key)=>({type,props:props||{},key});
 const code=ts.transpileModule(fs.readFileSync(require.resolve('../app/call-desk/attendance/call-attendance-roster.jsx'),'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};new Function('require','exports',code)(name=>name==='react'?react:{jsx,jsxs:jsx},exports);
 const students=[{id:'a',name:'Alpha',status:'found',classLabel:'A'},{id:'b',name:'Beta',status:'missing',classLabel:'B'},{id:'c',name:'Gamma',status:'available',classLabel:'A'}];
 const request=async body=>{requests.push(body);if(body.kind==='attendance_list')return {students,statusOptions:[['found','נמצא'],['missing','לא נמצא'],['available','זמין']]};if(failure)throw Error('שמירה נכשלה');return {status:body.status,studentIds:body.studentIds};};
 const render=()=>{cursor=0;tree=exports.default({title:'Test',request,initialStatus,onBack(){}});mounted=true;return tree;};
 const nodes=()=>{const all=[];function walk(node){if(!node||typeof node!=='object')return;if(Array.isArray(node)){node.forEach(walk);return;}all.push(node);walk(node.props?.children);}walk(tree);return all;};
 const find=predicate=>{const node=nodes().find(predicate);assert(node,'Expected control missing');return node;};
 const text=node=>typeof node==='string'||typeof node==='number'?String(node):Array.isArray(node)?node.map(text).join(''):text(node?.props?.children||'');
 render();const ready=Promise.all(effects.map(effect=>effect()));
 return {requests,render,ready,find,text,nodes,change:async(node,value)=>{await node.props.onChange({target:{value,checked:value}});render();}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('multiple status filters include either status and clear hidden selections',async()=>{
 const h=harness('missing,found');await h.ready;await settle();h.render();
 assert.equal(h.nodes().filter(n=>n.type==='li').length,2);
 await h.change(h.find(n=>n.props['aria-label']==='בחר את Alpha'),true);
 assert(h.nodes().some(n=>h.text(n)==='נבחרו 1 תלמידים'));
 const filter=h.find(n=>n.type==='fieldset');const available=filter.props.children.flat().find(n=>n?.key==='available');
 await h.change(available.props.children[0],true);
 assert.equal(h.nodes().filter(n=>n.type==='li').length,3);
 assert(h.nodes().some(n=>h.text(n)==='נבחרו 0 תלמידים'));
});
test('select-all updates only the currently filtered students in a single request',async()=>{
 const h=harness('missing,found');await h.ready;await settle();h.render();
 const label=h.find(n=>n.type==='label'&&h.text(n).startsWith('בחר את כל התלמידים בתצוגה'));
 await h.change(label.props.children[0],true);
 const select=h.find(n=>n.type==='label'&&h.text(n).startsWith('סטטוס לעדכון מרוכז')).props.children[1];
 await h.change(select,'available');
 await h.find(n=>n.type==='button'&&h.text(n)==='עדכן 2 תלמידים').props.onClick();
 h.render();const writes=h.requests.filter(r=>r.kind==='attendance_update');assert.equal(writes.length,1);assert.deepEqual(writes[0].studentIds,['a','b']);assert.equal(writes[0].status,'available');
});

test('a rejected bulk save keeps the selection and reports the failure',async()=>{
 const h=harness('missing',true);await h.ready;await settle();h.render();
 await h.change(h.find(n=>n.props['aria-label']==='בחר את Beta'),true);
 await h.change(h.find(n=>n.type==='label'&&h.text(n).startsWith('סטטוס לעדכון מרוכז')).props.children[1],'found');
 await h.find(n=>n.type==='button'&&h.text(n)==='עדכן 1 תלמידים').props.onClick();h.render();
 assert.equal(h.find(n=>n.props.role==='alert').props.children,'שמירה נכשלה');
 assert.equal(h.find(n=>n.props['aria-label']==='בחר את Beta').props.checked,true);
 assert.equal(h.nodes().filter(n=>n.type==='li').length,1);
});
