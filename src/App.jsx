import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { db as firestore } from "./firebase";
import { doc, onSnapshot, setDoc, updateDoc, deleteField, arrayUnion, arrayRemove, FieldPath } from "firebase/firestore";

const PAL=[
  {bg:"#DBEAFE",text:"#1E40AF",border:"#93C5FD",light:"#EFF6FF"},
  {bg:"#D1FAE5",text:"#065F46",border:"#6EE7B7",light:"#ECFDF5"},
  {bg:"#FEF3C7",text:"#92400E",border:"#FCD34D",light:"#FFFBEB"},
  {bg:"#EDE9FE",text:"#4C1D95",border:"#C4B5FD",light:"#F5F3FF"},
  {bg:"#FFE4E6",text:"#9F1239",border:"#FCA5A5",light:"#FFF1F2"},
  {bg:"#CFFAFE",text:"#164E63",border:"#67E8F9",light:"#ECFEFF"},
];
const DAYS=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const MONTHS=["January","February","March","April","May","June","July","August","September","October","November","December"];
const MS=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const T=new Date();
const CY=T.getFullYear(),CM=T.getMonth();
const STORE="ssp_v6";
const DPW="Admin_123";

const dim=(m,y)=>new Date(y,m+1,0).getDate();
const dayI=(y,m,d)=>{const r=new Date(y,m,d).getDay();return r===0?6:r-1;};
const dKey=(y,m,d,s)=>`${y}-${String(m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}__${s}`;
const isToday=(y,m,d)=>{const n=new Date();return y===n.getFullYear()&&m===n.getMonth()&&d===n.getDate();};
const inr=n=>{const v=Number(n||0);return(v<0?"-₹":"₹")+Math.abs(v).toLocaleString("en-IN",{maximumFractionDigits:2});};
const num=n=>Number(n||0);
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const clrI=i=>PAL[((i%PAL.length)+PAL.length)%PAL.length];
const clrN=(name,cos)=>{const i=cos.findIndex(c=>c.name===name);return clrI(i>=0?i:0);};
const pad=n=>String(n).padStart(2,"0");
// Date-only strings ("YYYY-MM-DD") are handled as local dates so the time zone can't shift the day.
const pDate=s=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(s||"");return m?new Date(+m[1],m[2]-1,+m[3]):new Date(s);};
const fdate=s=>{if(!s)return"—";const d=pDate(s);return isNaN(d)?String(s):d.toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"});};
const t0=()=>{const d=new Date();return`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;};
const inMonth=(s,y,m)=>String(s||"").startsWith(`${y}-${pad(m+1)}-`);
const gstRate=c=>{const v=c?.gstPct;return v===undefined||v===null||v===""||isNaN(Number(v))?18:Number(v);};
const payKey=(sid,key)=>`${sid}__${key}`;
const esc=v=>String(v??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const staffName=p=>p?.name||"Deleted staff";
const billKey=(cid,y,m)=>`${cid}__${y}-${pad(m+1)}`;
// A salary slip's status comes from its shifts, so it always matches the Payments page.
function slipStatus(db,sid,y,m){
  const st=[];
  for(let d=1;d<=dim(m,y);d++)["Day","Night"].forEach(sh=>{const k=dKey(y,m,d,sh);if((db.assignments[sid]||{})[k]?.company)st.push({key:payKey(sid,k),status:db.payments[payKey(sid,k)]?.status||"Pending"});});
  const status=!st.length?null:st.every(x=>x.status==="Paid")?"Paid":st.every(x=>x.status==="Pending")?"Unpaid":"Partially Paid";
  return{status,shifts:st};
}
// A company bill is only fully paid if the amount received still matches its total.
function billStatus(db,cid,y,m,total){
  const rec=db.billPayments[billKey(cid,y,m)];
  const received=num(rec?.amount);
  const status=!rec?"Unpaid":received>=total?"Paid":"Partially Paid";
  return{status,received,balance:Math.max(total-received,0),date:rec?.date||""};
}
const pk=(sid,cn)=>`${sid}__${cn}`;
const getRate=(db,sid,cn)=>{const v=db.staffPayRates[pk(sid,cn)];return v!==undefined?v:"";};
const saveDB=d=>{try{localStorage.setItem(STORE,JSON.stringify(d));}catch{}};
const loadDB=()=>{try{const v=localStorage.getItem(STORE);return v?JSON.parse(v):null;}catch{return null;}};

const SEED={
  password:DPW,
  staff:[
    {id:"s1",name:"Alice",designation:"Supervisor",phone:""},
    {id:"s2",name:"Bob",designation:"Operator",phone:""},
    {id:"s3",name:"Carol",designation:"Guard",phone:""},
    {id:"s4",name:"David",designation:"Technician",phone:""},
  ],
  companies:[
    {id:"c1",name:"Acme Corp",gst:false,gstPct:18},
    {id:"c2",name:"Globex",gst:true,gstPct:18},
    {id:"c3",name:"Initech",gst:false,gstPct:18},
  ],
  staffPayRates:{},
  assignments:{},
  advances:[],penalties:[],remarks:[],payments:{},billPayments:{},
};

function merge(raw){
  return{
    ...SEED,...raw,
    staff:Array.isArray(raw.staff)?raw.staff:SEED.staff,
    companies:Array.isArray(raw.companies)?raw.companies:SEED.companies,
    staffPayRates:raw.staffPayRates||{},
    assignments:raw.assignments||{},
    advances:Array.isArray(raw.advances)?raw.advances:[],
    penalties:Array.isArray(raw.penalties)?raw.penalties:[],
    remarks:Array.isArray(raw.remarks)?raw.remarks:[],
    payments:raw.payments||{},
    billPayments:raw.billPayments||{},
    password:raw.password||DPW,
  };
}

/* ── Sync: send only what changed, so two devices don't overwrite each other's work ── */
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function diffDB(prev,next){
  const out=[];
  const walk=(a={},b={},path,depth)=>{
    new Set([...Object.keys(a),...Object.keys(b)]).forEach(k=>{
      if(!(k in b))out.push([new FieldPath(...path,k),deleteField()]);
      else if(!same(a[k],b[k])){
        if(depth>1&&a[k])walk(a[k],b[k],[...path,k],depth-1);
        else out.push([new FieldPath(...path,k),b[k]]);
      }
    });
  };
  walk(prev.assignments,next.assignments,["assignments"],2);
  walk(prev.payments,next.payments,["payments"],1);
  walk(prev.billPayments,next.billPayments,["billPayments"],1);
  walk(prev.staffPayRates,next.staffPayRates,["staffPayRates"],1);
  ["advances","penalties","remarks"].forEach(f=>{
    const old=new Map(prev[f].map(x=>[x.id,x])),cur=new Map(next[f].map(x=>[x.id,x]));
    const added=next[f].filter(x=>!old.has(x.id)),removed=prev[f].filter(x=>!cur.has(x.id));
    const edited=next[f].some(x=>old.has(x.id)&&!same(old.get(x.id),x));
    if(edited||(added.length&&removed.length))out.push([new FieldPath(f),next[f]]);
    else if(added.length)out.push([new FieldPath(f),arrayUnion(...added)]);
    else if(removed.length)out.push([new FieldPath(f),arrayRemove(...removed)]);
  });
  ["staff","companies","password"].forEach(f=>{if(!same(prev[f],next[f]))out.push([new FieldPath(f),next[f]]);});
  return out;
}

const S={
  card:{background:"#fff",borderRadius:14,border:"1px solid #E2E8F0",padding:16,boxShadow:"0 1px 3px rgba(0,0,0,0.04)"},
  inp:{fontSize:13,padding:"8px 10px",borderRadius:8,border:"1px solid #E2E8F0",background:"#fff",color:"#0F172A",outline:"none",width:"100%",boxSizing:"border-box"},
  lbl:{fontSize:11,fontWeight:700,color:"#64748B",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:4,display:"block"},
  btn:(bg="#3B82F6",fg="#fff")=>({padding:"8px 16px",borderRadius:8,border:"none",background:bg,color:fg,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap"}),
  thc:{padding:"8px 12px",fontSize:11,fontWeight:700,color:"#64748B",textAlign:"left",border:"1px solid #F1F5F9",whiteSpace:"nowrap",background:"#F8FAFC"},
  tdc:(x={})=>({padding:"7px 12px",fontSize:13,border:"1px solid #F1F5F9",...x}),
};

function downloadCSV(filename,rows){
  const cell=c=>{
    let v=String(c??"");
    // Stop spreadsheet apps from running user text as a formula.
    if(typeof c==="string"&&/^[=+\-@\t\r]/.test(v)&&!/^[+-]?[\d\s]+$/.test(v))v="'"+v;
    return`"${v.replace(/"/g,'""')}"`;
  };
  const csv=rows.map(r=>r.map(cell).join(",")).join("\r\n");
  const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"}); // BOM: Excel then reads ₹ and Indian-language names correctly
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=url;a.download=filename.replace(/[\\/:*?"<>|]+/g,"-");
  document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function printDoc(html){
  const w=window.open("","_blank","width=850,height=750");
  if(!w){window.alert("Please allow pop-ups for this site to print.");return;}
  w.document.write(`<!DOCTYPE html><html><head><title>Document</title>
  <style>
    body{font-family:system-ui,sans-serif;padding:32px;color:#0F172A;max-width:750px;margin:0 auto;}
    table{width:100%;border-collapse:collapse;margin:12px 0;}
    th,td{padding:8px 12px;border:1px solid #E2E8F0;text-align:left;font-size:13px;}
    th{background:#F8FAFC;font-weight:700;color:#64748B;}
    .header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;padding-bottom:16px;border-bottom:2px solid #E2E8F0;}
    .title{font-size:22px;font-weight:800;color:#1E40AF;}
    .sub{font-size:13px;color:#64748B;margin-top:4px;}
    .row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #F1F5F9;font-size:14px;}
    .net{font-size:20px;font-weight:800;padding:14px 16px;border-radius:10px;margin-top:16px;text-align:center;}
    @media print{button{display:none!important;}}
  </style></head><body>${html}
  <br/><button onclick="window.print()" style="padding:10px 24px;background:#3B82F6;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;">🖨️ Print / Save PDF</button>
  </body></html>`);
  w.document.close();
}

/* ── Primitives ── */
function Modal({title,onClose,children,width=480}){
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(15,23,42,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16}}>
      <div style={{...S.card,width:"100%",maxWidth:width,maxHeight:"90vh",overflowY:"auto",padding:24}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20}}>
          <h3 style={{margin:0,fontSize:16,fontWeight:700}}>{title}</h3>
          <button onClick={onClose} style={{background:"none",border:"none",cursor:"pointer",fontSize:22,color:"#94A3B8",padding:0}}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}
function Toast({msg,type}){
  return <div style={{position:"fixed",bottom:24,left:"50%",transform:"translateX(-50%)",background:type==="error"?"#991B1B":"#166534",color:"#fff",padding:"10px 20px",borderRadius:20,fontSize:13,fontWeight:600,zIndex:2000,pointerEvents:"none"}}>{type==="error"?"✕ ":"✓ "}{msg}</div>;
}
function PayBadge({status}){
  const m={Paid:["#DCFCE7","#166534","#86EFAC"],Pending:["#FEF3C7","#92400E","#FCD34D"],"Partially Paid":["#DBEAFE","#1E40AF","#93C5FD"],Unpaid:["#FEF2F2","#DC2626","#FECACA"]};
  const [bg,color,border]=m[status]||m.Pending;
  return <span style={{background:bg,color,border:`1px solid ${border}`,borderRadius:6,padding:"2px 8px",fontSize:11,fontWeight:600}}>{status}</span>;
}
function AbsBadge({worked,isWeekend}){
  if(worked) return <span style={{background:"#DCFCE7",color:"#166534",border:"1px solid #86EFAC",borderRadius:6,padding:"2px 8px",fontSize:11,fontWeight:600}}>Present</span>;
  if(isWeekend) return <span style={{background:"#F1F5F9",color:"#94A3B8",borderRadius:6,padding:"2px 8px",fontSize:11}}>Weekend</span>;
  return <span style={{background:"#FEF2F2",color:"#DC2626",border:"1px solid #FECACA",borderRadius:6,padding:"2px 8px",fontSize:11}}>Absent</span>;
}
function CoBadge({col,label}){return <span style={{background:col.bg,color:col.text,border:`1px solid ${col.border}`,borderRadius:6,padding:"2px 8px",fontSize:11,fontWeight:600}}>{label}</span>;}
function GstBadge({gst}){
  return gst
    ?<span style={{background:"#DCFCE7",color:"#166534",border:"1px solid #86EFAC",borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:700}}>GST</span>
    :<span style={{background:"#F1F5F9",color:"#64748B",border:"1px solid #E2E8F0",borderRadius:4,padding:"1px 6px",fontSize:10,fontWeight:600}}>Non-GST</span>;
}
function FR({label,children}){return <div style={{marginBottom:14}}><label style={S.lbl}>{label}</label>{children}</div>;}
function SC({onCancel,onSave,saveLabel="Save",saveColor="#3B82F6"}){
  return(
    <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:4}}>
      <button onClick={onCancel} style={S.btn("#F1F5F9","#475569")}>Cancel</button>
      <button onClick={onSave} style={S.btn(saveColor)}>{saveLabel}</button>
    </div>
  );
}
function SearchBar({value,onChange,placeholder="Search…"}){
  return(
    <div style={{position:"relative",flex:1,minWidth:180}}>
      <span style={{position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",fontSize:14,color:"#94A3B8"}}>🔍</span>
      <input value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder} style={{...S.inp,paddingLeft:32}}/>
    </div>
  );
}

function PaidToggle({label,status,detail,onPaid,onUnpaid}){
  const opt=(text,active,color,onClick)=><button onClick={onClick} disabled={active} aria-pressed={active} style={{...S.btn(active?color:"#F1F5F9",active?"#fff":"#475569"),cursor:active?"default":"pointer",minWidth:90}}>{text}</button>;
  return(
    <div style={{...S.card,marginBottom:16,display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}>
      <div style={{flex:1,minWidth:180}}>
        <div style={{display:"flex",alignItems:"center",gap:8,fontSize:14,fontWeight:700}}>{label}<PayBadge status={status}/></div>
        {detail&&<div style={{fontSize:12,color:"#64748B",marginTop:4}}>{detail}</div>}
      </div>
      {opt("✓ Paid",status==="Paid","#166534",onPaid)}
      {opt("✕ Unpaid",status==="Unpaid","#DC2626",onUnpaid)}
    </div>
  );
}

/* ── Sidebar ── */
function SideNav({page,setPage,onLogout,syncing,offline}){
  const nav=[
    {id:"dashboard",icon:"🏠",label:"Dashboard"},
    {id:"schedule",icon:"📅",label:"Schedule"},
    {id:"staff",icon:"👥",label:"Staff"},
    {id:"salary",icon:"🧾",label:"Salary Slip"},
    {id:"bills",icon:"📄",label:"Company Bills"},
    {id:"advances",icon:"💵",label:"Advances"},
    {id:"penalties",icon:"⚠️",label:"Penalties"},
    {id:"remarks",icon:"👔",label:"Dress & Remarks"},
    {id:"payments",icon:"💳",label:"Payments"},
    {id:"settings",icon:"⚙️",label:"Settings"},
  ];
  const active=["attendance","staff"].includes(page)?"staff":page;
  return(
    <div style={{width:200,background:"#fff",borderRight:"1px solid #E2E8F0",display:"flex",flexDirection:"column",flexShrink:0}}>
      <div style={{padding:"18px 16px",borderBottom:"1px solid #F1F5F9"}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <div style={{background:"linear-gradient(135deg,#3B82F6,#6366F1)",borderRadius:8,padding:"6px 7px",fontSize:16,lineHeight:1}}>📋</div>
          <div>
            <div style={{fontSize:13,fontWeight:700,color:"#0F172A"}}>Staff Pro</div>
            <div style={{display:"flex",alignItems:"center",gap:4,marginTop:2}}>
              <span style={{width:6,height:6,borderRadius:"50%",background:offline?"#EF4444":syncing?"#F59E0B":"#22C55E",display:"inline-block"}}/>
              <span style={{fontSize:9,color:"#94A3B8"}}>{offline?"Offline (read-only)":syncing?"Syncing…":"Live"}</span>
            </div>
          </div>
        </div>
      </div>
      <div style={{flex:1,padding:8,overflowY:"auto"}}>
        {nav.map(n=>(
          <button key={n.id} onClick={()=>setPage(n.id)} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"9px 10px",borderRadius:8,border:"none",background:active===n.id?"#EFF6FF":"transparent",color:active===n.id?"#1D4ED8":"#475569",cursor:"pointer",fontSize:13,fontWeight:active===n.id?600:400,marginBottom:2,textAlign:"left"}}>
            <span style={{fontSize:16}}>{n.icon}</span>{n.label}
          </button>
        ))}
      </div>
      <div style={{padding:8,borderTop:"1px solid #F1F5F9"}}>
        <button onClick={onLogout} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"9px 10px",borderRadius:8,border:"none",background:"transparent",color:"#EF4444",cursor:"pointer",fontSize:13,fontWeight:500}}>
          <span>🚪</span>Logout
        </button>
      </div>
    </div>
  );
}

/* ── Login ── */
function LoginPage({dbState,onAuth}){
  const [pw,setPw]=useState("");const [err,setErr]=useState("");const [show,setShow]=useState(false);
  const submit=()=>{if(pw===(dbState.password||DPW))onAuth();else{setErr("Incorrect password.");setPw("");}};
  return(
    <div style={{minHeight:"100vh",background:"linear-gradient(135deg,#0F172A,#1E3A5F)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
      <div style={{background:"#fff",borderRadius:20,padding:40,width:"100%",maxWidth:400,boxShadow:"0 20px 60px rgba(0,0,0,0.3)"}}>
        <div style={{textAlign:"center",marginBottom:28}}>
          <div style={{fontSize:48,marginBottom:8}}>📋</div>
          <h1 style={{margin:0,fontSize:22,fontWeight:800,color:"#0F172A"}}>Staff Scheduler Pro</h1>
          <p style={{margin:"6px 0 0",fontSize:14,color:"#64748B"}}>Enter password to continue</p>
        </div>
        <label style={S.lbl}>Password</label>
        <div style={{position:"relative",marginBottom:16}}>
          <input type={show?"text":"password"} value={pw} onChange={e=>{setPw(e.target.value);setErr("");}} onKeyDown={e=>e.key==="Enter"&&submit()} style={{...S.inp,paddingRight:40}} placeholder="••••••••" autoFocus/>
          <button onClick={()=>setShow(v=>!v)} style={{position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:16,color:"#94A3B8"}}>{show?"🙈":"👁️"}</button>
        </div>
        {err&&<p style={{color:"#DC2626",fontSize:13,margin:"0 0 12px"}}>{err}</p>}
        <button onClick={submit} style={{...S.btn(),width:"100%",padding:"11px 16px",fontSize:15}}>Unlock App</button>
      </div>
    </div>
  );
}

/* ── Root App ── */
export default function App(){
  const [authed,setAuthed]=useState(false);
  const [dbState,setDbState]=useState(null);
  const [page,setPage]=useState("dashboard");
  const [toast,setToast]=useState(null);
  const [atPerson,setAtPerson]=useState(null);
  const [pending,setPending]=useState(0);
  const [offline,setOffline]=useState(false);
  const [loadError,setLoadError]=useState("");
  const dbRef=useRef(null);
  const offlineRef=useRef(false);
  const toastTimer=useRef(null);

  const apply=useCallback(d=>{dbRef.current=d;setDbState(d);},[]);
  const markOffline=useCallback(v=>{offlineRef.current=v;setOffline(v);},[]);

  const toast$=useCallback((msg,type="success")=>{
    if(offlineRef.current&&type==="success")return; // nothing was saved, so don't claim it was
    clearTimeout(toastTimer.current);
    setToast({msg,type});
    toastTimer.current=setTimeout(()=>setToast(null),2600);
  },[]);

  useEffect(()=>{
    const ref=doc(firestore,"scheduler","shared");
    const showCached=()=>{const raw=loadDB();if(!raw)return false;markOffline(true);apply(merge(raw));return true;};
    const unsub=onSnapshot(ref,{includeMetadataChanges:true},
      snap=>{
        if(snap.exists()){const d=merge(snap.data());markOffline(false);saveDB(d);apply(d);}
        // "Missing" from the local cache only means we are offline. Seed only when the server confirms it,
        // otherwise sample data could overwrite the real database.
        else if(snap.metadata.fromCache){if(!dbRef.current)showCached();}
        else{markOffline(false);setDoc(ref,SEED).catch(e=>setLoadError(e.message));apply(merge(SEED));}
      },
      e=>{console.error("Load error:",e);if(!showCached())setLoadError(e.message);else markOffline(true);}
    );
    return()=>unsub();
  },[apply,markOffline]);

  const update=useCallback(async(next,{replace=false}={})=>{
    if(offlineRef.current){toast$("Offline: change not saved. Reload to reconnect.","error");return;}
    const changes=replace?null:diffDB(dbRef.current,next);
    if(changes&&!changes.length)return;
    apply(next);
    saveDB(next);
    setPending(n=>n+1);
    try{
      const ref=doc(firestore,"scheduler","shared");
      if(replace)await setDoc(ref,next);
      else await updateDoc(ref,...changes.flat());
    }catch(e){console.error("Sync error:",e);toast$("Could not save to server","error");}
    finally{setPending(n=>n-1);}
  },[apply,toast$]);

  const openAtt=useCallback(p=>{setAtPerson(p.id);setPage("attendance");},[]);

  if(!dbState&&loadError)return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",fontFamily:"system-ui",color:"#64748B",flexDirection:"column",gap:12,padding:16,textAlign:"center"}}>
      <div>Could not connect to the database.</div>
      <div style={{fontSize:12}}>{loadError}</div>
      <button onClick={()=>window.location.reload()} style={S.btn()}>Retry</button>
    </div>
  );
  if(!dbState)return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",fontFamily:"system-ui",color:"#64748B",flexDirection:"column",gap:12}}>
      <div style={{width:32,height:32,border:"3px solid #E2E8F0",borderTopColor:"#3B82F6",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      Connecting to database…
    </div>
  );
  if(!authed)return <LoginPage dbState={dbState} onAuth={()=>setAuthed(true)}/>;

  const views={
    dashboard:<DashPage dbState={dbState} setPage={setPage} openAtt={openAtt}/>,
    schedule:<SchedPage dbState={dbState} update={update} toast$={toast$}/>,
    staff:<StaffPage dbState={dbState} update={update} toast$={toast$} openAtt={openAtt}/>,
    attendance:<AttPage dbState={dbState} person={dbState.staff.find(p=>p.id===atPerson)} onBack={()=>setPage("staff")}/>,
    salary:<SalaryPage dbState={dbState} update={update} toast$={toast$}/>,
    bills:<BillsPage dbState={dbState} update={update} toast$={toast$}/>,
    advances:<AdvPage dbState={dbState} update={update} toast$={toast$}/>,
    penalties:<PenPage dbState={dbState} update={update} toast$={toast$}/>,
    remarks:<RemPage dbState={dbState} update={update} toast$={toast$}/>,
    payments:<PayPage dbState={dbState} update={update} toast$={toast$}/>,
    settings:<SetPage dbState={dbState} update={update} toast$={toast$} onLogout={()=>setAuthed(false)}/>,
  };

  return(
    <div style={{display:"flex",height:"100vh",fontFamily:"system-ui,-apple-system,sans-serif",background:"#F8FAFC",overflow:"hidden"}}>
      <SideNav page={page} setPage={setPage} onLogout={()=>setAuthed(false)} syncing={pending>0} offline={offline}/>
      <div style={{flex:1,overflow:"auto"}}>{views[page]||views.dashboard}</div>
      {toast&&<Toast msg={toast.msg} type={toast.type}/>}
    </div>
  );
}

/* ── Dashboard ── */
function DashPage({dbState,setPage,openAtt}){
  const db=dbState;
  const totalAdv=db.advances.reduce((a,x)=>a+num(x.amount),0);
  const totalPen=db.penalties.reduce((a,x)=>a+num(x.amount),0);
  // Count real shifts: a shift with no payment record yet is still pending.
  const shiftKeys=db.staff.flatMap(p=>Object.entries(db.assignments[p.id]||{}).filter(([,v])=>v?.company).map(([k])=>payKey(p.id,k)));
  const paidCt=shiftKeys.filter(k=>db.payments[k]?.status==="Paid").length;
  const pendCt=shiftKeys.filter(k=>(db.payments[k]?.status||"Pending")==="Pending").length;
  const shiftCt=shiftKeys.length;
  const cards=[
    {icon:"👥",label:"Staff",value:db.staff.length,color:"#3B82F6",bg:"#EFF6FF",page:"staff"},
    {icon:"🏢",label:"Companies",value:db.companies.length,color:"#10B981",bg:"#F0FDF4",page:"schedule"},
    {icon:"📅",label:"Total Shifts",value:shiftCt,color:"#8B5CF6",bg:"#F5F3FF",page:"schedule"},
    {icon:"💵",label:"Advances",value:inr(totalAdv),color:"#F59E0B",bg:"#FFFBEB",page:"advances"},
    {icon:"⚠️",label:"Penalties",value:inr(totalPen),color:"#EF4444",bg:"#FFF1F2",page:"penalties"},
    {icon:"✅",label:"Paid",value:paidCt,color:"#166534",bg:"#F0FDF4",page:"payments"},
    {icon:"⏳",label:"Pending",value:pendCt,color:"#92400E",bg:"#FFFBEB",page:"payments"},
    {icon:"📄",label:"Company Bills",value:db.companies.length,color:"#6366F1",bg:"#F5F3FF",page:"bills"},
  ];
  return(
    <div style={{padding:24}}>
      <h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>Dashboard</h2>
      <p style={{margin:"0 0 20px",fontSize:13,color:"#64748B"}}>Overview of your staff scheduling system</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(155px,1fr))",gap:12,marginBottom:24}}>
        {cards.map(c=>(
          <div key={c.label} onClick={()=>setPage(c.page)} style={{...S.card,cursor:"pointer",background:c.bg,border:`1px solid ${c.color}33`,padding:"16px 18px"}}>
            <div style={{fontSize:24,marginBottom:6}}>{c.icon}</div>
            <div style={{fontSize:22,fontWeight:700,color:c.color}}>{c.value}</div>
            <div style={{fontSize:11,color:c.color,opacity:0.8,fontWeight:500,marginTop:2}}>{c.label}</div>
          </div>
        ))}
      </div>
      <div style={S.card}>
        <h3 style={{margin:"0 0 14px",fontSize:14,fontWeight:700}}>Staff — click name to view attendance</h3>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(200px,1fr))",gap:10}}>
          {db.staff.map((p,i)=>{
            const myAdv=db.advances.filter(a=>a.staffId===p.id).reduce((s,a)=>s+num(a.amount),0);
            const myPen=db.penalties.filter(a=>a.staffId===p.id).reduce((s,a)=>s+num(a.amount),0);
            const col=clrI(i);
            return(
              <div key={p.id} style={{background:col.light,border:`1px solid ${col.border}`,borderRadius:10,padding:14}}>
                <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
                  <div style={{width:34,height:34,borderRadius:"50%",background:col.bg,border:`1px solid ${col.border}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:14,fontWeight:700,color:col.text,flexShrink:0}}>{p.name.charAt(0)}</div>
                  <div>
                    <button onClick={()=>openAtt(p)} style={{background:"none",border:"none",cursor:"pointer",color:col.text,fontSize:13,fontWeight:700,padding:0,textDecoration:"underline",textDecorationStyle:"dotted"}}>{p.name}</button>
                    <div style={{fontSize:11,color:"#64748B"}}>{p.designation||"—"}</div>
                  </div>
                </div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                  {myAdv>0&&<span style={{fontSize:10,background:"#FEF3C7",color:"#92400E",borderRadius:4,padding:"1px 6px",fontWeight:600}}>Adv: {inr(myAdv)}</span>}
                  {myPen>0&&<span style={{fontSize:10,background:"#FFE4E6",color:"#9F1239",borderRadius:4,padding:"1px 6px",fontWeight:600}}>Pen: {inr(myPen)}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ── Schedule ── */
function SchedPage({dbState,update,toast$}){
  const db=dbState;
  const [sY,setSY]=useState(CY);
  const [sM,setSM]=useState(CM);
  const [openKey,setOpenKey]=useState(null); // "cname|d|shift"
  const [payStep,setPayStep]=useState(null); // { company, d, shift, person, pay }
  const [search,setSearch]=useState("");
  const [pickQ,setPickQ]=useState(""); // search inside the staff picker

  const days=useMemo(()=>Array.from({length:dim(sM,sY)},(_,i)=>i+1),[sM,sY]);
  const filteredCos=useMemo(()=>db.companies.filter(c=>c.name.toLowerCase().includes(search.toLowerCase())),[db.companies,search]);

  const cellKey=(cname,d,sh)=>`${cname}|${d}|${sh}`;

  const getStaffForSlot=(cname,d,sh)=>db.staff.filter(p=>{
    const v=(db.assignments[p.id]||{})[dKey(sY,sM,d,sh)];
    return v&&v.company===cname;
  }).map(p=>({person:p,pay:num((db.assignments[p.id]||{})[dKey(sY,sM,d,sh)]?.pay)}));

  const openPick=(cname,d,sh,e)=>{
    e.stopPropagation();
    const k=cellKey(cname,d,sh);
    setPayStep(null);setPickQ("");
    setOpenKey(prev=>prev===k?null:k);
  };

  const choosePerson=(e,person,company,d,shift)=>{
    e.stopPropagation();
    const saved=getRate(db,person.id,company);
    setOpenKey(null);
    const cur=(db.assignments[person.id]||{})[dKey(sY,sM,d,shift)];
    if(cur?.company&&cur.company!==company&&!window.confirm(`${person.name} is already at ${cur.company} for this shift. Move to ${company}?`))return;
    setPayStep({company,d,shift,person,pay:saved!==""?String(saved):""});
  };

  const confirmAssign=(e)=>{
    e.stopPropagation();
    if(!payStep)return;
    const pv=Number(payStep.pay);
    if(payStep.pay===""||isNaN(pv)||pv<0){toast$("Enter a valid amount","error");return;}
    const key=dKey(sY,sM,payStep.d,payStep.shift);
    const asgn={...db.assignments,[payStep.person.id]:{...(db.assignments[payStep.person.id]||{}),[key]:{company:payStep.company,pay:pv}}};
    const rates={...db.staffPayRates,[pk(payStep.person.id,payStep.company)]:pv};
    const payments={...db.payments};delete payments[payKey(payStep.person.id,key)]; // a new assignment starts as Pending
    update({...db,assignments:asgn,staffPayRates:rates,payments});
    setPayStep(null);toast$("Shift assigned");
  };

  const clearStaffSlot=(e,pid,d,sh)=>{
    e.stopPropagation();
    const key=dKey(sY,sM,d,sh);
    const pkey=payKey(pid,key),st=db.payments[pkey]?.status;
    if(st&&st!=="Pending"&&!window.confirm(`This shift is marked "${st}". Remove it and its payment record?`))return;
    const p={...(db.assignments[pid]||{})};delete p[key];
    const payments={...db.payments};delete payments[pkey];
    update({...db,assignments:{...db.assignments,[pid]:p},payments});
    toast$("Cleared");
  };

  const closeAll=()=>{setOpenKey(null);setPayStep(null);};
  const pq=pickQ.trim().toLowerCase();
  const pickList=db.staff.filter(p=>!pq||p.name.toLowerCase().includes(pq)||(p.designation||"").toLowerCase().includes(pq));

  const exportSchedule=()=>{
    const header=["Date","Day",...db.companies.flatMap(c=>[`${c.name} Day`,`${c.name} Night`])];
    const rows=days.map(d=>{
      const di=dayI(sY,sM,d);
      return[`${d} ${MS[sM]}`,DAYS[di],...db.companies.flatMap(c=>{
        const ds=getStaffForSlot(c.name,d,"Day").map(x=>x.person.name).join(", ");
        const ns=getStaffForSlot(c.name,d,"Night").map(x=>x.person.name).join(", ");
        return[ds||"",ns||""];
      })];
    });
    downloadCSV(`Schedule_${MONTHS[sM]}_${sY}.csv`,[header,...rows]);
  };

  const prevM=()=>{if(sM===0){setSM(11);setSY(y=>y-1);}else setSM(m=>m-1);};
  const nextM=()=>{if(sM===11){setSM(0);setSY(y=>y+1);}else setSM(m=>m+1);};

  return(
    <div style={{padding:24}} onClick={closeAll}>
      <h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>Schedule</h2>
      <p style={{margin:"0 0 16px",fontSize:13,color:"#64748B"}}>Assign staff to companies for day/night shifts</p>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16,flexWrap:"wrap"}} onClick={e=>e.stopPropagation()}>
        <button onClick={prevM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700}}>‹</button>
        <span style={{fontSize:14,fontWeight:700,minWidth:150,textAlign:"center"}}>{MONTHS[sM]} {sY}</span>
        <button onClick={nextM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700}}>›</button>
        <SearchBar value={search} onChange={setSearch} placeholder="Filter company…"/>
        <button onClick={exportSchedule} style={S.btn("#10B981")}>⬇ Export CSV</button>
      </div>

      {/* Pay modal */}
      {payStep&&(
        <div style={{position:"fixed",inset:0,background:"rgba(15,23,42,0.4)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:500}} onClick={closeAll}>
          <div style={{...S.card,width:300,padding:24}} onClick={e=>e.stopPropagation()}>
            <h3 style={{margin:"0 0 4px",fontSize:15,fontWeight:700}}>{payStep.person.name}</h3>
            <p style={{margin:"0 0 16px",fontSize:12,color:"#64748B"}}>{payStep.company} · {payStep.shift==="Day"?"☀️ Day":"🌙 Night"} · {payStep.d} {MS[sM]}</p>
            <FR label="Pay for this shift (₹)">
              <input type="number" min={0} value={payStep.pay}
                onChange={e=>setPayStep(s=>({...s,pay:e.target.value}))}
                onKeyDown={e=>e.key==="Enter"&&confirmAssign(e)}
                placeholder="Enter amount…" style={S.inp} autoFocus/>
            </FR>
            <p style={{margin:"0 0 14px",fontSize:11,color:"#94A3B8"}}>
              {getRate(db,payStep.person.id,payStep.company)!==""
                ?`Last rate: ${inr(getRate(db,payStep.person.id,payStep.company))}`
                :"No saved rate — will be saved for next time."}
            </p>
            <div style={{display:"flex",gap:8}}>
              <button onClick={closeAll} style={{...S.btn("#F1F5F9","#475569"),flex:1}}>Cancel</button>
              <button onClick={confirmAssign} style={{...S.btn(),flex:1}}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      <div style={{...S.card,overflow:"hidden",padding:0}}>
        <div style={{overflowX:"auto"}}>
          <table style={{borderCollapse:"collapse",minWidth:400,width:"100%"}}>
            <thead>
              <tr style={{background:"#F8FAFC"}}>
                <th style={{...S.thc,textAlign:"left"}}>Date</th>
                <th style={{...S.thc,textAlign:"center",width:44}}>Day</th>
                {filteredCos.map(c=>{
                  const col=clrN(c.name,db.companies);
                  return(
                    <th key={c.id} colSpan={2} style={{...S.thc,textAlign:"center",color:col.text,background:col.light}}>
                      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:4}}>{c.name}<GstBadge gst={c.gst}/></div>
                      {c.gst&&<div style={{fontSize:9,fontWeight:400,color:"#64748B"}}>{gstRate(c)}% GST</div>}
                    </th>
                  );
                })}
              </tr>
              <tr style={{background:"#F8FAFC"}}>
                <th style={{border:"1px solid #F1F5F9"}}/><th style={{border:"1px solid #F1F5F9"}}/>
                {filteredCos.map(c=>["Day","Night"].map(sh=>(
                  <th key={`${c.id}-${sh}`} style={{padding:"4px",fontSize:9,fontWeight:600,color:"#94A3B8",textAlign:"center",border:"1px solid #F1F5F9",whiteSpace:"nowrap",background:sh==="Night"?"#FAFAF9":"#F8FAFC"}}>
                    {sh==="Day"?"☀️":"🌙"} {sh}
                  </th>
                )))}
              </tr>
            </thead>
            <tbody>
              {days.map(d=>{
                const di=dayI(sY,sM,d),dn=DAYS[di],isWE=di>=5,tod=isToday(sY,sM,d);
                return(
                  <tr key={d} style={{background:tod?"#EFF6FF":isWE?"#FAFAF9":"#fff",borderBottom:"1px solid #F1F5F9"}}>
                    <td style={{...S.tdc({fontWeight:tod?700:500,color:tod?"#1D4ED8":"#374151",whiteSpace:"nowrap"}),borderRight:"1px solid #F1F5F9"}}>
                      {d}{tod&&<span style={{marginLeft:4,fontSize:8,background:"#3B82F6",color:"#fff",borderRadius:8,padding:"1px 4px",verticalAlign:"middle",fontWeight:700}}>TODAY</span>}
                    </td>
                    <td style={{padding:"5px 4px",fontSize:11,color:isWE?"#94A3B8":"#6B7280",textAlign:"center",borderRight:"1px solid #F1F5F9"}}>{dn}</td>
                    {filteredCos.map(c=>["Day","Night"].map(shift=>{
                      const assigned=getStaffForSlot(c.name,d,shift);
                      const col=clrN(c.name,db.companies);
                      const ck=cellKey(c.name,d,shift);
                      const isPickOpen=openKey===ck;
                      return(
                        <td key={ck} style={{border:"1px solid #F1F5F9",padding:3,position:"relative",verticalAlign:"top",minWidth:70,background:shift==="Night"?"rgba(15,23,42,0.015)":"transparent"}}>
                          {/* Assigned chips */}
                          <div style={{display:"flex",flexDirection:"column",gap:2,marginBottom:assigned.length>0?3:0}}>
                            {assigned.map(({person})=>(
                              <div key={person.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",background:col.bg,border:`1px solid ${col.border}`,borderRadius:5,padding:"2px 5px",fontSize:9,color:col.text,fontWeight:600}}>
                                <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",maxWidth:52}}>{person.name}</span>
                                <button onClick={e=>clearStaffSlot(e,person.id,d,shift)} style={{background:"none",border:"none",cursor:"pointer",color:col.text,fontSize:10,padding:0,marginLeft:2,lineHeight:1,opacity:0.7}}>✕</button>
                              </div>
                            ))}
                          </div>
                          {/* + button */}
                          <button onClick={e=>openPick(c.name,d,shift,e)}
                            style={{width:"100%",minHeight:22,borderRadius:5,border:"1px dashed #CBD5E1",background:isPickOpen?"#F8FAFC":"transparent",cursor:"pointer",fontSize:9,color:"#64748B",fontWeight:600}}>
                            +
                          </button>
                          {/* Staff picker dropdown */}
                          {isPickOpen&&(
                            <div style={{position:"absolute",zIndex:300,...(d>days.length-6?{bottom:"calc(100% + 2px)"}:{top:"calc(100% + 2px)"}),left:0,maxHeight:260,overflowY:"auto",background:"#fff",border:"1px solid #E2E8F0",borderRadius:10,padding:8,minWidth:190,boxShadow:"0 8px 24px rgba(0,0,0,0.15)",textAlign:"left"}}
                              onClick={e=>e.stopPropagation()}>
                              <p style={{margin:"0 0 6px",fontSize:10,fontWeight:600,color:"#94A3B8",textTransform:"uppercase"}}>{shift==="Day"?"☀️":"🌙"} {shift} · {c.name} · {d} {MS[sM]}</p>
                              {db.staff.length>0&&(
                                <input value={pickQ} onChange={e=>setPickQ(e.target.value)} placeholder="Search staff…" autoFocus
                                  onKeyDown={e=>{if(e.key==="Enter"){const f=pickList.find(p=>!assigned.some(a=>a.person.id===p.id));if(f)choosePerson(e,f,c.name,d,shift);}else if(e.key==="Escape")setOpenKey(null);}}
                                  style={{...S.inp,marginBottom:6,position:"sticky",top:0}}/>
                              )}
                              {db.staff.length===0&&<p style={{fontSize:12,color:"#94A3B8",padding:"4px 0"}}>No staff added yet.</p>}
                              {db.staff.length>0&&pickList.length===0&&<p style={{fontSize:12,color:"#94A3B8",padding:"4px 0"}}>No staff match "{pickQ}".</p>}
                              {pickList.map(p=>{
                                const bc=clrI(db.staff.indexOf(p));
                                const sr=getRate(db,p.id,c.name);
                                const alreadyIn=assigned.some(a=>a.person.id===p.id);
                                const elsewhere=(db.assignments[p.id]||{})[dKey(sY,sM,d,shift)]?.company;
                                return(
                                  <button key={p.id}
                                    onClick={e=>!alreadyIn&&choosePerson(e,p,c.name,d,shift)}
                                    style={{display:"flex",width:"100%",alignItems:"center",justifyContent:"space-between",padding:"8px 10px",marginBottom:3,borderRadius:7,border:"1px solid transparent",background:alreadyIn?"#F1F5F9":"#F8FAFC",cursor:alreadyIn?"not-allowed":"pointer",fontSize:12,color:alreadyIn?"#94A3B8":"#374151",fontWeight:500,opacity:alreadyIn?0.5:1}}>
                                    <span style={{display:"flex",alignItems:"center",gap:6}}>
                                      <span style={{width:8,height:8,borderRadius:"50%",background:bc.text,display:"inline-block",flexShrink:0}}/>
                                      {p.name}
                                    </span>
                                    <span style={{fontSize:10,color:"#94A3B8"}}>{alreadyIn?"✓ added":elsewhere?`at ${elsewhere}`:sr!==""?inr(sr):"set pay →"}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </td>
                      );
                    }))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── Staff Page ── */
// Saves on blur/Enter instead of writing to the database on every keystroke.
function RateInput({value,onCommit}){
  const [draft,setDraft]=useState(null);
  const commit=()=>{if(draft!==null){onCommit(draft);setDraft(null);}};
  return <input type="number" min={0} value={draft??value} onChange={e=>setDraft(e.target.value)} onBlur={commit} onKeyDown={e=>e.key==="Enter"&&commit()} placeholder="—" style={{...S.inp,width:80,padding:"5px 8px",fontSize:12}}/>;
}
function StaffPage({dbState,update,toast$,openAtt}){
  const db=dbState;
  const [modal,setModal]=useState(null);const [form,setForm]=useState({name:"",designation:"",phone:""});
  const [coModal,setCoModal]=useState(false);const [coForm,setCoForm]=useState({name:"",gst:false,gstPct:18});
  const [editId,setEditId]=useState(null);const [search,setSearch]=useState("");
  const filteredStaff=useMemo(()=>db.staff.filter(p=>p.name.toLowerCase().includes(search.toLowerCase())||(p.designation||"").toLowerCase().includes(search.toLowerCase())||(p.phone||"").includes(search)),[db.staff,search]);
  const saveStaff=()=>{if(!form.name.trim()){toast$("Name required","error");return;}const e={id:editId||uid(),name:form.name.trim(),designation:form.designation.trim(),phone:form.phone.trim()};const staff=editId?db.staff.map(p=>p.id===editId?e:p):[...db.staff,e];update({...db,staff});setModal(null);toast$(editId?"Staff updated":"Staff added");};
  const delStaff=id=>{if(!window.confirm("Delete this staff member and all their shifts and shift payment records? Advances, penalties and remarks are kept."))return;const asgn={...db.assignments};delete asgn[id];const rates={...db.staffPayRates};Object.keys(rates).forEach(k=>{if(k.startsWith(id+"__"))delete rates[k];});const payments=Object.fromEntries(Object.entries(db.payments).filter(([k])=>!k.startsWith(id+"__")));update({...db,staff:db.staff.filter(p=>p.id!==id),assignments:asgn,staffPayRates:rates,payments});toast$("Deleted");};
  const saveCo=()=>{
    const name=coForm.name.trim();
    if(!name){toast$("Name required","error");return;}
    // Shifts and rates are linked by company name, so names must be unique.
    if(db.companies.some(c=>c.id!==editId&&c.name.toLowerCase()===name.toLowerCase())){toast$("A company with this name already exists","error");return;}
    const pct=coForm.gstPct===""?18:Number(coForm.gstPct);
    if(coForm.gst&&!(pct>=0&&pct<=100)){toast$("GST must be between 0 and 100","error");return;}
    const e={id:editId||uid(),name,gst:!!coForm.gst,gstPct:pct>=0&&pct<=100?pct:18};
    const old=db.companies.find(c=>c.id===editId);
    const next={...db,companies:editId?db.companies.map(c=>c.id===editId?e:c):[...db.companies,e]};
    if(old&&old.name!==name){ // carry shifts and default rates over to the new name
      next.assignments=Object.fromEntries(Object.entries(db.assignments).map(([sid,data])=>[sid,Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v?.company===old.name?{...v,company:name}:v]))]));
      next.staffPayRates={...db.staffPayRates};
      db.staff.forEach(p=>{const from=pk(p.id,old.name);if(from in next.staffPayRates){next.staffPayRates[pk(p.id,name)]=next.staffPayRates[from];delete next.staffPayRates[from];}});
    }
    update(next);setCoModal(false);toast$(editId?"Company updated":"Company added");
  };
  const delCo=id=>{if(!window.confirm("Delete this company? All its shifts, past ones included, and their payment records will be removed."))return;const name=db.companies.find(c=>c.id===id)?.name;const asgn={},payments={...db.payments};Object.entries(db.assignments).forEach(([sid,data])=>{asgn[sid]={};Object.entries(data).forEach(([k,v])=>{if(v?.company!==name)asgn[sid][k]=v;else delete payments[payKey(sid,k)];});});const rates={...db.staffPayRates};db.staff.forEach(p=>{delete rates[pk(p.id,name)];});const billPayments=Object.fromEntries(Object.entries(db.billPayments).filter(([k])=>!k.startsWith(id+"__")));update({...db,companies:db.companies.filter(c=>c.id!==id),assignments:asgn,staffPayRates:rates,payments,billPayments});toast$("Deleted");};
  const updateRate=(sid,cn,val)=>{const v=val===""?"":Number(val);if(v!==""&&!(v>=0)){toast$("Enter a valid amount","error");return;}if(v===getRate(db,sid,cn))return;update({...db,staffPayRates:{...db.staffPayRates,[pk(sid,cn)]:v}});};
  const exportStaff=()=>{const rows=[["Name","Designation","Phone",...db.companies.map(c=>c.name+" Default Pay")]];db.staff.forEach(p=>{rows.push([p.name,p.designation||"",p.phone||"",...db.companies.map(c=>db.staffPayRates[pk(p.id,c.name)]??"")]);});downloadCSV("Staff_List.csv",rows);};
  return(
    <div style={{padding:24}}>
      <h2 style={{margin:"0 0 20px",fontSize:20,fontWeight:700}}>Staff & Companies</h2>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:20,marginBottom:20}}>
        <div style={S.card}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12}}>
            <h3 style={{margin:0,fontSize:15,fontWeight:700}}>👥 Staff Members</h3>
            <div style={{display:"flex",gap:8}}>
              <button onClick={exportStaff} style={{...S.btn("#10B981"),padding:"6px 12px",fontSize:12}}>⬇ CSV</button>
              <button onClick={()=>{setForm({name:"",designation:"",phone:""});setEditId(null);setModal("staff");}} style={{...S.btn(),padding:"6px 12px",fontSize:12}}>+ Add</button>
            </div>
          </div>
          <div style={{marginBottom:10}}><SearchBar value={search} onChange={setSearch} placeholder="Search staff…"/></div>
          {filteredStaff.length===0&&<p style={{color:"#94A3B8",fontSize:13,textAlign:"center",padding:16}}>No staff found.</p>}
          <div style={{display:"flex",flexDirection:"column",gap:10}}>
            {filteredStaff.map(p=>{const i=db.staff.indexOf(p);const col=clrI(i);return(
              <div key={p.id} style={{display:"flex",alignItems:"center",gap:12,background:col.light,border:`1px solid ${col.border}`,borderRadius:10,padding:"10px 14px"}}>
                <div style={{width:36,height:36,borderRadius:"50%",background:col.bg,border:`1px solid ${col.border}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:14,fontWeight:700,color:col.text,flexShrink:0}}>{p.name.charAt(0)}</div>
                <div style={{flex:1,minWidth:0}}>
                  <button onClick={()=>openAtt(p)} style={{background:"none",border:"none",cursor:"pointer",color:col.text,fontSize:14,fontWeight:700,padding:0,textDecoration:"underline",textDecorationStyle:"dotted"}}>{p.name}</button>
                  <div style={{fontSize:11,color:"#64748B"}}>{p.designation||"—"}{p.phone?` · ${p.phone}`:""}</div>
                </div>
                <button onClick={()=>{setForm({name:p.name,designation:p.designation||"",phone:p.phone||""});setEditId(p.id);setModal("staff");}} style={{...S.btn("#F1F5F9","#475569"),padding:"5px 10px",fontSize:12}}>✎</button>
                <button onClick={()=>delStaff(p.id)} style={{...S.btn("#FFF1F2","#DC2626"),padding:"5px 10px",fontSize:12}}>✕</button>
              </div>
            );})}
          </div>
        </div>
        <div style={S.card}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
            <h3 style={{margin:0,fontSize:15,fontWeight:700}}>🏢 Companies</h3>
            <button onClick={()=>{setCoForm({name:"",gst:false,gstPct:18});setEditId(null);setCoModal(true);}} style={S.btn("#10B981")}>+ Add</button>
          </div>
          {db.companies.length===0&&<p style={{color:"#94A3B8",fontSize:13,textAlign:"center",padding:16}}>No companies yet.</p>}
          <div style={{display:"flex",flexDirection:"column",gap:10}}>
            {db.companies.map((c,i)=>{const col=clrI(i);return(
              <div key={c.id} style={{display:"flex",alignItems:"center",gap:12,background:col.light,border:`1px solid ${col.border}`,borderRadius:10,padding:"10px 14px"}}>
                <div style={{width:8,height:8,borderRadius:"50%",background:col.text,flexShrink:0}}/>
                <div style={{flex:1}}>
                  <div style={{fontSize:14,fontWeight:700,display:"flex",alignItems:"center",gap:6}}>{c.name}<GstBadge gst={c.gst}/></div>
                  {c.gst&&<div style={{fontSize:11,color:"#64748B"}}>GST: {gstRate(c)}%</div>}
                </div>
                <button onClick={()=>{setCoForm({name:c.name,gst:c.gst||false,gstPct:gstRate(c)});setEditId(c.id);setCoModal(true);}} style={{...S.btn("#F1F5F9","#475569"),padding:"5px 10px",fontSize:12}}>✎</button>
                <button onClick={()=>delCo(c.id)} style={{...S.btn("#FFF1F2","#DC2626"),padding:"5px 10px",fontSize:12}}>✕</button>
              </div>
            );})}
          </div>
        </div>
      </div>
      {db.staff.length>0&&db.companies.length>0&&(
        <div style={S.card}>
          <h3 style={{margin:"0 0 4px",fontSize:15,fontWeight:700}}>💰 Default Pay Rates (Staff × Company)</h3>
          <p style={{margin:"0 0 14px",fontSize:12,color:"#64748B"}}>Pre-filled when assigning shifts. Editable each time.</p>
          <div style={{overflowX:"auto"}}>
            <table style={{borderCollapse:"collapse",width:"100%"}}>
              <thead><tr style={{background:"#F8FAFC"}}><th style={S.thc}>Staff</th><th style={S.thc}>Designation</th>{db.companies.map(c=><th key={c.id} style={S.thc}>{c.name}</th>)}</tr></thead>
              <tbody>{db.staff.map((p,i)=>{const col=clrI(i);return(<tr key={p.id} style={{borderBottom:"1px solid #F1F5F9"}}><td style={S.tdc({fontWeight:600,color:col.text})}>{p.name}</td><td style={S.tdc({color:"#64748B",fontSize:12})}>{p.designation||"—"}</td>{db.companies.map(c=>(<td key={c.id} style={S.tdc()}><div style={{display:"flex",alignItems:"center",gap:4}}><span style={{fontSize:12,color:"#64748B"}}>₹</span><RateInput value={db.staffPayRates[pk(p.id,c.name)]??""} onCommit={v=>updateRate(p.id,c.name,v)}/></div></td>))}</tr>);})}</tbody>
            </table>
          </div>
        </div>
      )}
      {modal==="staff"&&(<Modal title={editId?"Edit Staff":"Add Staff"} onClose={()=>setModal(null)}>{[["Full Name *","name","text","e.g. John Smith"],["Designation","designation","text","e.g. Guard"],["Phone","phone","tel","e.g. 9876543210"]].map(([label,key,type,ph])=>(<FR key={key} label={label}><input type={type} value={form[key]} onChange={e=>setForm(f=>({...f,[key]:e.target.value}))} placeholder={ph} style={S.inp}/></FR>))}<SC onCancel={()=>setModal(null)} onSave={saveStaff}/></Modal>)}
      {coModal&&(
        <Modal title={editId?"Edit Company":"Add Company"} onClose={()=>setCoModal(false)}>
          <FR label="Company Name *"><input value={coForm.name} onChange={e=>setCoForm(f=>({...f,name:e.target.value}))} placeholder="e.g. Acme Corp" style={S.inp}/></FR>
          <FR label="GST Type">
            <div style={{display:"flex",gap:8}}>
              <button onClick={()=>setCoForm(f=>({...f,gst:false}))} style={{...S.btn(coForm.gst?"#F1F5F9":"#0F172A",coForm.gst?"#475569":"#fff"),flex:1,padding:"8px 0"}}>Non-GST</button>
              <button onClick={()=>setCoForm(f=>({...f,gst:true}))}  style={{...S.btn(coForm.gst?"#166534":"#F1F5F9",coForm.gst?"#fff":"#475569"),flex:1,padding:"8px 0"}}>GST</button>
            </div>
          </FR>
          {coForm.gst&&<FR label="GST Percentage (%)"><input type="number" min={0} max={100} value={coForm.gstPct} onChange={e=>setCoForm(f=>({...f,gstPct:e.target.value}))} placeholder="e.g. 18" style={S.inp}/></FR>}
          <SC onCancel={()=>setCoModal(false)} onSave={saveCo} saveColor="#10B981"/>
        </Modal>
      )}
    </div>
  );
}

/* ── Attendance ── */
function AttPage({dbState,person,onBack}){
  const db=dbState;
  const [vY,setVY]=useState(CY);const [exM,setExM]=useState(CM);
  const getA=useCallback((sid,y,m,d,sh)=>{const v=(db.assignments[sid]||{})[dKey(y,m,d,sh)];return(v&&v.company)?v:null;},[db.assignments]);
  const yearData=useMemo(()=>{
    if(!person)return[];
    return MONTHS.map((_,m)=>{
      const rows=[];
      for(let d=1;d<=dim(m,vY);d++){
        const di=dayI(vY,m,d),isWE=di>=5;
        const ds=getA(person.id,vY,m,d,"Day");const ns=getA(person.id,vY,m,d,"Night");
        const earned=num(ds?.pay)+num(ns?.pay);
        rows.push({date:d,dayName:DAYS[di],isWeekend:isWE,dayShift:ds?.company||null,nightShift:ns?.company||null,dayPay:num(ds?.pay),nightPay:num(ns?.pay),earned});
      }
      const workedDays=rows.filter(r=>r.dayShift||r.nightShift).length;
      const totalShifts=rows.reduce((a,r)=>a+(r.dayShift?1:0)+(r.nightShift?1:0),0);
      const totalEarned=rows.reduce((a,r)=>a+r.earned,0);
      const cs={};
      rows.forEach(({dayShift:ds,nightShift:ns,dayPay:dp,nightPay:np})=>{
        if(ds){cs[ds]=cs[ds]||{shifts:0,pay:0};cs[ds].shifts++;cs[ds].pay+=dp;}
        if(ns){cs[ns]=cs[ns]||{shifts:0,pay:0};cs[ns].shifts++;cs[ns].pay+=np;}
      });
      return{month:m,rows,workedDays,totalShifts,totalEarned,companyStats:cs};
    });
  },[person,vY,getA]);
  const yearTotals=useMemo(()=>{
    const t={workedDays:0,totalShifts:0,totalEarned:0,companyStats:{}};
    yearData.forEach(({workedDays:wd,totalShifts:ts,totalEarned:te,companyStats:cs})=>{
      t.workedDays+=wd;t.totalShifts+=ts;t.totalEarned+=te;
      Object.entries(cs).forEach(([c,{shifts,pay}])=>{t.companyStats[c]=t.companyStats[c]||{shifts:0,pay:0};t.companyStats[c].shifts+=shifts;t.companyStats[c].pay+=pay;});
    });
    return t;
  },[yearData]);
  const exportAtt=()=>{if(!person)return;const header=["Date","Day","Day Shift","Day Pay","Night Shift","Night Pay","Total Earned","Status"];const rows=[];yearData.forEach(({month,rows:mr})=>{mr.forEach(r=>{const worked=r.dayShift||r.nightShift;rows.push([`${r.date} ${MS[month]} ${vY}`,r.dayName,r.dayShift||"",r.dayPay||"",r.nightShift||"",r.nightPay||"",r.earned||"",worked?"Present":r.isWeekend?"Weekend":"Absent"]);});});downloadCSV(`Attendance_${person.name}_${vY}.csv`,[header,...rows]);};
  if(!person)return <div style={{padding:24,color:"#64748B"}}><p>This staff member is no longer available.</p><button onClick={onBack} style={S.btn("#F1F5F9","#475569")}>← Back</button></div>;
  return(
    <div style={{padding:24}}>
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:20,flexWrap:"wrap"}}>
        <button onClick={onBack} style={S.btn("#F1F5F9","#475569")}>← Back</button>
        <div style={{display:"flex",alignItems:"center",gap:12,flex:1}}>
          <div style={{width:42,height:42,borderRadius:"50%",background:"linear-gradient(135deg,#3B82F6,#6366F1)",display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",fontWeight:700,fontSize:16,flexShrink:0}}>{person.name.charAt(0)}</div>
          <div><h2 style={{margin:0,fontSize:18,fontWeight:700}}>{person.name}</h2><p style={{margin:0,fontSize:12,color:"#64748B"}}>{person.designation||"Staff"} · Attendance {vY}</p></div>
        </div>
        <button onClick={exportAtt} style={S.btn("#10B981")}>⬇ Export CSV</button>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button onClick={()=>setVY(y=>y-1)} style={{...S.btn("#F1F5F9","#475569"),padding:"6px 12px",fontWeight:700}}>‹</button>
          <span style={{fontSize:14,fontWeight:700,minWidth:50,textAlign:"center"}}>{vY}</span>
          <button onClick={()=>setVY(y=>y+1)} style={{...S.btn("#F1F5F9","#475569"),padding:"6px 12px",fontWeight:700}}>›</button>
        </div>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:12,marginBottom:20}}>
        {[{label:"Days Worked",value:yearTotals.workedDays,bg:"#F8FAFC",border:"#E2E8F0",color:"#0F172A"},{label:"Total Shifts",value:yearTotals.totalShifts,bg:"#F8FAFC",border:"#E2E8F0",color:"#0F172A"},{label:"Total Earnings",value:inr(yearTotals.totalEarned),bg:"#F0FDF4",border:"#86EFAC",color:"#166534"}].map(c=>(<div key={c.label} style={{background:c.bg,border:`1px solid ${c.border}`,borderRadius:12,padding:"14px 16px"}}><p style={{margin:0,fontSize:11,fontWeight:600,color:c.color,textTransform:"uppercase",letterSpacing:"0.05em",opacity:0.75}}>{c.label}</p><p style={{margin:"6px 0 0",fontSize:22,fontWeight:700,color:c.color}}>{c.value}</p></div>))}
        {Object.entries(yearTotals.companyStats).map(([company,{shifts,pay}])=>{const col=clrN(company,db.companies);return(<div key={company} style={{background:col.light,border:`1px solid ${col.border}`,borderRadius:12,padding:"14px 16px"}}><p style={{margin:0,fontSize:11,fontWeight:600,color:col.text,opacity:0.8}}>{company}</p><p style={{margin:"4px 0 0",fontSize:18,fontWeight:700,color:col.text}}>{inr(pay)}</p><p style={{margin:"2px 0 0",fontSize:11,color:col.text,opacity:0.6}}>{shifts} shifts</p></div>);})}
      </div>
      <h3 style={{margin:"0 0 10px",fontSize:12,fontWeight:700,color:"#64748B",textTransform:"uppercase",letterSpacing:"0.05em"}}>Monthly Overview</h3>
      <div style={{display:"grid",gridTemplateColumns:"repeat(6,1fr)",gap:8,marginBottom:20}}>
        {yearData.map(({month,workedDays,totalShifts,totalEarned,companyStats})=>(<button key={month} onClick={()=>setExM(exM===month?null:month)} style={{background:exM===month?"#EFF6FF":"#fff",border:`1.5px solid ${exM===month?"#3B82F6":"#E2E8F0"}`,borderRadius:10,padding:"10px 8px",cursor:"pointer",textAlign:"left",boxShadow:exM===month?"0 0 0 3px rgba(59,130,246,0.1)":"none"}}><p style={{margin:0,fontSize:12,fontWeight:700,color:exM===month?"#1D4ED8":"#374151"}}>{MS[month]}</p><p style={{margin:"3px 0 0",fontSize:10,color:"#94A3B8"}}>{workedDays}d · {totalShifts}s</p><p style={{margin:"3px 0 0",fontSize:12,fontWeight:700,color:totalEarned>0?"#166534":"#CBD5E1"}}>{totalEarned>0?inr(totalEarned):"—"}</p><div style={{display:"flex",gap:3,marginTop:5,flexWrap:"wrap"}}>{Object.entries(companyStats).map(([c,{shifts}])=>{const col=clrN(c,db.companies);return <span key={c} style={{fontSize:9,background:col.bg,color:col.text,borderRadius:4,padding:"1px 5px",fontWeight:700}}>{shifts}</span>;})}</div></button>))}
      </div>
      {exM!==null&&(()=>{
        const{month,rows,workedDays,totalShifts,totalEarned,companyStats}=yearData[exM];
        return(
          <div style={{...S.card,overflow:"hidden",padding:0}}>
            <div style={{padding:"14px 16px",borderBottom:"1px solid #F1F5F9",display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:10,background:"#F8FAFC"}}>
              <h3 style={{margin:0,fontSize:15,fontWeight:700}}>{MONTHS[month]} {vY}</h3>
              <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
                <span style={{fontSize:12,color:"#64748B"}}>{workedDays} days · {totalShifts} shifts</span>
                <span style={{fontSize:12,fontWeight:700,color:"#166534",background:"#DCFCE7",border:"1px solid #86EFAC",borderRadius:8,padding:"3px 10px"}}>{inr(totalEarned)}</span>
                {Object.entries(companyStats).map(([c,{shifts,pay}])=>{const col=clrN(c,db.companies);return <span key={c} style={{fontSize:11,background:col.bg,color:col.text,border:`1px solid ${col.border}`,borderRadius:8,padding:"3px 8px",fontWeight:600}}>{c}: {shifts}s · {inr(pay)}</span>;})}
              </div>
            </div>
            <div style={{overflowX:"auto"}}>
              <table style={{width:"100%",borderCollapse:"collapse"}}>
                <thead><tr style={{background:"#F8FAFC"}}>{["Date","Day","☀️ Day","Pay","🌙 Night","Pay","Total","Status"].map(h=>(<th key={h} style={{...S.thc,textAlign:h==="Date"||h==="Day"?"left":"center",textTransform:"uppercase",letterSpacing:"0.04em"}}>{h}</th>))}</tr></thead>
                <tbody>
                  {rows.map(({date,dayName,isWeekend,dayShift,nightShift,dayPay,nightPay,earned})=>{
                    const worked=dayShift||nightShift,tod=isToday(vY,month,date);
                    const dci=dayShift?db.companies.findIndex(c=>c.name===dayShift):-1;
                    const nci=nightShift?db.companies.findIndex(c=>c.name===nightShift):-1;
                    return(
                      <tr key={date} style={{background:tod?"#EFF6FF":isWeekend?"#FAFAF9":"#fff",borderBottom:"1px solid #F1F5F9"}}>
                        <td style={S.tdc({fontWeight:tod?700:500,color:tod?"#1D4ED8":"#374151",whiteSpace:"nowrap"})}>{date}{tod&&<span style={{marginLeft:5,fontSize:8,background:"#3B82F6",color:"#fff",borderRadius:8,padding:"1px 5px",verticalAlign:"middle",fontWeight:700}}>TODAY</span>}</td>
                        <td style={S.tdc({fontSize:11,color:isWeekend?"#94A3B8":"#6B7280"})}>{dayName}</td>
                        <td style={{...S.tdc(),textAlign:"center"}}>{dayShift&&dci>=0?<CoBadge col={clrI(dci)} label={dayShift}/>:<span style={{color:"#CBD5E1"}}>—</span>}</td>
                        <td style={{...S.tdc({fontSize:12}),textAlign:"center",color:dayPay>0?"#166534":"#CBD5E1",fontWeight:dayPay>0?600:400}}>{dayPay>0?inr(dayPay):"—"}</td>
                        <td style={{...S.tdc(),textAlign:"center",background:"rgba(15,23,42,0.01)"}}>{nightShift&&nci>=0?<CoBadge col={clrI(nci)} label={nightShift}/>:<span style={{color:"#CBD5E1"}}>—</span>}</td>
                        <td style={{...S.tdc({fontSize:12}),textAlign:"center",color:nightPay>0?"#166534":"#CBD5E1",fontWeight:nightPay>0?600:400,background:"rgba(15,23,42,0.01)"}}>{nightPay>0?inr(nightPay):"—"}</td>
                        <td style={{...S.tdc({fontSize:12}),textAlign:"center",fontWeight:earned>0?700:400,color:earned>0?"#166534":"#CBD5E1"}}>{earned>0?inr(earned):"—"}</td>
                        <td style={{...S.tdc(),textAlign:"center"}}><AbsBadge worked={worked} isWeekend={isWeekend}/></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

/* ── Salary Slip ── */
function SalaryPage({dbState,update,toast$}){
  const db=dbState;
  const [picked,setSelStaff]=useState("");
  const selStaff=db.staff.some(p=>p.id===picked)?picked:db.staff[0]?.id||"";
  const [selYear,setSelYear]=useState(CY);const [selMonth,setSelMonth]=useState(CM);
  const slip=useMemo(()=>{
    const person=db.staff.find(p=>p.id===selStaff);
    if(!person)return null;
    const days=dim(selMonth,selYear);
    let earned=0,present=0,totalShifts=0;
    const companyBreak={};const shiftRows=[];
    for(let d=1;d<=days;d++){
      ["Day","Night"].forEach(sh=>{
        const asgn=(db.assignments[selStaff]||{})[dKey(selYear,selMonth,d,sh)];
        if(!asgn||!asgn.company)return;
        earned+=num(asgn.pay);totalShifts++;
        companyBreak[asgn.company]=companyBreak[asgn.company]||{shifts:0,pay:0};
        companyBreak[asgn.company].shifts++;companyBreak[asgn.company].pay+=num(asgn.pay);
        shiftRows.push({d,sh,company:asgn.company,pay:num(asgn.pay)});
      });
      const ds=(db.assignments[selStaff]||{})[dKey(selYear,selMonth,d,"Day")];
      const ns=(db.assignments[selStaff]||{})[dKey(selYear,selMonth,d,"Night")];
      if(ds?.company||ns?.company)present++;
    }
    const advances=db.advances.filter(a=>a.staffId===selStaff&&inMonth(a.date,selYear,selMonth));
    const penalties=db.penalties.filter(a=>a.staffId===selStaff&&inMonth(a.date,selYear,selMonth));
    const totalAdv=advances.reduce((s,a)=>s+num(a.amount),0);
    const totalPen=penalties.reduce((s,a)=>s+num(a.amount),0);
    return{person,earned,present,totalShifts,companyBreak,shiftRows,advances,penalties,totalAdv,totalPen,net:earned-totalAdv-totalPen};
  },[db,selStaff,selYear,selMonth]);
  const pay=slipStatus(db,selStaff,selYear,selMonth);
  const payText=pay.status||"No shifts";
  const paidCount=pay.shifts.filter(x=>x.status==="Paid").length;
  const markSlip=paid=>{
    if(!pay.shifts.length){toast$("No shifts this month","error");return;}
    if(!paid&&!window.confirm(`Mark all ${pay.shifts.length} shifts in ${MONTHS[selMonth]} ${selYear} as unpaid?`))return;
    const payments={...db.payments};
    pay.shifts.forEach(({key,status})=>{
      if(!paid)delete payments[key];
      else if(status!=="Paid")payments[key]={status:"Paid",date:t0()}; // keep the original date on shifts already paid
    });
    update({...db,payments});toast$(paid?"Salary marked paid":"Salary marked unpaid");
  };
  const exportCSV=()=>{if(!slip)return;const rows=[["Salary Slip","","",""],["Payment Status",payText,"",""],["Staff",slip.person.name,"Designation",slip.person.designation||"—"],["Period",`${MONTHS[selMonth]} ${selYear}`,"",""],["","","",""],["Date","Shift","Company","Pay (₹)"],...slip.shiftRows.map(r=>[`${r.d} ${MS[selMonth]}`,r.sh,r.company,r.pay]),["","","",""],["","","Gross Earnings",slip.earned],["","","Total Advances",slip.totalAdv],["","","Total Penalties",slip.totalPen],["","","NET PAYABLE",slip.net]];downloadCSV(`Salary_${slip.person.name}_${MONTHS[selMonth]}_${selYear}.csv`,rows);};
  const openPrint=()=>{
    if(!slip)return;
    const coRows=Object.entries(slip.companyBreak).map(([c,{shifts,pay}])=>`<tr><td>${esc(c)}</td><td style="text-align:center">${shifts}</td><td style="text-align:right;color:#166534;font-weight:600">₹${pay.toLocaleString("en-IN")}</td></tr>`).join("");
    const advRows=slip.advances.map(a=>`<tr><td>${fdate(a.date)}</td><td>${esc(a.notes||"—")}</td><td style="text-align:right;color:#92400E;font-weight:600">₹${num(a.amount).toLocaleString("en-IN")}</td></tr>`).join("");
    const penRows=slip.penalties.map(a=>`<tr><td>${fdate(a.date)}</td><td>${esc(a.reason||"—")}</td><td style="text-align:right;color:#DC2626;font-weight:600">₹${num(a.amount).toLocaleString("en-IN")}</td></tr>`).join("");
    printDoc(`<div class="header"><div><div class="title">📋 Staff Scheduler Pro</div><div class="sub">Salary Slip — ${MONTHS[selMonth]} ${selYear}</div></div><div style="text-align:right"><div style="font-size:18px;font-weight:700">${esc(slip.person.name)}</div><div style="font-size:13px;color:#64748B">${esc(slip.person.designation||"—")}${slip.person.phone?" · "+esc(slip.person.phone):""}</div></div></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:20px"><div style="background:#F8FAFC;border-radius:8px;padding:12px 14px;border:1px solid #E2E8F0"><div style="font-size:11px;color:#64748B;text-transform:uppercase">Days Present</div><div style="font-size:22px;font-weight:700;margin-top:4px">${slip.present}</div></div><div style="background:#F8FAFC;border-radius:8px;padding:12px 14px;border:1px solid #E2E8F0"><div style="font-size:11px;color:#64748B;text-transform:uppercase">Total Shifts</div><div style="font-size:22px;font-weight:700;margin-top:4px">${slip.totalShifts}</div></div></div>
    <h3 style="margin:0 0 6px;font-size:13px;color:#64748B;text-transform:uppercase">Company Breakdown</h3>
    <table><thead><tr><th>Company</th><th style="text-align:center">Shifts</th><th style="text-align:right">Amount</th></tr></thead><tbody>${coRows}</tbody></table>
    ${slip.advances.length>0?`<h3 style="margin:16px 0 6px;font-size:13px;color:#64748B;text-transform:uppercase">Advances</h3><table><thead><tr><th>Date</th><th>Notes</th><th style="text-align:right">Amount</th></tr></thead><tbody>${advRows}</tbody></table>`:""}
    ${slip.penalties.length>0?`<h3 style="margin:16px 0 6px;font-size:13px;color:#64748B;text-transform:uppercase">Penalties</h3><table><thead><tr><th>Date</th><th>Reason</th><th style="text-align:right">Amount</th></tr></thead><tbody>${penRows}</tbody></table>`:""}
    <div style="margin-top:20px"><div class="row"><span>Gross Earnings</span><span style="font-weight:600;color:#166534">₹${slip.earned.toLocaleString("en-IN")}</span></div><div class="row"><span>Total Advances</span><span style="font-weight:600;color:#92400E">− ₹${slip.totalAdv.toLocaleString("en-IN")}</span></div><div class="row"><span>Total Penalties</span><span style="font-weight:600;color:#DC2626">− ₹${slip.totalPen.toLocaleString("en-IN")}</span></div></div>
    <div class="net" style="background:#EFF6FF;color:#1E40AF;">Net Payable: ₹${slip.net.toLocaleString("en-IN")}</div>
    <p style="text-align:center;font-weight:700">Payment Status: ${payText}</p>
    <p style="font-size:11px;color:#94A3B8;margin-top:20px;text-align:center">Generated on ${new Date().toLocaleDateString("en-IN",{day:"2-digit",month:"long",year:"numeric"})}</p>`);
  };
  const prevM=()=>{if(selMonth===0){setSelMonth(11);setSelYear(y=>y-1);}else setSelMonth(m=>m-1);};
  const nextM=()=>{if(selMonth===11){setSelMonth(0);setSelYear(y=>y+1);}else setSelMonth(m=>m+1);};
  return(
    <div style={{padding:24}}>
      <h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>🧾 Salary Slip</h2>
      <p style={{margin:"0 0 20px",fontSize:13,color:"#64748B"}}>Monthly earnings minus advances and penalties</p>
      <div style={{display:"flex",gap:12,marginBottom:20,flexWrap:"wrap",alignItems:"center"}}>
        <select value={selStaff} onChange={e=>setSelStaff(e.target.value)} style={{...S.inp,width:"auto",minWidth:180}}>{db.staff.map(p=>{const st=slipStatus(db,p.id,selYear,selMonth).status;return <option key={p.id} value={p.id}>{p.name} — {p.designation}{st?` (${st})`:""}</option>;})}</select>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button onClick={prevM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700,padding:"7px 12px"}}>‹</button>
          <span style={{fontSize:14,fontWeight:700,minWidth:140,textAlign:"center"}}>{MONTHS[selMonth]} {selYear}</span>
          <button onClick={nextM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700,padding:"7px 12px"}}>›</button>
        </div>
        <div style={{marginLeft:"auto",display:"flex",gap:8}}>
          <button onClick={exportCSV} style={S.btn("#10B981")}>⬇ Export CSV</button>
          <button onClick={openPrint} style={S.btn("#6366F1")}>🖨️ Print / PDF</button>
        </div>
      </div>
      {slip?(
        <>
          <div style={{...S.card,marginBottom:16,display:"flex",alignItems:"center",gap:16}}>
            <div style={{width:52,height:52,borderRadius:"50%",background:"linear-gradient(135deg,#3B82F6,#6366F1)",display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",fontWeight:800,fontSize:20,flexShrink:0}}>{slip.person.name.charAt(0)}</div>
            <div><div style={{fontSize:17,fontWeight:700}}>{slip.person.name}</div><div style={{fontSize:12,color:"#64748B"}}>{slip.person.designation||"—"}{slip.person.phone?` · ${slip.person.phone}`:""}</div></div>
            <div style={{marginLeft:"auto",textAlign:"right"}}><div style={{fontSize:11,color:"#64748B",textTransform:"uppercase",letterSpacing:"0.05em"}}>Period</div><div style={{fontSize:15,fontWeight:700}}>{MONTHS[selMonth]} {selYear}</div></div>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:12,marginBottom:16}}>
            {[{label:"Days Present",value:slip.present,color:"#0F172A",bg:"#F8FAFC",border:"#E2E8F0"},{label:"Total Shifts",value:slip.totalShifts,color:"#0F172A",bg:"#F8FAFC",border:"#E2E8F0"},{label:"Gross Earned",value:inr(slip.earned),color:"#166534",bg:"#F0FDF4",border:"#86EFAC"},{label:"Advances",value:"-"+inr(slip.totalAdv),color:"#92400E",bg:"#FFFBEB",border:"#FCD34D"},{label:"Penalties",value:"-"+inr(slip.totalPen),color:"#DC2626",bg:"#FEF2F2",border:"#FECACA"},{label:"Net Payable",value:inr(slip.net),color:"#1E40AF",bg:"#EFF6FF",border:"#93C5FD"}].map(c=>(<div key={c.label} style={{background:c.bg,border:`1px solid ${c.border}`,borderRadius:12,padding:"14px 16px"}}><div style={{fontSize:11,fontWeight:600,color:c.color,textTransform:"uppercase",letterSpacing:"0.05em",opacity:0.75}}>{c.label}</div><div style={{fontSize:c.label==="Net Payable"?20:18,fontWeight:700,color:c.color,marginTop:4}}>{c.value}</div></div>))}
          </div>
          {pay.status&&<PaidToggle label="Salary status" status={pay.status} detail={`${paidCount} of ${pay.shifts.length} shifts marked paid`} onPaid={()=>markSlip(true)} onUnpaid={()=>markSlip(false)}/>}
          <div style={{...S.card,marginBottom:16}}>
            <h3 style={{margin:"0 0 12px",fontSize:14,fontWeight:700}}>Company Breakdown</h3>
            {Object.keys(slip.companyBreak).length===0?<p style={{color:"#94A3B8",fontSize:13,textAlign:"center",padding:12}}>No shifts this month.</p>:(
              <table style={{width:"100%",borderCollapse:"collapse"}}>
                <thead><tr style={{background:"#F8FAFC"}}>{["Company","Shifts","Earnings"].map(h=><th key={h} style={S.thc}>{h}</th>)}</tr></thead>
                <tbody>{Object.entries(slip.companyBreak).map(([c,{shifts,pay}])=>{const col=clrN(c,db.companies);return(<tr key={c} style={{borderBottom:"1px solid #F1F5F9"}}><td style={S.tdc()}><CoBadge col={col} label={c}/></td><td style={S.tdc({textAlign:"center",fontWeight:600})}>{shifts}</td><td style={S.tdc({textAlign:"right",fontWeight:700,color:"#166534"})}>{inr(pay)}</td></tr>);})}</tbody>
              </table>
            )}
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16,marginBottom:16}}>
            <div style={S.card}>
              <h3 style={{margin:"0 0 12px",fontSize:14,fontWeight:700}}>💵 Advances This Month</h3>
              {slip.advances.length===0?<p style={{color:"#94A3B8",fontSize:13,textAlign:"center",padding:8}}>None</p>:slip.advances.map(a=>(<div key={a.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",borderBottom:"1px solid #F1F5F9",fontSize:13}}><div><div style={{fontWeight:500}}>{fdate(a.date)}</div><div style={{fontSize:11,color:"#64748B"}}>{a.notes||"—"}</div></div><div style={{fontWeight:700,color:"#92400E"}}>{inr(a.amount)}</div></div>))}
              {slip.advances.length>0&&<div style={{textAlign:"right",fontWeight:700,color:"#92400E",marginTop:8,paddingTop:8,borderTop:"2px solid #E2E8F0"}}>Total: {inr(slip.totalAdv)}</div>}
            </div>
            <div style={S.card}>
              <h3 style={{margin:"0 0 12px",fontSize:14,fontWeight:700}}>⚠️ Penalties This Month</h3>
              {slip.penalties.length===0?<p style={{color:"#94A3B8",fontSize:13,textAlign:"center",padding:8}}>None</p>:slip.penalties.map(a=>(<div key={a.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",borderBottom:"1px solid #F1F5F9",fontSize:13}}><div><div style={{fontWeight:500}}>{fdate(a.date)}</div><div style={{fontSize:11,color:"#64748B"}}>{a.reason||"—"}</div></div><div style={{fontWeight:700,color:"#DC2626"}}>{inr(a.amount)}</div></div>))}
              {slip.penalties.length>0&&<div style={{textAlign:"right",fontWeight:700,color:"#DC2626",marginTop:8,paddingTop:8,borderTop:"2px solid #E2E8F0"}}>Total: {inr(slip.totalPen)}</div>}
            </div>
          </div>
          <div style={{background:"linear-gradient(135deg,#EFF6FF,#E0E7FF)",border:"1px solid #93C5FD",borderRadius:14,padding:"20px 24px",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
            <div><div style={{fontSize:12,fontWeight:600,color:"#1E40AF",textTransform:"uppercase",letterSpacing:"0.05em"}}>Net Payable to {slip.person.name}</div><div style={{fontSize:11,color:"#64748B",marginTop:2}}>{MONTHS[selMonth]} {selYear} · Gross {inr(slip.earned)} − Adv {inr(slip.totalAdv)} − Pen {inr(slip.totalPen)}</div></div>
            <div style={{fontSize:28,fontWeight:800,color:"#1E40AF"}}>{inr(slip.net)}</div>
          </div>
        </>
      ):(
        <div style={{...S.card,textAlign:"center",padding:40,color:"#94A3B8"}}>Select a staff member to view their salary slip.</div>
      )}
    </div>
  );
}

/* ── Company Bills ── */
function BillsPage({dbState,update,toast$}){
  const db=dbState;
  const [picked,setSelCo]=useState("");
  const selCo=db.companies.some(c=>c.id===picked)?picked:db.companies[0]?.id||"";
  const [selYear,setSelYear]=useState(CY);const [selMonth,setSelMonth]=useState(CM);

  const bill=useMemo(()=>{
    const company=db.companies.find(c=>c.id===selCo);
    if(!company)return null;
    const days=dim(selMonth,selYear);
    const staffMap={};const shiftRows=[];
    for(let d=1;d<=days;d++){
      ["Day","Night"].forEach(sh=>{
        db.staff.forEach(p=>{
          const v=(db.assignments[p.id]||{})[dKey(selYear,selMonth,d,sh)];
          if(!v||v.company!==company.name)return;
          const pay=num(v.pay);
          shiftRows.push({d,sh,person:p,pay});
          if(!staffMap[p.id])staffMap[p.id]={person:p,shifts:0,pay:0};
          staffMap[p.id].shifts++;staffMap[p.id].pay+=pay;
        });
      });
    }
    const baseTotal=shiftRows.reduce((a,r)=>a+r.pay,0);
    const gstAmt=company.gst?Math.round(baseTotal*gstRate(company)/100):0;
    const grandTotal=baseTotal+gstAmt;
    return{company,shiftRows,staffRows:Object.values(staffMap),baseTotal,gstAmt,grandTotal,totalShifts:shiftRows.length};
  },[db,selCo,selYear,selMonth]);

  const billNo=`BILL-${selYear}${String(selMonth+1).padStart(2,"0")}-${(selCo||"XXX").slice(-3).toUpperCase()}`;

  const pay=bill?billStatus(db,selCo,selYear,selMonth,bill.grandTotal):null;
  const payDetail=!pay?"":pay.status==="Paid"?`Received ${inr(pay.received)} on ${fdate(pay.date)}`:pay.status==="Partially Paid"?`Bill changed after payment. Received ${inr(pay.received)} on ${fdate(pay.date)}, balance ${inr(pay.balance)}`:`Amount due ${inr(bill.grandTotal)}`;
  const markBill=paid=>{
    if(!bill)return;
    if(!paid&&!window.confirm("Mark this bill as unpaid? The recorded payment will be removed."))return;
    const billPayments={...db.billPayments},key=billKey(selCo,selYear,selMonth);
    if(paid)billPayments[key]={amount:bill.grandTotal,date:t0()};else delete billPayments[key];
    update({...db,billPayments});toast$(paid?"Bill marked paid":"Bill marked unpaid");
  };

  const exportCSV=()=>{
    if(!bill)return;
    const rows=[["Company Bill","","",""],["Payment Status",pay.status,"Balance",pay.balance],["Company",bill.company.name,"GST Type",bill.company.gst?"GST":"Non-GST"],["Period",`${MONTHS[selMonth]} ${selYear}`,"Bill No",billNo],["","","",""],["Date","Shift","Staff","Pay (₹)"],...bill.shiftRows.map(r=>[`${r.d} ${MS[selMonth]}`,r.sh,r.person.name,r.pay]),["","","",""],["","","Base Amount",bill.baseTotal],...(bill.company.gst?[["","",`GST (${gstRate(bill.company)}%)`,bill.gstAmt]]:[]),["","","GRAND TOTAL",bill.grandTotal]];
    downloadCSV(`Bill_${bill.company.name}_${MONTHS[selMonth]}_${selYear}.csv`,rows);
  };

  const openPrint=()=>{
    if(!bill)return;
    const sRows=bill.staffRows.map(r=>`<tr><td>${esc(r.person.name)}</td><td style="color:#64748B">${esc(r.person.designation||"—")}</td><td style="text-align:center;font-weight:600">${r.shifts}</td><td style="text-align:right;color:#166534;font-weight:600">₹${r.pay.toLocaleString("en-IN")}</td></tr>`).join("");
    const dRows=bill.shiftRows.map(r=>`<tr><td>${r.d} ${MS[selMonth]}</td><td>${r.sh==="Day"?"☀️ Day":"🌙 Night"}</td><td>${esc(r.person.name)}</td><td style="color:#64748B">${esc(r.person.designation||"—")}</td><td style="text-align:right;color:#166534;font-weight:600">₹${r.pay.toLocaleString("en-IN")}</td></tr>`).join("");
    printDoc(`
      <div class="header">
        <div><div class="title">📋 Staff Scheduler Pro</div><div class="sub">Company Bill — ${MONTHS[selMonth]} ${selYear}</div><div style="font-size:11px;color:#94A3B8;margin-top:4px">Bill No: ${billNo}</div></div>
        <div style="text-align:right"><div style="font-size:20px;font-weight:800;color:#6366F1">${esc(bill.company.name)}</div><div style="margin-top:6px">${bill.company.gst?`<span style="background:#DCFCE7;color:#166534;border:1px solid #86EFAC;border-radius:4px;padding:2px 8px;font-size:12px;font-weight:700">GST ${gstRate(bill.company)}%</span>`:`<span style="background:#F1F5F9;color:#64748B;border:1px solid #E2E8F0;border-radius:4px;padding:2px 8px;font-size:12px;">Non-GST</span>`}</div></div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:20px">
        <div style="background:#F8FAFC;border-radius:8px;padding:12px 14px;border:1px solid #E2E8F0"><div style="font-size:11px;color:#64748B;text-transform:uppercase">Total Shifts</div><div style="font-size:22px;font-weight:700;margin-top:4px">${bill.totalShifts}</div></div>
        <div style="background:#F8FAFC;border-radius:8px;padding:12px 14px;border:1px solid #E2E8F0"><div style="font-size:11px;color:#64748B;text-transform:uppercase">Staff Deployed</div><div style="font-size:22px;font-weight:700;margin-top:4px">${bill.staffRows.length}</div></div>
        <div style="background:#F0FDF4;border-radius:8px;padding:12px 14px;border:1px solid #86EFAC"><div style="font-size:11px;color:#166534;text-transform:uppercase">Base Amount</div><div style="font-size:22px;font-weight:700;color:#166534;margin-top:4px">₹${bill.baseTotal.toLocaleString("en-IN")}</div></div>
      </div>
      <h3 style="margin:0 0 6px;font-size:13px;color:#64748B;text-transform:uppercase">Staff Summary</h3>
      <table><thead><tr><th>Staff</th><th>Designation</th><th style="text-align:center">Shifts</th><th style="text-align:right">Amount</th></tr></thead><tbody>${sRows}</tbody></table>
      <h3 style="margin:16px 0 6px;font-size:13px;color:#64748B;text-transform:uppercase">Shift Details</h3>
      <table><thead><tr><th>Date</th><th>Shift</th><th>Staff</th><th>Designation</th><th style="text-align:right">Pay</th></tr></thead><tbody>${dRows}</tbody></table>
      <div style="margin-top:20px">
        <div class="row"><span>Base Amount</span><span style="font-weight:600;color:#166534">₹${bill.baseTotal.toLocaleString("en-IN")}</span></div>
        ${bill.company.gst?`<div class="row"><span>GST (${gstRate(bill.company)}%)</span><span style="font-weight:600;color:#1E40AF">+ ₹${bill.gstAmt.toLocaleString("en-IN")}</span></div>`:""}
      </div>
      <div class="net" style="background:#F5F3FF;color:#6366F1;">Grand Total: ₹${bill.grandTotal.toLocaleString("en-IN")}</div>
      <p style="text-align:center;font-weight:700">Payment Status: ${pay.status}${pay.status==="Partially Paid"?` (balance ${inr(pay.balance)})`:""}</p>
      <p style="font-size:11px;color:#94A3B8;margin-top:20px;text-align:center">Generated on ${new Date().toLocaleDateString("en-IN",{day:"2-digit",month:"long",year:"numeric"})}</p>
    `);
  };

  const prevM=()=>{if(selMonth===0){setSelMonth(11);setSelYear(y=>y-1);}else setSelMonth(m=>m-1);};
  const nextM=()=>{if(selMonth===11){setSelMonth(0);setSelYear(y=>y+1);}else setSelMonth(m=>m+1);};

  return(
    <div style={{padding:24}}>
      <h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>📄 Company Bills</h2>
      <p style={{margin:"0 0 20px",fontSize:13,color:"#64748B"}}>Generate monthly bills for companies based on shifts worked</p>
      <div style={{display:"flex",gap:12,marginBottom:20,flexWrap:"wrap",alignItems:"center"}}>
        <select value={selCo} onChange={e=>setSelCo(e.target.value)} style={{...S.inp,width:"auto",minWidth:200}}>
          {db.companies.map(c=>{const paid=db.billPayments[billKey(c.id,selYear,selMonth)];return <option key={c.id} value={c.id}>{c.name} — {c.gst?`GST ${gstRate(c)}%`:"Non-GST"}{paid?" (payment recorded)":""}</option>;})}
        </select>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button onClick={prevM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700,padding:"7px 12px"}}>‹</button>
          <span style={{fontSize:14,fontWeight:700,minWidth:140,textAlign:"center"}}>{MONTHS[selMonth]} {selYear}</span>
          <button onClick={nextM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700,padding:"7px 12px"}}>›</button>
        </div>
        <div style={{marginLeft:"auto",display:"flex",gap:8}}>
          <button onClick={exportCSV} style={S.btn("#10B981")}>⬇ Export CSV</button>
          <button onClick={openPrint} style={S.btn("#6366F1")}>🖨️ Print / PDF</button>
        </div>
      </div>
      {bill&&bill.shiftRows.length>0?(
        <>
          <div style={{...S.card,marginBottom:16,display:"flex",alignItems:"center",gap:16}}>
            <div style={{width:52,height:52,borderRadius:12,background:"linear-gradient(135deg,#6366F1,#8B5CF6)",display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",fontWeight:800,fontSize:20,flexShrink:0}}>{bill.company.name.charAt(0)}</div>
            <div>
              <div style={{fontSize:17,fontWeight:700,display:"flex",alignItems:"center",gap:8}}>{bill.company.name}<GstBadge gst={bill.company.gst}/></div>
              {bill.company.gst&&<div style={{fontSize:12,color:"#64748B"}}>GST Rate: {gstRate(bill.company)}%</div>}
            </div>
            <div style={{marginLeft:"auto",textAlign:"right"}}>
              <div style={{fontSize:11,color:"#64748B",textTransform:"uppercase",letterSpacing:"0.05em"}}>Bill No</div>
              <div style={{fontSize:13,fontWeight:700,color:"#6366F1"}}>{billNo}</div>
              <div style={{fontSize:11,color:"#64748B",marginTop:2}}>{MONTHS[selMonth]} {selYear}</div>
            </div>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:12,marginBottom:16}}>
            {[
              {label:"Total Shifts",value:bill.totalShifts,color:"#0F172A",bg:"#F8FAFC",border:"#E2E8F0"},
              {label:"Staff Deployed",value:bill.staffRows.length,color:"#0F172A",bg:"#F8FAFC",border:"#E2E8F0"},
              {label:"Base Amount",value:inr(bill.baseTotal),color:"#166534",bg:"#F0FDF4",border:"#86EFAC"},
              ...(bill.company.gst?[{label:`GST ${gstRate(bill.company)}%`,value:inr(bill.gstAmt),color:"#1E40AF",bg:"#EFF6FF",border:"#93C5FD"}]:[]),
              {label:"Grand Total",value:inr(bill.grandTotal),color:"#6366F1",bg:"#F5F3FF",border:"#C4B5FD"},
            ].map(c=>(<div key={c.label} style={{background:c.bg,border:`1px solid ${c.border}`,borderRadius:12,padding:"14px 16px"}}><div style={{fontSize:11,fontWeight:600,color:c.color,textTransform:"uppercase",letterSpacing:"0.05em",opacity:0.75}}>{c.label}</div><div style={{fontSize:c.label==="Grand Total"?20:18,fontWeight:700,color:c.color,marginTop:4}}>{c.value}</div></div>))}
          </div>
          <PaidToggle label="Bill status" status={pay.status} detail={payDetail} onPaid={()=>markBill(true)} onUnpaid={()=>markBill(false)}/>
          <div style={{...S.card,marginBottom:16}}>
            <h3 style={{margin:"0 0 12px",fontSize:14,fontWeight:700}}>Staff Summary</h3>
            <table style={{width:"100%",borderCollapse:"collapse"}}>
              <thead><tr style={{background:"#F8FAFC"}}>{["Staff","Designation","Shifts","Amount"].map(h=><th key={h} style={S.thc}>{h}</th>)}</tr></thead>
              <tbody>{bill.staffRows.map(r=>(<tr key={r.person.id} style={{borderBottom:"1px solid #F1F5F9"}}><td style={S.tdc({fontWeight:600})}>{r.person.name}</td><td style={S.tdc({color:"#64748B",fontSize:12})}>{r.person.designation||"—"}</td><td style={S.tdc({textAlign:"center",fontWeight:600})}>{r.shifts}</td><td style={S.tdc({textAlign:"right",fontWeight:700,color:"#166534"})}>{inr(r.pay)}</td></tr>))}</tbody>
            </table>
          </div>
          <div style={{...S.card,marginBottom:16}}>
            <h3 style={{margin:"0 0 12px",fontSize:14,fontWeight:700}}>Shift Details</h3>
            <div style={{overflowX:"auto"}}>
              <table style={{width:"100%",borderCollapse:"collapse"}}>
                <thead><tr style={{background:"#F8FAFC"}}>{["Date","Shift","Staff","Designation","Pay"].map(h=><th key={h} style={S.thc}>{h}</th>)}</tr></thead>
                <tbody>{bill.shiftRows.map((r,i)=>(<tr key={i} style={{borderBottom:"1px solid #F1F5F9"}}><td style={S.tdc({color:"#64748B"})}>{r.d} {MS[selMonth]}</td><td style={S.tdc()}>{r.sh==="Day"?"☀️":"🌙"} {r.sh}</td><td style={S.tdc({fontWeight:600})}>{r.person.name}</td><td style={S.tdc({color:"#64748B",fontSize:12})}>{r.person.designation||"—"}</td><td style={S.tdc({textAlign:"right",fontWeight:600,color:"#166534"})}>{inr(r.pay)}</td></tr>))}</tbody>
              </table>
            </div>
          </div>
          <div style={{background:"linear-gradient(135deg,#F5F3FF,#EDE9FE)",border:"1px solid #C4B5FD",borderRadius:14,padding:"20px 24px",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
            <div>
              <div style={{fontSize:12,fontWeight:600,color:"#6366F1",textTransform:"uppercase",letterSpacing:"0.05em"}}>Bill for {bill.company.name}</div>
              <div style={{fontSize:11,color:"#64748B",marginTop:2}}>{MONTHS[selMonth]} {selYear} · {bill.totalShifts} shifts · {bill.staffRows.length} staff{bill.company.gst?` · Base ${inr(bill.baseTotal)} + GST ${inr(bill.gstAmt)}`:""}</div>
            </div>
            <div style={{fontSize:28,fontWeight:800,color:"#6366F1"}}>{inr(bill.grandTotal)}</div>
          </div>
        </>
      ):(
        <div style={{...S.card,textAlign:"center",padding:40,color:"#94A3B8"}}>
          {db.companies.length===0?"No companies added yet.":bill?`No shifts assigned to ${bill.company?.name} in ${MONTHS[selMonth]} ${selYear}.`:"Select a company to generate their bill."}
        </div>
      )}
    </div>
  );
}

/* ── Advances ── */
function AdvPage({dbState,update,toast$}){
  const db=dbState;
  const bf=()=>({staffId:"",amount:"",date:t0(),notes:""});
  const [modal,setModal]=useState(false);const [form,setForm]=useState(bf());
  const [filter,setFilter]=useState("");const [search,setSearch]=useState("");
  const save=()=>{if(!form.staffId){toast$("Select staff","error");return;}if(!form.amount||num(form.amount)<=0){toast$("Enter valid amount","error");return;}if(!form.date){toast$("Select a date","error");return;}update({...db,advances:[...db.advances,{id:uid(),...form,amount:num(form.amount)}]});setModal(false);setForm(bf());toast$("Advance recorded");};
  const del=id=>{if(!window.confirm("Delete?"))return;update({...db,advances:db.advances.filter(a=>a.id!==id)});toast$("Deleted");};
  const totals={};db.staff.forEach(p=>{totals[p.id]=db.advances.filter(a=>a.staffId===p.id).reduce((s,a)=>s+num(a.amount),0);});
  const list=db.advances.filter(a=>{if(filter&&a.staffId!==filter)return false;if(search){const p=db.staff.find(x=>x.id===a.staffId);if(!p?.name.toLowerCase().includes(search.toLowerCase())&&!(a.notes||"").toLowerCase().includes(search.toLowerCase()))return false;}return true;});
  const exportAdv=()=>{const rows=[["Staff","Designation","Amount","Date","Notes"],...db.advances.map(a=>{const p=db.staff.find(x=>x.id===a.staffId);return[staffName(p),p?.designation||"",a.amount,a.date,a.notes||""];})];downloadCSV("Advances.csv",rows);};
  return(
    <div style={{padding:24}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20,flexWrap:"wrap",gap:10}}>
        <div><h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>💵 Advance Payments</h2><p style={{margin:0,fontSize:13,color:"#64748B"}}>Track advances given to staff</p></div>
        <div style={{display:"flex",gap:8}}><button onClick={exportAdv} style={{...S.btn("#10B981"),padding:"7px 12px",fontSize:12}}>⬇ CSV</button><button onClick={()=>{setForm(bf());setModal(true);}} style={S.btn()}>+ Record Advance</button></div>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(145px,1fr))",gap:10,marginBottom:20}}>
        {db.staff.map((p,i)=>{const col=clrI(i);return(<div key={p.id} style={{background:col.light,border:`1px solid ${col.border}`,borderRadius:10,padding:"12px 14px"}}><div style={{fontSize:12,fontWeight:700,color:col.text}}>{p.name}</div><div style={{fontSize:11,color:"#64748B",marginBottom:4}}>{p.designation}</div><div style={{fontSize:18,fontWeight:700,color:col.text}}>{inr(totals[p.id])}</div></div>);})}
      </div>
      <div style={S.card}>
        <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap"}}>
          <select value={filter} onChange={e=>setFilter(e.target.value)} style={{...S.inp,width:"auto"}}><option value="">All Staff</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <SearchBar value={search} onChange={setSearch} placeholder="Search notes…"/>
        </div>
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr style={{background:"#F8FAFC"}}>{["Staff","Designation","Amount","Date","Notes",""].map(h=><th key={h} style={S.thc}>{h}</th>)}</tr></thead>
            <tbody>
              {list.length===0&&<tr><td colSpan={6} style={{padding:20,textAlign:"center",color:"#94A3B8",fontSize:13}}>No records</td></tr>}
              {list.map(a=>{const p=db.staff.find(x=>x.id===a.staffId);return(<tr key={a.id} style={{borderBottom:"1px solid #F1F5F9"}}><td style={S.tdc({fontWeight:600})}>{staffName(p)}</td><td style={S.tdc({color:"#64748B"})}>{p?.designation||"—"}</td><td style={S.tdc({fontWeight:600,color:"#92400E"})}>{inr(a.amount)}</td><td style={S.tdc({color:"#64748B"})}>{fdate(a.date)}</td><td style={S.tdc({color:"#64748B"})}>{a.notes||"—"}</td><td style={S.tdc()}><button onClick={()=>del(a.id)} style={{...S.btn("#FFF1F2","#DC2626"),padding:"4px 8px",fontSize:11}}>Delete</button></td></tr>);})}
            </tbody>
          </table>
        </div>
      </div>
      {modal&&(<Modal title="Record Advance" onClose={()=>setModal(false)}><FR label="Staff *"><select value={form.staffId} onChange={e=>setForm(f=>({...f,staffId:e.target.value}))} style={S.inp}><option value="">Select…</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name} — {p.designation}</option>)}</select></FR><FR label="Amount (₹) *"><input type="number" min={1} value={form.amount} onChange={e=>setForm(f=>({...f,amount:e.target.value}))} placeholder="e.g. 2000" style={S.inp}/></FR><FR label="Date"><input type="date" value={form.date} onChange={e=>setForm(f=>({...f,date:e.target.value}))} style={S.inp}/></FR><FR label="Notes"><textarea value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} placeholder="Optional…" style={{...S.inp,height:70,resize:"vertical"}}/></FR><SC onCancel={()=>setModal(false)} onSave={save}/></Modal>)}
    </div>
  );
}

/* ── Penalties ── */
function PenPage({dbState,update,toast$}){
  const db=dbState;
  const bf=()=>({staffId:"",amount:"",reason:"",date:t0(),notes:""});
  const [modal,setModal]=useState(false);const [form,setForm]=useState(bf());
  const [filter,setFilter]=useState("");const [search,setSearch]=useState("");
  const save=()=>{if(!form.staffId){toast$("Select staff","error");return;}if(!form.amount||num(form.amount)<=0){toast$("Enter valid amount","error");return;}if(!form.date){toast$("Select a date","error");return;}update({...db,penalties:[...db.penalties,{id:uid(),...form,amount:num(form.amount)}]});setModal(false);setForm(bf());toast$("Penalty recorded");};
  const del=id=>{if(!window.confirm("Delete?"))return;update({...db,penalties:db.penalties.filter(a=>a.id!==id)});toast$("Deleted");};
  const totals={};db.staff.forEach(p=>{totals[p.id]=db.penalties.filter(a=>a.staffId===p.id).reduce((s,a)=>s+num(a.amount),0);});
  const list=db.penalties.filter(a=>{if(filter&&a.staffId!==filter)return false;if(search){const q=search.toLowerCase();if(!(a.reason||"").toLowerCase().includes(q)&&!(db.staff.find(x=>x.id===a.staffId)?.name||"").toLowerCase().includes(q))return false;}return true;});
  const exportPen=()=>{const rows=[["Staff","Designation","Amount","Reason","Date","Notes"],...db.penalties.map(a=>{const p=db.staff.find(x=>x.id===a.staffId);return[staffName(p),p?.designation||"",a.amount,a.reason||"",a.date,a.notes||""];})];downloadCSV("Penalties.csv",rows);};
  return(
    <div style={{padding:24}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20,flexWrap:"wrap",gap:10}}>
        <div><h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>⚠️ Penalties</h2><p style={{margin:0,fontSize:13,color:"#64748B"}}>Record and track staff penalties</p></div>
        <div style={{display:"flex",gap:8}}><button onClick={exportPen} style={{...S.btn("#10B981"),padding:"7px 12px",fontSize:12}}>⬇ CSV</button><button onClick={()=>{setForm(bf());setModal(true);}} style={S.btn("#EF4444")}>+ Record Penalty</button></div>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(145px,1fr))",gap:10,marginBottom:20}}>
        {db.staff.map((p,i)=>{const col=clrI(i);return(<div key={p.id} style={{background:col.light,border:`1px solid ${col.border}`,borderRadius:10,padding:"12px 14px"}}><div style={{fontSize:12,fontWeight:700,color:col.text}}>{p.name}</div><div style={{fontSize:11,color:"#64748B",marginBottom:4}}>{p.designation}</div><div style={{fontSize:18,fontWeight:700,color:"#DC2626"}}>{inr(totals[p.id])}</div></div>);})}
      </div>
      <div style={S.card}>
        <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap"}}>
          <select value={filter} onChange={e=>setFilter(e.target.value)} style={{...S.inp,width:"auto"}}><option value="">All Staff</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <SearchBar value={search} onChange={setSearch} placeholder="Search reason…"/>
        </div>
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr style={{background:"#F8FAFC"}}>{["Staff","Amount","Reason","Date","Notes",""].map(h=><th key={h} style={S.thc}>{h}</th>)}</tr></thead>
            <tbody>
              {list.length===0&&<tr><td colSpan={6} style={{padding:20,textAlign:"center",color:"#94A3B8",fontSize:13}}>No records</td></tr>}
              {list.map(a=>{const p=db.staff.find(x=>x.id===a.staffId);return(<tr key={a.id} style={{borderBottom:"1px solid #F1F5F9"}}><td style={S.tdc({fontWeight:600})}>{staffName(p)}</td><td style={S.tdc({fontWeight:600,color:"#DC2626"})}>{inr(a.amount)}</td><td style={S.tdc()}>{a.reason||"—"}</td><td style={S.tdc({color:"#64748B"})}>{fdate(a.date)}</td><td style={S.tdc({color:"#64748B"})}>{a.notes||"—"}</td><td style={S.tdc()}><button onClick={()=>del(a.id)} style={{...S.btn("#FFF1F2","#DC2626"),padding:"4px 8px",fontSize:11}}>Delete</button></td></tr>);})}
            </tbody>
          </table>
        </div>
      </div>
      {modal&&(<Modal title="Record Penalty" onClose={()=>setModal(false)}><FR label="Staff *"><select value={form.staffId} onChange={e=>setForm(f=>({...f,staffId:e.target.value}))} style={S.inp}><option value="">Select…</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name} — {p.designation}</option>)}</select></FR><FR label="Amount (₹) *"><input type="number" min={1} value={form.amount} onChange={e=>setForm(f=>({...f,amount:e.target.value}))} placeholder="e.g. 500" style={S.inp}/></FR><FR label="Reason"><input value={form.reason} onChange={e=>setForm(f=>({...f,reason:e.target.value}))} placeholder="e.g. Late arrival…" style={S.inp}/></FR><FR label="Date"><input type="date" value={form.date} onChange={e=>setForm(f=>({...f,date:e.target.value}))} style={S.inp}/></FR><FR label="Remarks"><textarea value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} placeholder="Optional…" style={{...S.inp,height:60,resize:"vertical"}}/></FR><SC onCancel={()=>setModal(false)} onSave={save} saveColor="#EF4444"/></Modal>)}
    </div>
  );
}

/* ── Remarks ── */
function RemPage({dbState,update,toast$}){
  const db=dbState;
  const bf=()=>({staffId:"",category:"Dress",remark:"",date:t0(),author:""});
  const [modal,setModal]=useState(false);const [form,setForm]=useState(bf());
  const [filter,setFilter]=useState("");const [search,setSearch]=useState("");
  const save=()=>{if(!form.staffId){toast$("Select staff","error");return;}if(!form.remark.trim()){toast$("Remark cannot be empty","error");return;}if(!form.date){toast$("Select a date","error");return;}update({...db,remarks:[...db.remarks,{id:uid(),...form}]});setModal(false);setForm(bf());toast$("Remark saved");};
  const del=id=>{if(!window.confirm("Delete?"))return;update({...db,remarks:db.remarks.filter(r=>r.id!==id)});toast$("Deleted");};
  const list=db.remarks.filter(r=>{if(filter&&r.staffId!==filter)return false;if(search){const q=search.toLowerCase();if(!(r.remark||"").toLowerCase().includes(q)&&!(db.staff.find(x=>x.id===r.staffId)?.name||"").toLowerCase().includes(q))return false;}return true;});
  const cc={Dress:["#EDE9FE","#4C1D95"],General:["#D1FAE5","#065F46"],"Follow-up":["#FEF3C7","#92400E"]};
  return(
    <div style={{padding:24}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20,flexWrap:"wrap",gap:10}}>
        <div><h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>👔 Dress & Remarks</h2><p style={{margin:0,fontSize:13,color:"#64748B"}}>Record dress observations and staff notes</p></div>
        <button onClick={()=>{setForm(bf());setModal(true);}} style={S.btn("#8B5CF6")}>+ Add Remark</button>
      </div>
      <div style={S.card}>
        <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap"}}>
          <select value={filter} onChange={e=>setFilter(e.target.value)} style={{...S.inp,width:"auto"}}><option value="">All Staff</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <SearchBar value={search} onChange={setSearch} placeholder="Search remarks…"/>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          {list.length===0&&<p style={{textAlign:"center",color:"#94A3B8",fontSize:13,padding:20}}>No remarks found.</p>}
          {list.map(r=>{const person=db.staff.find(p=>p.id===r.staffId);const [bg,color]=(cc[r.category]||cc.General);return(<div key={r.id} style={{background:"#F8FAFC",border:"1px solid #E2E8F0",borderRadius:10,padding:14}}><div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8,flexWrap:"wrap"}}><span style={{background:bg,color,borderRadius:6,padding:"2px 8px",fontSize:11,fontWeight:600}}>{r.category}</span><span style={{fontSize:13,fontWeight:700}}>{staffName(person)}</span><span style={{fontSize:11,color:"#64748B"}}>{person?.designation}</span><span style={{marginLeft:"auto",fontSize:11,color:"#94A3B8"}}>{fdate(r.date)}{r.author?` · ${r.author}`:""}</span><button onClick={()=>del(r.id)} style={{...S.btn("#FFF1F2","#DC2626"),padding:"3px 8px",fontSize:11}}>✕</button></div><p style={{margin:0,fontSize:13,color:"#374151",lineHeight:1.5}}>{r.remark}</p></div>);})}
        </div>
      </div>
      {modal&&(<Modal title="Add Remark" onClose={()=>setModal(false)}><FR label="Staff *"><select value={form.staffId} onChange={e=>setForm(f=>({...f,staffId:e.target.value}))} style={S.inp}><option value="">Select…</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name} — {p.designation}</option>)}</select></FR><FR label="Category"><select value={form.category} onChange={e=>setForm(f=>({...f,category:e.target.value}))} style={S.inp}>{["Dress","General","Follow-up"].map(c=><option key={c}>{c}</option>)}</select></FR><FR label="Remark *"><textarea value={form.remark} onChange={e=>setForm(f=>({...f,remark:e.target.value}))} placeholder="Enter observation…" style={{...S.inp,height:80,resize:"vertical"}}/></FR><div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:14}}><FR label="Date"><input type="date" value={form.date} onChange={e=>setForm(f=>({...f,date:e.target.value}))} style={S.inp}/></FR><FR label="Author"><input value={form.author} onChange={e=>setForm(f=>({...f,author:e.target.value}))} placeholder="Optional…" style={S.inp}/></FR></div><SC onCancel={()=>setModal(false)} onSave={save} saveColor="#8B5CF6"/></Modal>)}
    </div>
  );
}

/* ── Payments ── */
function PayPage({dbState,update,toast$}){
  const db=dbState;
  const [fStaff,setFS]=useState("");const [fStatus,setFSt]=useState("");const [fGst,setFG]=useState("");
  const [vY,setVY]=useState(CY);const [vM,setVM]=useState(CM);const [search,setSearch]=useState("");
  const payK=(sid,d,sh)=>`${sid}__${dKey(vY,vM,d,sh)}`;
  const setSt=(sid,d,sh,status)=>{const key=payK(sid,d,sh);update({...db,payments:{...db.payments,[key]:{status,date:status==="Paid"?t0():""}}});toast$("Status updated");};
  const records=useMemo(()=>{
    const out=[];
    for(let d=1;d<=dim(vM,vY);d++){
      db.staff.forEach(person=>{
        ["Day","Night"].forEach(sh=>{
          const asgn=(db.assignments[person.id]||{})[dKey(vY,vM,d,sh)];
          if(!asgn||!asgn.company)return;
          const key=payK(person.id,d,sh);
          const pr=db.payments[key]||{};
          const co=db.companies.find(c=>c.name===asgn.company);
          out.push({person,d,sh,company:asgn.company,pay:num(asgn.pay),key,status:pr.status||"Pending",paidDate:pr.date||"",gst:co?.gst||false,gstPct:gstRate(co)});
        });
      });
    }
    return out;
  },[db,vY,vM]); // eslint-disable-line
  const filtered=records.filter(r=>{if(fStaff&&r.person.id!==fStaff)return false;if(fStatus&&r.status!==fStatus)return false;if(fGst==="gst"&&!r.gst)return false;if(fGst==="nongst"&&r.gst)return false;if(search){const q=search.toLowerCase();if(!r.person.name.toLowerCase().includes(q)&&!r.company.toLowerCase().includes(q))return false;}return true;});
  const totalE=filtered.reduce((a,r)=>a+r.pay,0);
  const totalP=filtered.filter(r=>r.status==="Paid").reduce((a,r)=>a+r.pay,0);
  const totalN=filtered.filter(r=>r.status==="Pending").reduce((a,r)=>a+r.pay,0);
  const totalPart=filtered.filter(r=>r.status==="Partially Paid").reduce((a,r)=>a+r.pay,0);
  const exportPay=()=>{const rows=[["Staff","Designation","Date","Shift","Company","Type","Pay","Status","Paid On"],...filtered.map(r=>[r.person.name,r.person.designation,`${r.d} ${MS[vM]} ${vY}`,r.sh,r.company,r.gst?"GST":"Non-GST",r.pay,r.status,r.paidDate?fdate(r.paidDate):""])];downloadCSV(`Payments_${MONTHS[vM]}_${vY}.csv`,rows);};
  const prevM=()=>{if(vM===0){setVM(11);setVY(y=>y-1);}else setVM(m=>m-1);};
  const nextM=()=>{if(vM===11){setVM(0);setVY(y=>y+1);}else setVM(m=>m+1);};
  return(
    <div style={{padding:24}}>
      <h2 style={{margin:"0 0 4px",fontSize:20,fontWeight:700}}>💳 Payments</h2>
      <p style={{margin:"0 0 16px",fontSize:13,color:"#64748B"}}>Track shift payment status</p>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16,flexWrap:"wrap"}}>
        <button onClick={prevM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700}}>‹</button>
        <span style={{fontSize:14,fontWeight:700,minWidth:150,textAlign:"center"}}>{MONTHS[vM]} {vY}</span>
        <button onClick={nextM} style={{...S.btn("#F1F5F9","#475569"),fontWeight:700}}>›</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:12,marginBottom:12}}>
        {[["Total Earned",totalE,"#0F172A","#F8FAFC","#E2E8F0"],["Paid",totalP,"#166534","#F0FDF4","#86EFAC"],["Pending",totalN,"#92400E","#FFFBEB","#FCD34D"],["Partially Paid",totalPart,"#1E40AF","#EFF6FF","#93C5FD"]].map(([l,v,color,bg,border])=>(<div key={l} style={{background:bg,border:`1px solid ${border}`,borderRadius:12,padding:"14px 16px"}}><div style={{fontSize:11,fontWeight:600,color,textTransform:"uppercase",letterSpacing:"0.05em"}}>{l}</div><div style={{fontSize:22,fontWeight:700,color,marginTop:4}}>{inr(v)}</div></div>))}
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:20}}>
        {[["GST Companies",filtered.filter(r=>r.gst).reduce((a,r)=>a+r.pay,0),"#166534","#F0FDF4","#86EFAC"],["Non-GST Companies",filtered.filter(r=>!r.gst).reduce((a,r)=>a+r.pay,0),"#64748B","#F8FAFC","#E2E8F0"]].map(([l,v,color,bg,border])=>(<div key={l} style={{background:bg,border:`1px solid ${border}`,borderRadius:12,padding:"14px 16px"}}><div style={{fontSize:11,fontWeight:600,color,textTransform:"uppercase",letterSpacing:"0.05em"}}>{l}</div><div style={{fontSize:20,fontWeight:700,color,marginTop:4}}>{inr(v)}</div></div>))}
      </div>
      <div style={S.card}>
        <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap",alignItems:"center"}}>
          <select value={fStaff} onChange={e=>setFS(e.target.value)} style={{...S.inp,width:"auto"}}><option value="">All Staff</option>{db.staff.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <select value={fStatus} onChange={e=>setFSt(e.target.value)} style={{...S.inp,width:"auto"}}><option value="">All Status</option>{["Paid","Pending","Partially Paid"].map(s=><option key={s}>{s}</option>)}</select>
          <select value={fGst} onChange={e=>setFG(e.target.value)} style={{...S.inp,width:"auto"}}><option value="">All Types</option><option value="gst">GST Only</option><option value="nongst">Non-GST Only</option></select>
          <SearchBar value={search} onChange={setSearch} placeholder="Search staff or company…"/>
          <button onClick={exportPay} style={{...S.btn("#10B981"),padding:"7px 12px",fontSize:12}}>⬇ CSV</button>
        </div>
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr style={{background:"#F8FAFC"}}>{["Staff","Role","Date","Shift","Company","Type","Pay","Status","Paid On","Change"].map(h=><th key={h} style={S.thc}>{h}</th>)}</tr></thead>
            <tbody>
              {filtered.length===0&&<tr><td colSpan={10} style={{padding:20,textAlign:"center",color:"#94A3B8",fontSize:13}}>No shifts for {MONTHS[vM]} {vY}</td></tr>}
              {filtered.map(r=>(<tr key={r.key} style={{borderBottom:"1px solid #F1F5F9",background:r.status==="Paid"?"#F0FDF4":r.status==="Partially Paid"?"#EFF6FF":"#fff"}}><td style={S.tdc({fontWeight:600})}>{r.person.name}</td><td style={S.tdc({color:"#64748B",fontSize:12})}>{r.person.designation}</td><td style={S.tdc({color:"#64748B"})}>{r.d} {MS[vM]}</td><td style={S.tdc()}>{r.sh==="Day"?"☀️":"🌙"} {r.sh}</td><td style={S.tdc()}>{r.company}</td><td style={S.tdc()}><GstBadge gst={r.gst}/></td><td style={S.tdc({fontWeight:600,color:"#166534"})}>{inr(r.pay)}</td><td style={S.tdc()}><PayBadge status={r.status}/></td><td style={S.tdc({color:"#64748B"})}>{r.paidDate?fdate(r.paidDate):"—"}</td><td style={S.tdc()}><select value={r.status} onChange={e=>setSt(r.person.id,r.d,r.sh,e.target.value)} style={{...S.inp,width:"auto",padding:"4px 6px",fontSize:11}}>{["Pending","Paid","Partially Paid"].map(s=><option key={s}>{s}</option>)}</select></td></tr>))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── Settings ── */
function SetPage({dbState,update,toast$,onLogout}){
  const db=dbState;
  const [form,setForm]=useState({current:"",newPw:"",confirm:""});
  const [show,setShow]=useState({current:false,newPw:false,confirm:false});
  const changePw=()=>{if(form.current!==(db.password||DPW)){toast$("Current password incorrect","error");return;}if(form.newPw.length<6){toast$("Min 6 characters","error");return;}if(form.newPw!==form.confirm){toast$("Passwords do not match","error");return;}update({...db,password:form.newPw});setForm({current:"",newPw:"",confirm:""});toast$("Password updated");};
  const resetAll=()=>{if(!window.confirm("Delete ALL data permanently?"))return;update({...SEED,staff:[],companies:[],password:db.password},{replace:true});toast$("All data reset");};
  return(
    <div style={{padding:24}}>
      <h2 style={{margin:"0 0 20px",fontSize:20,fontWeight:700}}>⚙️ Settings</h2>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:20,maxWidth:820}}>
        <div style={S.card}>
          <h3 style={{margin:"0 0 16px",fontSize:15,fontWeight:700}}>🔐 Change Password</h3>
          {[["Current Password","current"],["New Password","newPw"],["Confirm New Password","confirm"]].map(([label,key])=>(<FR key={key} label={label}><div style={{position:"relative"}}><input type={show[key]?"text":"password"} value={form[key]} onChange={e=>setForm(f=>({...f,[key]:e.target.value}))} style={{...S.inp,paddingRight:36}} placeholder="••••••••"/><button onClick={()=>setShow(v=>({...v,[key]:!v[key]}))} style={{position:"absolute",right:8,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",cursor:"pointer",fontSize:14,color:"#94A3B8"}}>{show[key]?"🙈":"👁️"}</button></div></FR>))}
          <button onClick={changePw} style={S.btn()}>Update Password</button>
        </div>
        <div style={{...S.card,border:"1px solid #FCA5A5"}}>
          <h3 style={{margin:"0 0 16px",fontSize:15,fontWeight:700,color:"#DC2626"}}>⚠️ Danger Zone</h3>
          <p style={{fontSize:13,color:"#64748B",marginBottom:16,lineHeight:1.6}}>Permanently deletes all staff, schedules, advances, penalties, payments and remarks. Password is preserved.</p>
          <button onClick={resetAll} style={S.btn("#EF4444")}>Reset All Data</button>
          <div style={{marginTop:20,paddingTop:16,borderTop:"1px solid #F1F5F9"}}>
            <button onClick={onLogout} style={{...S.btn("#F1F5F9","#EF4444"),width:"100%"}}>🚪 Logout</button>
          </div>
        </div>
      </div>
    </div>
  );
}