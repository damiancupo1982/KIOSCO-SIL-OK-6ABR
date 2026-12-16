import {useState,useEffect,useRef} from 'react';
import {callSil, Operator} from '../lib/access';
type Row={id:string;day:string;at_time:string;student:string;lot:string;teacher:string;title:string;qty:number;amount:number;paid:boolean};
type Catalog={teachers:{id:string;name:string}[];products:{id:string;name:string;price:number}[];rows:Row[]};
const money=(n:number)=>n.toLocaleString('es-AR',{style:'currency',currency:'ARS'});
const input='block w-full mt-1 border border-slate-300 bg-white rounded-lg px-3 py-2 text-slate-900';
const button='px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-semibold disabled:opacity-50';
function localNow(){return new Date(Date.now()-10800000).toISOString()}
function fresh(){return {id:crypto.randomUUID(),student:'',lot:'',day:localNow().slice(0,10),time:localNow().slice(11,16),product:'',teacher:'',qty:1}}
export default function Clases({operator,refresh}:{operator:Operator;refresh:()=>void}){
 const [db,setDb]=useState<Catalog>({teachers:[],products:[],rows:[]});
 const [form,set]=useState(fresh),[pending,pick]=useState<Row|null>(null),[method,pay]=useState('');
 const [busy,lock]=useState(false),[error,fail]=useState(''),[notice,tell]=useState('');
 const sending=useRef(false),serial=useRef(0);
 const load=async()=>{const n=++serial.current;try{const r=await callSil('sil_lessons');if(n===serial.current)setDb({teachers:r.teachers||[],products:r.products||[],rows:r.rows||[]})}catch{fail('No se pudo consultar Clases. Actualizá la sesión.')}};
 useEffect(()=>{load();const t=setInterval(load,15000);return()=>clearInterval(t)},[]);
 useEffect(()=>{pay('');if(pending&&!operator.shift)pick(null)},[operator.shift?.id]);
 const teacher=operator.teacher||form.teacher, product=db.products.find(x=>x.id===form.product);
 const amount=pending?.amount??Number(product?.price||0)*form.qty;
 const reset=()=>{set(fresh());pay('');pick(null);fail('')};
 return <section className="space-y-5 text-sm">
 <div className="rounded-xl bg-slate-100 p-4 font-semibold">{operator.shift?'Los cobros se suman al turno abierto de la oficina.':'Turno cerrado. Podés guardar clases pendientes sin mover dinero.'}</div>
 <form className="space-y-4" onSubmit={async e=>{
 e.preventDefault();if(sending.current)return;
 if(pending&&!method)return;
 if(method&&!confirm('Confirmar cobro de '+money(amount)+' por '+method+' para '+(pending?.student||form.student)+' en la caja compartida'))return;
 sending.current=true;lock(true);fail('');tell('');
 try{const result=await callSil('sil_lesson',{p:{...form,teacher,amount,method,id:pending?.id||form.id,existing:!!pending,shift:operator.shift?.id||null}});
 reset();tell(result.paid?'Clase cobrada y registrada en caja.':'Clase guardada. Queda pendiente de cobro.')}
 catch(e){fail(e instanceof Error?e.message:'Revisá el listado antes de reintentar.')}
 finally{await load();refresh();lock(false);sending.current=false}
 }}>
 <fieldset disabled={busy} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
 {pending?<p className="sm:col-span-2 font-bold">Cobrar {pending.title} · {pending.student} · {pending.day} · {pending.teacher}</p>:<>
 <label>Profesor<select className={input} required disabled={!!operator.teacher} value={teacher} onChange={e=>set({...form,teacher:e.target.value})}><option value="">Seleccioná profesor</option>{db.teachers.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
 <label>Clase<select required className={input} value={form.product} onChange={e=>set({...form,product:e.target.value})}><option value="">Seleccioná clase</option>{db.products.map(p=><option key={p.id} value={p.id}>{p.name} · {money(p.price)}</option>)}</select></label>
 <label>Cantidad a facturar<input className={input} type="number" required min="1" max="50" value={form.qty||''} onChange={e=>set({...form,qty:Number(e.target.value)})}/></label>
 <label>Alumno<input required className={input} maxLength={120} value={form.student} onChange={e=>set({...form,student:e.target.value})}/></label>
 <label>Fecha de clase<input required className={input} type="date" max={localNow().slice(0,10)} value={form.day} onChange={e=>set({...form,day:e.target.value})}/></label>
 <label>Hora<input required className={input} type="time" value={form.time} onChange={e=>set({...form,time:e.target.value})}/></label></>}
 <label>Lote<input className={input} maxLength={80} disabled={!!pending?.lot} required={!!method&&method!=='efectivo'} value={form.lot} onChange={e=>set({...form,lot:e.target.value})}/></label>
 <label>Cobro<select disabled={!operator.shift} required={!!pending} className={input} value={method} onChange={e=>pay(e.target.value)}><option value="">{pending?'Elegí un medio':'Pendiente de cobro'}</option><option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option><option value="qr">QR</option><option value="expensas">Expensas</option></select></label>
 <div className="self-end text-xl font-bold">{money(amount)}</div>
 </fieldset>
 <div className="flex flex-wrap gap-3"><button disabled={busy||!!pending&&!operator.shift||!!method&&!operator.shift} className={button}>{busy?'Guardando…':pending?'Confirmar cobro':method?'Registrar y cobrar':'Guardar pendiente'}</button>{pending&&<button type="button" disabled={busy} onClick={reset}>Cancelar</button>}</div>
 {error&&<p role="alert" className="text-red-700 font-semibold">{error}</p>}{notice&&<p role="status" className="text-teal-800 font-semibold">{notice}</p>}
 </form>
 <div className="border-t pt-4 flex justify-between"><h3 className="font-bold">Pendientes y cobros de este módulo · últimos 30 días de clases cobradas</h3><button className="text-blue-700" onClick={()=>{refresh();load()}}>Actualizar</button></div>
 {!db.rows.length&&<p>No hay clases registradas en este módulo.</p>}
 {db.rows.map(r=><div key={r.id} className="flex flex-wrap items-center gap-3 p-3 rounded-xl border"><div className="flex-1"><strong>{r.student} · {r.title} × {r.qty}</strong><p>{r.teacher} · {r.day.split('-').reverse().join('/')} · {r.at_time.slice(0,5)} {r.lot&&' · Lote '+r.lot}</p></div><strong>{money(r.amount)}</strong>{r.paid?<span className="text-teal-800">Cobrada</span>:operator.shift?<button disabled={busy} className={button} onClick={()=>{pick(r);set({...fresh(),lot:r.lot});pay('');tell('');fail('');window.scrollTo(0,0)}}>Cobrar</button>:<span>Pendiente</span>}</div>)}
 </section>
}