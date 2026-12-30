import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Settings, Save, X } from 'lucide-react';
import { supabase, CourtReservation, Professor } from '../../lib/supabase';
import EventModal from './EventModal';
import { addDaysISO, startOfWeekISO, todayISO, formatDateShort, formatTime, hhmmOf, minutesOf, courtLabel } from './reservasUtils';

type ScheduledProfessor = Professor & { weekly_availability: number[] };
type Slot = { date: string; time: string };
type ClassValidation = { professorId: string; date: string; start: string; end: string; repeatWeekly: boolean; event?: CourtReservation };

const ROWS = 32;
const START = 7 * 60;
const END = 23 * 60;
const slots = Array.from({ length: ROWS }, (_, i) => START + i * 30);
const dayNames = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const statuses = ['reservada', 'abierta', 'cerrada'];
const slotId = (day: number, row: number) => day * ROWS + row;
const weekday = (date: string) => (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7;
const timeMinutes = (time: string) => minutesOf(formatTime(time));
const belongsTo = (r: CourtReservation, p: ScheduledProfessor) =>
  r.professor_id === p.id || (!r.professor_id && (r.professor ?? '').trim().toLowerCase() === p.name.trim().toLowerCase());

export default function ClassAvailability({ userName, canBook, canConfigure }: { userName: string; canBook: boolean; canConfigure: boolean }) {
  const [week, setWeek] = useState(() => startOfWeekISO(todayISO()));
  const [professors, setProfessors] = useState<ScheduledProfessor[]>([]);
  const [professorId, setProfessorId] = useState('');
  const [events, setEvents] = useState<CourtReservation[]>([]);
  const [draft, setDraft] = useState<number[] | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [editing, setEditing] = useState<CourtReservation | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysISO(week, i)), [week]);
  const selected = professors.find(p => p.id === professorId) ?? professors[0];
  const selectedEvents = useMemo(() => selected ? events.filter(r => belongsTo(r, selected)) : [], [events, selected]);
  const available = new Set(draft ?? selected?.weekly_availability ?? []);

  useEffect(() => {
    let active = true;
    async function load(initial = false) {
      if (initial) setLoading(true);
      try {
        const [p, r] = await Promise.all([
          supabase.from('professors').select('*').eq('active', true).order('name'),
          supabase.from('court_reservations').select('*').eq('event_type', 'clase')
            .gte('reservation_date', week).lte('reservation_date', addDaysISO(week, 6))
            .in('status', statuses).order('start_time'),
        ]);
        if (!active) return;
        if (p.error || r.error) throw new Error(p.error?.message ?? r.error?.message);
        setProfessors((p.data ?? []) as ScheduledProfessor[]);
        setEvents((r.data ?? []) as CourtReservation[]);
        setError('');
      } catch (e) {
        if (active) setError('No se pudo cargar la disponibilidad. ' + (e instanceof Error ? e.message : ''));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load(true);
    const timer = setInterval(() => void load(), 30000);
    return () => { active = false; clearInterval(timer); };
  }, [week, refresh]);

  function toggle(day: number, row: number) {
    const id = slotId(day, row);
    setDraft(current => current ? current.includes(id) ? current.filter(v => v !== id) : [...current, id] : current);
  }

  function toggleDay(day: number) {
    const ids = slots.map((_, row) => slotId(day, row));
    setDraft(current => {
      if (!current) return current;
      const other = current.filter(id => Math.floor(id / ROWS) !== day);
      return ids.every(id => current.includes(id)) ? other : [...other, ...ids];
    });
  }

  async function saveAvailability() {
    if (!selected || draft === null || !canConfigure) return;
    setSaving(true);
    setError('');
    const value = [...draft].sort((a, b) => a - b);
    const { data, error: err } = await supabase.from('professors')
      .update({ weekly_availability: value }).eq('id', selected.id).select('id,weekly_availability').maybeSingle();
    setSaving(false);
    if (err || !data) { setError('No se pudo guardar la disponibilidad. ' + (err?.message ?? 'Verificá los permisos.')); return; }
    setProfessors(current => current.map(p => p.id === selected.id ? { ...p, weekly_availability: value } : p));
    setDraft(null);
    setRefresh(v => v + 1);
  }

  async function validateClass({ professorId: id, date, start, end, repeatWeekly, event }: ClassValidation): Promise<string | null> {
    const { data: p, error: pError } = await supabase.from('professors').select('id,name,weekly_availability').eq('id', id).maybeSingle();
    if (pError || !p) return 'No se pudo verificar la disponibilidad del profesor.';
    const from = timeMinutes(start), to = timeMinutes(end);
    if (from < START || to > END || to <= from) return 'La clase debe estar entre las 07:00 y las 23:00.';
    const day = weekday(date);
    const enabled = new Set<number>(p.weekly_availability ?? []);
    // Preserve existing bookings when editing only notes or student details.
    const unchanged = event && event.professor_id === id && event.reservation_date === date && timeMinutes(event.start_time) === from && timeMinutes(event.end_time) === to;
    if (!unchanged) {
      for (let i = Math.floor((from - START) / 30); i < Math.ceil((to - START) / 30); i++) {
        if (!enabled.has(slotId(day, i))) return 'El profesor no está disponible durante todo ese horario.';
      }
    }
    const until = repeatWeekly ? addDaysISO(date, 364) : date;
    const query = () => supabase.from('court_reservations')
      .select('id,reservation_date,start_time,end_time,professor_id,professor')
      .eq('event_type', 'clase').in('status', statuses)
      .gte('reservation_date', date).lte('reservation_date', until);
    const [assigned, legacy] = await Promise.all([query().eq('professor_id', id), query().is('professor_id', null)]);
    if (assigned.error || legacy.error) return 'No se pudo verificar si el profesor tiene otra clase.';
    const related = [...(assigned.data ?? []), ...(legacy.data ?? []).filter(r => (r.professor ?? '').trim().toLowerCase() === p.name.trim().toLowerCase())];
    const conflict = related.some(r => r.id !== event?.id && (!repeatWeekly || weekday(r.reservation_date) === day) && timeMinutes(r.start_time) < to && timeMinutes(r.end_time) > from);
    if (conflict && !unchanged) return 'El profesor ya tiene una clase que se superpone con ese horario.';
    return null;
  }

  const closeModal = () => { setSlot(null); setEditing(null); };
  const saved = () => { closeModal(); setRefresh(v => v + 1); };
  const goWeek = (delta: number) => { setWeek(v => addDaysISO(v, delta * 7)); setLoading(true); };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex-1 min-w-[220px]">
          <label htmlFor="availability-professor" className="block text-xs font-bold uppercase text-slate-500 mb-1">Profesor</label>
          <select id="availability-professor" value={selected?.id ?? ''} disabled={draft !== null || loading} onChange={e => { setProfessorId(e.target.value); closeModal(); }} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-semibold text-slate-800">
            {!selected && <option value="">Sin profesores activos</option>}
            {professors.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="flex items-center gap-1">
          <button aria-label="Semana anterior" disabled={draft !== null} onClick={() => goWeek(-1)} className="p-2 rounded-lg border hover:bg-slate-100 disabled:opacity-40"><ChevronLeft size={20}/></button>
          <input aria-label="Elegir semana" type="date" value={week} disabled={draft !== null} onChange={e => { if(e.target.value) { setWeek(startOfWeekISO(e.target.value)); } }} className="px-2 py-2 border rounded-lg text-sm"/>
          <button aria-label="Semana siguiente" disabled={draft !== null} onClick={() => goWeek(1)} className="p-2 rounded-lg border hover:bg-slate-100 disabled:opacity-40"><ChevronRight size={20}/></button>
          <button disabled={draft !== null} onClick={() => setWeek(startOfWeekISO(todayISO()))} className="px-2 py-2 text-sm font-semibold text-sky-700 hover:bg-sky-50 rounded-lg">Hoy</button>
        </div>
        {canConfigure && selected && draft === null && <button onClick={() => setDraft([...(selected.weekly_availability ?? [])])} className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700"><Settings size={16}/> Configurar horarios</button>}
        {draft !== null && <div className="flex gap-2">
          <button disabled={saving} onClick={() => setDraft(null)} className="px-3 py-2 rounded-xl border flex items-center gap-1 text-sm"><X size={16}/> Cancelar</button>
          <button disabled={saving} onClick={saveAvailability} className="px-3 py-2 rounded-xl bg-emerald-600 text-white font-semibold flex items-center gap-1 text-sm"><Save size={16}/> {saving ? 'Guardando...' : 'Guardar horarios'}</button>
        </div>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="font-semibold text-slate-700 flex items-center gap-2"><CalendarDays size={16}/> {formatDateShort(week)} — {formatDateShort(days[6])}</p>
        <div className="flex flex-wrap gap-3 text-xs font-medium text-slate-600">
          <span className="flex items-center gap-1"><span className="w-4 h-4 rounded border bg-white"/> Disponible</span>
          <span className="flex items-center gap-1"><span className="w-4 h-4 rounded bg-slate-200"/> No disponible</span>
          {draft === null && <span className="flex items-center gap-1"><span className="w-4 h-4 rounded bg-emerald-100 border border-emerald-400"/> Clase agendada</span>}
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 text-red-700 border border-red-200 p-3 text-sm">{error}</p>}
      {draft !== null ? <p className="text-sm text-sky-800 bg-sky-50 rounded-lg p-3">Marcá las medias horas disponibles. Tocá el encabezado de un día para habilitar o deshabilitar el día completo. Estos horarios se repiten semanalmente y no modifican las clases ya agendadas.</p>
        : selected && !selected.weekly_availability?.length ? <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3">Este profesor todavía no tiene horarios disponibles configurados.</p>
        : !canBook ? <p className="text-sm text-slate-600">Podés consultar la grilla; para agendar una clase debe haber un turno abierto.</p> : null}
      {loading ? <p className="py-6 text-center text-slate-500">Cargando grilla...</p> : selected && (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[820px] table-fixed border-collapse text-xs">
            <thead className="bg-slate-50">
              <tr><th className="w-[68px] p-2 border-b border-r text-slate-600">Hora</th>{days.map((date, day) => (
                <th key={date} className={'p-2 border-b border-r text-slate-700 ' + (date === todayISO() ? 'bg-sky-100' : '')}>
                  {draft !== null ? <button onClick={() => toggleDay(day)} className="w-full font-bold hover:text-sky-700">{dayNames[day]}</button> : <span>{dayNames[day]}</span>}
                  <span className="block text-[11px] font-normal">{date.slice(8, 10)}/{date.slice(5, 7)}</span>
                </th>
              ))}</tr>
            </thead>
            <tbody>
              {slots.map((start, row) => <tr key={start} className="h-9">
                <th scope="row" className="bg-slate-50 border-b border-r text-slate-600 font-medium">{hhmmOf(start)}</th>
                {days.map((date, day) => {
                  const free = available.has(slotId(day, row));
                  const booked = selectedEvents.filter(r => r.reservation_date === date && timeMinutes(r.start_time) < start + 30 && timeMinutes(r.end_time) > start);
                  return <td key={date} className={'border-b border-r p-0 align-top ' + (free ? 'bg-white' : 'bg-slate-200')}>
                    {draft !== null ? <button aria-label={dayNames[day] + ' ' + hhmmOf(start) + (free ? ' disponible' : ' no disponible')} aria-pressed={free} onClick={() => toggle(day,row)} className="w-full min-h-[35px] hover:bg-sky-100 transition-colors"/>
                      : booked.length ? <div className="space-y-0.5 p-0.5">{booked.map(r => <button key={r.id} disabled={!canBook} title={formatTime(r.start_time)+'–'+formatTime(r.end_time)+' · '+courtLabel(r.court)+' · '+(r.student || 'Clase')} onClick={() => setEditing(r)} className={'w-full text-left rounded border-l-4 px-1.5 py-1 min-h-[31px] text-[11px] font-medium leading-tight break-words ' + (r.status === 'cerrada' ? 'bg-teal-100 border-teal-500 text-teal-900' : 'bg-emerald-100 border-emerald-500 text-emerald-900 hover:bg-emerald-200')}>
                        {(timeMinutes(r.start_time) >= start || row === 0) ? <><b>{formatTime(r.start_time)}–{formatTime(r.end_time)}</b><br/>{r.student || 'Clase'} · C{r.court}</> : <>↳ C{r.court} · {r.student || 'Clase'}</>}
                      </button>)}</div>
                      : <button aria-label={date+' '+hhmmOf(start)+(free ? ' libre' : ' no disponible')} disabled={!free || !canBook || !!error} onClick={() => setSlot({date,time:hhmmOf(start)})} className={'w-full min-h-[35px] ' + (free && canBook ? 'hover:bg-sky-100 cursor-pointer' : 'cursor-default')}/>}
                  </td>;
                })}
              </tr>)}
              <tr><th className="bg-slate-50 p-2 border-r text-slate-600">23:00</th><td colSpan={7} className="bg-slate-50"/></tr>
            </tbody>
          </table>
        </div>
      )}
      {(slot || editing) && selected && <EventModal type="clase" event={editing ?? undefined} defaultDate={slot?.date} defaultTime={slot?.time} defaultProfessor={selected} validateClassSlot={validateClass} userName={userName} onClose={closeModal} onSaved={saved}/>}
    </section>
  );
}
