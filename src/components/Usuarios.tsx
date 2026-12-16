import {useEffect,useState} from 'react';
import {callSil,labels} from '../lib/access';
import {supabase} from '../lib/supabase';
const blank={id:undefined as string|undefined,username:'',full_name:'',password:'',active:true,modules:['clases'],teacher_id:'',role:'vendedor'};
const input='w-full rounded-lg border p-2 mt-1 bg-white';
export default function Usuarios(){
 const [users,list]=useState<typeof blank[]>([]),[profs,teachers]=useState<{id:string;name:string}[]>([]);
 const [form,set]=useState<typeof blank|null>(null),[busy,lock]=useState(false),[err,fail]=useState('');
 async function load(){try{list(await callSil('sil_accounts'));const {data,error}=await supabase.from('professors').select('id,name').eq('active',true).order('name');if(error)throw Error(error.message);teachers(data||[])}catch(e){fail(String(e))}}
 useEffect(()=>{load()},[]);
 return <section className="space-y-4 text-slate-800"><div className="flex justify-between items-center"><h2 className="text-xl font-bold">Gestión de usuarios</h2><button className="bg-teal-700 text-white rounded-lg p-3" onClick={()=>{set(blank);fail('')}}>Nuevo usuario</button></div>
 {form&&<form className="border rounded-xl p-5 space-y-4 bg-slate-50" onSubmit={async e=>{e.preventDefault();lock(true);fail('');try{await callSil('sil_save_account',{p:form});set(null);await load()}catch(e){fail(String(e))}finally{lock(false)}}}>
 <h3 className="font-bold">{form.id?'Editar usuario':'Crear usuario'}</h3>
 <div className="grid sm:grid-cols-2 gap-3 text-sm">
 <label>Nombre completo<input className={input} required value={form.full_name} onChange={e=>set({...form,full_name:e.target.value})}/></label>
 <label>Usuario<input className={input} required autoComplete="off" value={form.username} onChange={e=>set({...form,username:e.target.value})}/></label>
 <label>Contraseña {form.id?'(en blanco conserva la actual)':'(mínimo 8 caracteres)'}<input className={input} type="password" autoComplete="new-password" required={!form.id} minLength={8} value={form.password} onChange={e=>set({...form,password:e.target.value})}/></label>
 <label>Ficha del profesor<select className={input} value={form.teacher_id||''} onChange={e=>set({...form,teacher_id:e.target.value})}><option value="">Personal de oficina</option>{profs.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div>
 <div className="flex gap-4 flex-wrap"><strong>Módulos habilitados</strong><button type="button" className="text-blue-700" onClick={()=>set({...form,modules:['clases']})}>Solo Clases</button><label><input type="checkbox" checked={form.active} onChange={e=>set({...form,active:e.target.checked})}/> Usuario activo</label></div>
 <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">{Object.entries(labels).filter(([k])=>k!=='configuracion').map(([key,label])=><label key={key}><input type="checkbox" checked={form.modules.includes(key)} onChange={e=>set({...form,modules:e.target.checked?[...form.modules,key]:form.modules.filter(k=>k!==key)})}/> {label}</label>)}</div>
 <p className="text-sm">Clases limita al profesor a su ficha. Ventas permite facturar otros productos. Caja habilita abrir y cerrar turnos. Al guardar, el usuario deberá volver a ingresar.</p>
 <button disabled={busy} className="bg-teal-700 text-white rounded-lg px-4 py-2">Guardar usuario</button><button type="button" className="ml-4" onClick={()=>set(null)}>Cancelar</button></form>}
 {err&&<p className="text-red-700" role="alert">{err}</p>}
 {users.map(u=><div key={u.id} className="border rounded-xl flex items-center justify-between p-4 gap-4"><div><strong>{u.full_name} · {u.username}</strong> {!u.active&&' · Inactivo'}<p className="text-sm text-slate-600">{u.role==='admin'?'Superadministrador':u.modules.map(k=>labels[k as keyof typeof labels]).join(' · ')}</p></div>{u.role!=='admin'&&<button className="font-semibold text-blue-700" onClick={()=>{set({...u,password:''});fail('');window.scrollTo(0,0)}}>Editar</button>}</div>)}</section>
}