import { useState, useRef, useEffect } from 'react';
import Dashboard from './components/Dashboard';

import { callSil, Operator } from './lib/access';
import { LogIn, Store } from 'lucide-react';

export default function App() {
 const [user,setUser]=useState<Operator|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [opening,setOpening]=useState(''),[loading,setLoading]=useState(true);
 const seq=useRef(0);
 const refresh=async()=>{
   const n=++seq.current;
   try{
    const current=sessionStorage.getItem('sil.session')?await callSil('sil_context'):null;
    if(n!==seq.current)return;
    if(!current)sessionStorage.removeItem('sil.session');
    setUser(old=>JSON.stringify(old)===JSON.stringify(current)?old:current);
    setError('');
   }catch(e){if(n===seq.current)setError('No se pudo verificar la sesión. Revisá tu conexión.')}
   finally{if(n===seq.current)setLoading(false)}
 };
 useEffect(()=>{
   refresh();
   const timer=setInterval(()=>{if(sessionStorage.getItem('sil.session'))refresh()},10000);
   window.addEventListener('focus',refresh);
   return ()=>{clearInterval(timer);window.removeEventListener('focus',refresh)};
 },[]);
 const logout=async()=>{
   ++seq.current;
   const pending=callSil('sil_logout').catch(()=>null);
   sessionStorage.removeItem('sil.session');setUser(null);setOpening('');setError('');await pending;
 };
 const run=async(fn:()=>Promise<void>)=>{
   if(busy)return;setBusy(true);setError('');
   try{await fn()}catch(e){const msg=e instanceof Error?e.message:'No se pudo completar la operación';if(user)alert(msg);else setError(msg)}
   finally{setBusy(false)}
 };
 const shiftAction=(action:string,amount:number)=>run(async()=>{
   if(!Number.isFinite(amount)||amount<0)throw Error('Importe inválido');
   await callSil('sil_shift',{action,amount,expected:user?.shift?.id??null});setOpening('');await refresh();
 });
 if(loading)return <div className="p-12 text-center">Verificando sesión…</div>;
 if(!user)return <main className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
 <form className="bg-white rounded-2xl p-8 space-y-5 max-w-md w-full shadow-xl" onSubmit={e=>{
   e.preventDefault();const data=new FormData(e.currentTarget);
   run(async()=>{const token=await callSil('sil_login',{login:data.get('login'),pass:data.get('pass')});
   if(!token)throw Error('Revisá usuario y contraseña. Si hubo muchos intentos, esperá cinco minutos.');
   sessionStorage.setItem('sil.session',token);await refresh()});
 }}>
 <Store className="text-teal-600" size={36}/><h1 className="font-bold text-2xl">Villanueva Pádel · SIL</h1>
 <p className="text-slate-600">Ingresá con tu usuario. El turno se comparte con la oficina.</p>
 <label className="block">Usuario<input required name="login" autoComplete="username" className="block w-full border rounded-xl p-3 mt-1"/></label>
 <label className="block">Contraseña<input required name="pass" type="password" autoComplete="current-password" className="block w-full border rounded-xl p-3 mt-1"/></label>
 {error&&<p role="alert" className="text-red-700">{error}</p>}
 <button disabled={busy} className="w-full bg-teal-700 rounded-xl p-3 text-white font-bold flex justify-center gap-2"><LogIn/>{busy?'Verificando…':'Ingresar'}</button></form></main>;
 return <>
 {error&&<p className="p-3 bg-amber-100">{error}</p>}
 {!user.shift&&user.modules.includes('caja')&&<form className="bg-slate-800 text-white p-3 flex flex-wrap gap-3 items-center justify-center" onSubmit={e=>{e.preventDefault();shiftAction('open',Number(opening))}}>
 <span>Sin turno abierto</span><input required type="number" min="0" step="0.01" placeholder="Efectivo inicial" value={opening} onChange={e=>setOpening(e.target.value)} className="p-2 rounded text-slate-900"/>
 <button disabled={busy} className="bg-teal-700 px-4 py-2 rounded-lg">Abrir turno</button></form>}
 <Dashboard key={user.id} operator={user} logout={logout} refresh={refresh} shift={user.shift} onCloseShift={value=>shiftAction('close',value)}/>
 </>;
}