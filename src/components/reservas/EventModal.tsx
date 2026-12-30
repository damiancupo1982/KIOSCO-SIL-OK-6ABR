import { useEffect, useState } from 'react';
import { CalendarPlus, GraduationCap, Loader2, PlayCircle, Plus, Save, Trash2, Trophy, Wrench, X, XCircle } from 'lucide-react';
import { supabase, CourtPlayer, CourtReservation, Professor } from '../../lib/supabase';
import LotPersonInput from './LotPersonInput';
import BookingInfoCard, { OpeningRecord } from './BookingInfoCard';
import { bookingStatusAt, LateStatus, reservationToRecord } from './bookingControl';
import LateBookingWarning from './LateBookingWarning';
import {
  COURTS,
  EVENT_META,
  EventType,
  formatTime,
  formatDateLong,
  hhmmOf,
  minutesOf,
  rpcErrorMessage,
  todayISO,
  nowTimeHHMM,
} from './reservasUtils';

interface EventModalProps {
  type: EventType;
  event?: CourtReservation;
  defaultCourt?: number;
  defaultDate?: string;
  defaultTime?: string;
  defaultProfessor?: Pick<Professor, 'id' | 'name'>;
  validateClassSlot?: (values: { professorId: string; date: string; start: string; end: string; repeatWeekly: boolean; event?: CourtReservation }) => Promise<string | null>;
  userName: string;
  onClose: () => void;
  onSaved: () => void;
  onOpenCourt?: (reservation: CourtReservation) => void;
}

const TITLES: Record<EventType, { create: string; edit: string; icon: typeof Trophy }> = {
  reserva: { create: 'Registrar reserva', edit: 'Reserva', icon: CalendarPlus },
  clase: { create: 'Registrar clase', edit: 'Clase', icon: GraduationCap },
  torneo: { create: 'Registrar torneo', edit: 'Torneo', icon: Trophy },
  mantenimiento: { create: 'Registrar mantenimiento', edit: 'Mantenimiento', icon: Wrench },
};

const DEFAULT_DURATION: Record<EventType, number> = { reserva: 90, clase: 60, torneo: 240, mantenimiento: 120 };

const inputClass =
  'w-full px-3 py-2.5 border-2 border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-sky-500 focus:border-sky-500 disabled:bg-slate-50';
const labelClass = 'block text-xs font-bold uppercase tracking-wide text-slate-500 mb-2';

export default function EventModal({
  type,
  event,
  defaultCourt = 0,
  defaultDate,
  defaultTime,
  defaultProfessor,
  validateClassSlot,
  userName,
  onClose,
  onSaved,
  onOpenCourt,
}: EventModalProps) {
  const isEdit = !!event;
  const multiCourt = type === 'torneo' || type === 'mantenimiento';
  const editable = !isEdit || event!.status === 'reservada';
  const initialStart = event ? formatTime(event.start_time) : defaultTime ?? '18:00';

  const [courts, setCourts] = useState<number[]>([event?.court ?? defaultCourt]);
  const [date, setDate] = useState(event?.reservation_date ?? defaultDate ?? todayISO());
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(
    event ? formatTime(event.end_time) : hhmmOf(minutesOf(initialStart) + DEFAULT_DURATION[type])
  );
  const [titular, setTitular] = useState<CourtPlayer>({
    lot: event?.titular_lot ?? '',
    name: event?.titular_name ?? '',
    socio_id: null,
    is_socio: false,
  });
  const [title, setTitle] = useState(event?.title ?? '');
  const [professor, setProfessor] = useState(event?.professor ?? defaultProfessor?.name ?? '');
  const [professorId, setProfessorId] = useState<string>(event?.professor_id ?? defaultProfessor?.id ?? '');
  const [professorList, setProfessorList] = useState<Professor[]>([]);
  const [classPlayers, setClassPlayers] = useState<CourtPlayer[]>(() => {
    const saved = event?.scheduled_players;
    if (saved?.length) return saved.map(p => ({ ...p }));
    return [{ lot: '', name: event?.student ?? '', socio_id: null, is_socio: false }];
  });
  const filledClassPlayers = classPlayers.filter(p => p.name.trim()).map(p => ({ ...p, name: p.name.trim(), lot: p.lot.trim() }));
  const student = filledClassPlayers.map(p => p.name).join(', ');
  const changeClassPlayer = (i: number, field: 'lot' | 'name', value: string) =>
    setClassPlayers(prev => prev.map((p, j) => j === i ? { ...p, [field]: value, socio_id: null, is_socio: false } : p));
  const [classAmount, setClassAmount] = useState(event?.class_amount == null ? '' : String(event.class_amount));
  const [repeatWeekly, setRepeatWeekly] = useState(false);
  const [notes, setNotes] = useState(event?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [lateWarning, setLateWarning] = useState<LateStatus | null>(null);
  const [opened, setOpened] = useState<OpeningRecord | undefined>(undefined);
  const eventRecord = event ? reservationToRecord(event) : null;

  useEffect(() => {
    if (!event?.booking_status) return;
    supabase
      .from('court_sessions')
      .select('opened_at, opened_by')
      .eq('reservation_id', event.id)
      .maybeSingle()
      .then(({ data }) => setOpened((data as OpeningRecord) ?? null));
  }, [event]);

  useEffect(() => {
    supabase.from('professors').select('*').eq('active', true).order('name').then(({ data }) => {
      setProfessorList((data || []) as Professor[]);
    });
  }, []);

  useEffect(() => {
    if (!event || !multiCourt) return;
    supabase
      .from('court_reservations')
      .select('court')
      .eq('event_group', event.event_group)
      .eq('status', event.status)
      .then(({ data }) => {
        if (data?.length) setCourts(data.map((r) => r.court as number).sort());
      });
  }, [event, multiCourt]);

  const toggleCourt = (c: number) => {
    if (!multiCourt) return setCourts([c]);
    setCourts((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c].sort()));
  };

  const changeStart = (value: string) => {
    if (value && end && minutesOf(end) > minutesOf(start)) {
      setEnd(hhmmOf(minutesOf(value) + minutesOf(end) - minutesOf(start)));
    }
    setStart(value);
  };

  const handleSave = async (lateAcknowledged = false) => {
    setError('');
    if (!courts.length) return setError('Seleccione al menos una cancha.');
    if (!date || !start || !end) return setError('Complete fecha, hora desde y hora hasta.');
    if (minutesOf(end) <= minutesOf(start)) return setError('La hora "hasta" debe ser posterior a la hora "desde".');
    if (type === 'reserva' && !titular.name.trim()) return setError('Ingrese el nombre del titular.');
    if (type === 'torneo' && !title.trim()) return setError('Ingrese el nombre del torneo.');
    if (type === 'clase') {
      if (!professorId) return setError('Seleccione un profesor.');
      if (classPlayers.some(p => p.lot.trim() && !p.name.trim())) return setError('Completá el nombre de cada jugador que tenga un lote.');
      if (classAmount.trim() !== '' && (!Number.isFinite(Number(classAmount)) || Number(classAmount) < 0 || Number(classAmount) > 9999999999.99)) return setError('Ingrese un importe válido.');
      if (repeatWeekly && (!student.trim() || classAmount.trim() === '')) return setError('Ingrese el alumno o grupo y el importe de la clase recurrente.');
    }
    if (!isEdit && !lateAcknowledged) {
      const predicted = bookingStatusAt(new Date(), date, start);
      if (predicted === 'carga_tardia' || predicted === 'carga_fuera_de_fecha') return setLateWarning(predicted);
    }
    setSaving(true);
    if (type === 'clase' && validateClassSlot) {
      try {
        const validation = await validateClassSlot({ professorId, date, start, end, repeatWeekly: !isEdit && repeatWeekly, event });
        if (validation) { setSaving(false); setError(validation); return; }
      } catch { setSaving(false); setError('No se pudo verificar la disponibilidad del profesor.'); return; }
    }
    const { error: rpcError } = await supabase.rpc('save_court_event', {
      p_group_id: event?.event_group ?? null,
      p_event_type: type,
      p_courts: courts,
      p_date: date,
      p_start: start,
      p_end: end,
      p_titular_name: type === 'reserva' ? titular.name : '',
      p_titular_lot: type === 'reserva' ? titular.lot : '',
      p_title: multiCourt ? title : '',
      p_professor: type === 'clase' ? professor : '',
      p_student: type === 'clase' ? student : '',
      p_notes: notes,
      p_professor_id: type === 'clase' && professorId ? professorId : null,
      p_user: userName,
      ...(type === 'clase' ? {
        p_class_amount: classAmount.trim() === '' ? null : Number(classAmount),
        p_repeat_weekly: !isEdit && repeatWeekly,
        p_scheduled_players: filledClassPlayers,
      } : {}),
    });
    setSaving(false);
    if (rpcError) {
      const conflict = rpcError.message.match(/weekly_conflict:(\d{4}-\d{2}-\d{2}):\s*(.*)/);
      return setError(conflict ? `No se guardó ninguna clase: ${formatDateLong(conflict[1])}. ${rpcErrorMessage(conflict[2])}` : rpcErrorMessage(rpcError.message));
    }
    onSaved();
  };

  const handleCancelEvent = async (future = false) => {
    if (!event || !window.confirm(future
      ? '¿Cancelar esta clase y todas las siguientes de la serie? Las clases ya realizadas no se modificarán.'
      : `¿Cancelar este evento (${EVENT_META[type].label})?`)) return;
    setSaving(true);
    const { error: rpcError } = await supabase.rpc('cancel_court_event', { p_group_id: event.event_group, ...(future ? { p_future: true } : {}) });
    setSaving(false);
    if (rpcError) return setError(rpcErrorMessage(rpcError.message));
    onSaved();
  };

  const meta = EVENT_META[type];
  const Icon = TITLES[type].icon;

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className={`p-2 rounded-xl ${meta.chip}`}>
              <Icon size={20} />
            </div>
            <h3 className="text-lg font-bold text-slate-800">{isEdit ? TITLES[type].edit : TITLES[type].create}</h3>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500">
            <X size={20} />
          </button>
        </div>

        <div className="p-6 space-y-4 overflow-y-auto">
          {eventRecord && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <BookingInfoCard record={eventRecord} opened={opened} />
            </div>
          )}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className={labelClass.replace(' mb-2', '')}>{multiCourt ? 'Canchas' : 'Cancha'}</label>
              {multiCourt && editable && (
                <button
                  type="button"
                  onClick={() => setCourts(courts.length === COURTS.length ? [] : [...COURTS])}
                  className="text-xs font-semibold text-sky-700 hover:underline"
                >
                  {courts.length === COURTS.length ? 'Quitar todas' : 'Todas las canchas'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {COURTS.map((c) => (
                <button
                  key={c}
                  type="button"
                  disabled={!editable}
                  onClick={() => toggleCourt(c)}
                  className={`py-2.5 rounded-xl font-bold text-sm border-2 transition-all ${
                    courts.includes(c)
                      ? `${meta.chip} border-transparent shadow`
                      : 'bg-white border-slate-200 text-slate-700 hover:border-slate-400'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={labelClass}>Fecha</label>
              <input type="date" value={date} disabled={!editable} onChange={(e) => setDate(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Desde</label>
              <input type="time" step={300} value={start} disabled={!editable} onChange={(e) => changeStart(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Hasta</label>
              <input type="time" step={300} value={end} disabled={!editable} onChange={(e) => setEnd(e.target.value)} className={inputClass} />
            </div>
          </div>

          {type === 'reserva' && <fieldset disabled={!editable || saving}><LotPersonInput label="Titular" value={titular} onChange={setTitular} highlight allowManualName /></fieldset>}

          {type === 'clase' && (
            <div className="space-y-3">
              <div>
                <label className={labelClass}>Profesor</label>
                <select
                  value={professorId}
                  disabled={!editable}
                  onChange={(e) => {
                    setProfessorId(e.target.value);
                    const prof = professorList.find((p) => p.id === e.target.value);
                    setProfessor(prof?.name ?? '');
                  }}
                  className={inputClass}
                >
                  <option value="">Sin profesor</option>
                  {professorList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div className="space-y-2">
                <label className={labelClass}>Jugadores de la clase ({filledClassPlayers.length})</label>
                <div className="grid grid-cols-[1fr_88px_32px] gap-2 text-xs text-slate-500 font-semibold">
                  <span>Nombre y apellido</span><span>Lote / EXT</span><span />
                </div>
                {classPlayers.map((player, i) => (
                  <div key={i} className="grid grid-cols-[1fr_88px_32px] gap-2 items-center">
                    <input aria-label={`Nombre jugador ${i+1}`} value={player.name} disabled={!editable || saving}
                      onChange={e => changeClassPlayer(i, 'name', e.target.value)} className={inputClass} placeholder={`Jugador ${i+1}`} />
                    <input aria-label={`Lote jugador ${i+1}`} value={player.lot} disabled={!editable || saving}
                      onChange={e => changeClassPlayer(i, 'lot', e.target.value)} className={inputClass} placeholder="Lote" />
                    {editable && <button type="button" title="Quitar jugador" aria-label={`Quitar jugador ${i+1}`} disabled={saving}
                      onClick={() => setClassPlayers(prev => prev.length===1 ? [{ lot:'', name:'', socio_id:null, is_socio:false }] : prev.filter((_,j)=>j!==i))}
                      className="p-2 rounded-lg text-red-600 hover:bg-red-50"><Trash2 size={16}/></button>}
                  </div>
                ))}
                {editable && <button type="button" disabled={saving || classPlayers.length>=50}
                  onClick={() => setClassPlayers(prev => [...prev, { lot:'', name:'', socio_id:null, is_socio:false }])}
                  className="flex items-center gap-2 px-3 py-2 rounded-xl border-2 border-emerald-200 text-emerald-700 font-semibold text-sm hover:bg-emerald-50 disabled:opacity-50">
                  <Plus size={16}/> Agregar jugador
                </button>}
                <p className="text-xs text-slate-500">Podés completar los lotes que falten al abrir la cancha.</p>
              </div>
              <div>
                <label className={labelClass}>Importe de la clase ($)</label>
                <input type="number" min="0" max="9999999999.99" step="0.01" value={classAmount} disabled={!editable}
                  onChange={(e) => setClassAmount(e.target.value)} className={inputClass} placeholder="Importe acordado" />
                <p className="mt-1 text-xs text-slate-500">Importe de agenda; el cobro se registra por separado.</p>
              </div>
              {!isEdit && (
                <label className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 cursor-pointer">
                  <input type="checkbox" checked={repeatWeekly} disabled={saving} onChange={(e) => setRepeatWeekly(e.target.checked)} className="mt-1 h-4 w-4 accent-emerald-600" />
                  <span>
                    <span className="block text-sm font-semibold text-emerald-900">Clase recurrente semanalmente</span>
                    <span className="block text-xs text-slate-600 mt-1">{repeatWeekly ? 'Se reservará el mismo día, horario y cancha todas las semanas, hasta cancelar la serie.' : 'Sin marcar: clase única.'}</span>
                  </span>
                </label>
              )}
              {event?.class_series_id && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-800">
                  Clase recurrente semanal · Los cambios en esta clase no modifican las otras.
                </div>
              )}
            </div>
          )}

          {multiCourt && (
            <div>
              <label className={labelClass}>{type === 'torneo' ? 'Nombre del torneo' : 'Motivo'}</label>
              <input
                value={title}
                disabled={!editable}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={type === 'torneo' ? 'Ej: Torneo Villanueva' : 'Ej: Cambio de red'}
                className={inputClass}
              />
            </div>
          )}

          <div>
            <label className={labelClass}>Observaciones (opcional)</label>
            <textarea value={notes} disabled={!editable} onChange={(e) => setNotes(e.target.value)} rows={2} className={`${inputClass} resize-none`} />
          </div>

          {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm font-medium">{error}</div>}
        </div>

        <div className="px-6 py-4 border-t border-slate-100 space-y-2">
          {isEdit && editable && (type === 'reserva' || type === 'clase') && onOpenCourt &&
            event!.reservation_date === todayISO() &&
            minutesOf(formatTime(event!.start_time)) <= minutesOf(nowTimeHHMM()) &&
            minutesOf(formatTime(event!.end_time)) > minutesOf(nowTimeHHMM()) && (
            <button
              onClick={() => onOpenCourt(event!)}
              disabled={saving}
              className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-lg transition-colors"
            >
              <PlayCircle size={20} /> ABRIR CANCHA
            </button>
          )}
          {isEdit && editable && event?.class_series_id && date >= todayISO() && (
            <button onClick={() => handleCancelEvent(true)} disabled={saving}
              className="w-full py-2.5 rounded-xl border border-red-200 text-sm font-semibold text-red-700 hover:bg-red-50">
              Cancelar esta clase y las siguientes
            </button>
          )}
          {editable ? (
            <div className="flex gap-2">
              {isEdit && (
                <button
                  onClick={() => handleCancelEvent()}
                  disabled={saving}
                  className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-red-200 text-red-600 hover:bg-red-50 font-semibold transition-colors"
                >
                  <XCircle size={18} /> Cancelar {type === 'mantenimiento' ? 'bloqueo' : type}
                </button>
              )}
              <button
                onClick={() => handleSave()}
                disabled={saving}
                className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl disabled:bg-slate-300 font-semibold transition-colors ${meta.button}`}
              >
                {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                {isEdit ? 'Guardar cambios' : 'Guardar'}
              </button>
            </div>
          ) : (
            <p className="text-center text-sm text-slate-500">Este evento está {event!.status} y no puede modificarse.</p>
          )}
        </div>
      </div>

      {lateWarning && (
        <LateBookingWarning
          status={lateWarning}
          onConfirm={() => {
            setLateWarning(null);
            handleSave(true);
          }}
          onCancel={() => setLateWarning(null)}
        />
      )}
    </div>
  );
}
