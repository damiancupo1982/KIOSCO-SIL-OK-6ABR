import { supabase, Shift } from './supabase';
export const labels={"ventas":"Ventas","reservas":"Reservas","clases":"Clases","stock":"Inventario","movimientos":"Movimientos","caja":"Caja","cuentacorriente":"Cta. Corriente","compras":"Compras","socios":"Socios","profesores":"Profesores","liquidacion":"Liquidación","reportes":"Reportes","configuracion":"Configuración"};
export type Operator={id:string; name:string; admin:boolean; modules:string[]; teacher:string|null; shift:Shift|null};
export async function callSil(name:string,args:Record<string,unknown>={}){
 const {data,error}=await supabase.rpc(name,args);
 if(error)throw Error(error.code==='23505'?'Ese usuario ya existe.':error.message);
 return data;
}