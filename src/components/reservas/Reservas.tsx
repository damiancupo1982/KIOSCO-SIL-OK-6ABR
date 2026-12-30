import { useCallback, useEffect, useState } from 'react';
import { CalendarCheck, CalendarDays, CalendarPlus, ChevronRight, ClipboardCheck, FileSpreadsheet, History, LayoutGrid } from 'lucide-react';
import { supabase, CourtReservation, CourtSession, Shift } from '../../lib/supabase';
import BookingControlPanel from './BookingControlPanel';
import BookingHistory from './BookingHistory';
import CourtCard from './CourtCard';
import EventModal from './EventModal';
import OpenCourtModal from './OpenCourtModal';
import PlayedTurnoModal from './PlayedTurnoModal';
import TurnoView from './TurnoView';
import ReservationsCalendar from './ReservationsCalendar';
import TurnosHistory from './TurnosHistory';
import {
  COURTS,
  addDaysISO,
  courtLabel,
  EventType,
  formatClock,
  formatDateTime,
  formatTime,
  minutesOf,
  nowTimeHHMM,
  todayISO,
} from './reservasUtils';

type Tab = 'canchas' | 'agenda' | 'historial' | 'control' | 'auditoria';

interface EventDraft {
  type: EventType;
  event?: CourtReservation;
  court: number;
  date?: string;
  time?: string;
}

interface OpenDraft {
  court: number;
  reservation?: CourtReservation;
}

export default function Reservas({ shift }: { shift: Shift | null }) {
  const userName = shift?.user_name ?? '';
  const [tab, setTab] = useState<Tab>('canchas');
  const [turnoId, setTurnoId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<CourtSession[]>([]);
  const [lateSessions, setLateSessions] = useState<CourtSession[]>([]);
  const [totals, setTotals] = useState<Record<string, number>>({});
  const [pendingReservations, setPendingReservations] = useState<CourtReservation[]>([]);
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [openDraft, setOpenDraft] = useState<OpenDraft | null>(null);
  const [showPlayed, setShowPlayed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loadError, setLoadError] = useState('');

  const loadBoard = useCallback(async () => {
    const today = todayISO();
    const now = nowTimeHHMM();
    const [sessionsRes, ...reservationResults] = await Promise.all([
      supabase.from('court_sessions').select('*').eq('status', 'abierta'),
      ...COURTS.map(court => supabase.from('court_reservations').select('*')
        .eq('court',court).eq('status','reservada')
        .or(`reservation_date.gt.${today},and(reservation_date.eq.${today},end_time.gt.${now}:00)`)
        .order('reservation_date').order('start_time').limit(2)),
    ]);
    if (sessionsRes.error || reservationResults.some(r=>r.error)) {
      setLoadError('No se pudo cargar el estado de las canchas.');
      return;
    }
    setLoadError('');
    const open = (sessionsRes.data as CourtSession[]) || [];
    setSessions(open);
    setLateSessions(open.filter((s) => s.is_late_entry));
    setPendingReservations(reservationResults.flatMap(r => (r.data as CourtReservation[]) || []));

    if (open.length) {
      const { data: items } = await supabase
        .from('court_session_items')
        .select('session_id, price, quantity')
        .in('session_id', open.map((s) => s.id));
      const sums: Record<string, number> = {};
      for (const i of items || []) {
        sums[i.session_id] = (sums[i.session_id] ?? 0) + Number(i.price) * i.quantity;
      }
      setTotals(sums);
    } else {
      setTotals({});
    }
  }, []);

  useEffect(() => {
    loadBoard();
    const timer = setInterval(loadBoard, 30000);
    return () => clearInterval(timer);
  }, [loadBoard, refreshKey]);

  const refresh = () => setRefreshKey((k) => k + 1);

  const courtEvents = (court: number) => {
    const now = minutesOf(nowTimeHHMM());
    const today = todayISO();
    const pending = pendingReservations.filter(r => r.court===court && (r.reservation_date>today || (r.reservation_date===today && minutesOf(formatTime(r.end_time))>now)));
    const current = pending.find(r=>r.reservation_date===today && minutesOf(formatTime(r.start_time))<=now);
    return { current, next:pending.find(r=>r.id!==current?.id), first:pending[0] };
  };

  // The card keeps showing the actual current event, but opening can prefill
  // an upcoming reservation or class up to ten minutes before it starts.
  const openingReservation = (court: number) => {
    const { current, next } = courtEvents(court);
    if (current) return current;
    if (!next || !['reserva', 'clase'].includes(next.event_type)) return undefined;
    const today = todayISO();
    const offset = next.reservation_date === today ? 0 : next.reservation_date === addDaysISO(today, 1) ? 1440 : Infinity;
    const remaining = offset + minutesOf(formatTime(next.start_time)) - minutesOf(nowTimeHHMM());
    return remaining >= 0 && remaining <= 10 ? next : undefined;
  };

  if (turnoId) {
    return (
      <TurnoView
        sessionId={turnoId}
        shift={shift}
        onBack={() => {
          setTurnoId(null);
          refresh();
        }}
        onClosed={() => {
          setTurnoId(null);
          refresh();
        }}
      />
    );
  }

  const tabs: { id: Tab; label: string; icon: typeof LayoutGrid }[] = [
    { id: 'canchas', label: 'Canchas', icon: LayoutGrid },
    { id: 'agenda', label: 'Agenda', icon: CalendarDays },
    { id: 'historial', label: 'Historial', icon: History },
    { id: 'control', label: 'Control de carga', icon: ClipboardCheck },
    { id: 'auditoria', label: 'Auditoría y CSV', icon: FileSpreadsheet },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex bg-white border border-slate-200 rounded-xl p-1 shadow-sm">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
                tab === t.id ? 'bg-slate-900 text-white shadow' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <t.icon size={16} /> {t.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setShowPlayed(true)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border-2 border-stone-300 hover:border-stone-500 hover:bg-stone-50 text-stone-700 font-semibold shadow-sm transition-colors"
          >
            <CalendarCheck size={18} /> Reserva jugada
          </button>
          <button
            onClick={() => setEventDraft({ type: 'reserva', court: 0 })}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-semibold shadow transition-colors"
          >
            <CalendarPlus size={18} /> Nueva reserva
          </button>
        </div>
      </div>

      {lateSessions.length > 0 && (
        <div className="bg-stone-50 border-2 border-stone-200 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold text-stone-700">Reservas jugadas pendientes de cerrar</p>
          <div className="flex flex-wrap gap-2">
            {lateSessions.map((s) => (
              <button
                key={s.id}
                onClick={() => setTurnoId(s.id)}
                className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-stone-300 hover:border-stone-500 hover:shadow text-sm text-stone-800 transition-all"
              >
                <span className="font-semibold">{courtLabel(s.court)}</span>
                <span className="text-stone-500">
                  {formatDateTime(s.opened_at)} {formatClock(s.opened_at)}
                  {s.planned_end && `-${formatClock(s.planned_end)}`}
                </span>
                <span className="font-semibold">{s.titular_name}</span>
                <ChevronRight size={14} className="text-stone-400" />
              </button>
            ))}
          </div>
        </div>
      )}

      {loadError && <p className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">{loadError}</p>}

      {tab === 'canchas' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
          {COURTS.map((court) => {
            const session = sessions.find((s) => s.court === court && !s.is_late_entry);
            const {current, next, first} = courtEvents(court);
            const reservation = session ? undefined : current;
            const nextEvent = session ? first : next;
            return (
              <CourtCard
                key={court}
                court={court}
                session={session}
                sessionTotal={session ? totals[session.id] ?? 0 : 0}
                reservation={reservation}
                nextEvent={nextEvent}
                onSchedule={() => setEventDraft({ type: 'reserva', court })}
                onOpen={() => {
                  const active = openingReservation(court);
                  if (active && !['reserva','clase'].includes(active.event_type)) {
                    setEventDraft({type:active.event_type,court,event:active}); return;
                  }
                  setOpenDraft({ court, reservation:active });
                }}
                onViewReservation={(event) => setEventDraft({ type: event.event_type, court, event })}
                onViewTurno={() => session && setTurnoId(session.id)}
              />
            );
          })}
        </div>
      )}

      {tab === 'agenda' && (
        <ReservationsCalendar
          refreshKey={refreshKey}
          onEdit={(event) => setEventDraft({ type: event.event_type, court: event.court, event })}
          onOpenTurno={setTurnoId}
          onCreate={(type, court, date, time) => setEventDraft({ type, court, date, time })}
        />
      )}

      {tab === 'historial' && <TurnosHistory refreshKey={refreshKey} />}

      {tab === 'control' && <BookingControlPanel refreshKey={refreshKey} />}

      {tab === 'auditoria' && <BookingHistory refreshKey={refreshKey} />}

      {eventDraft && (
        <EventModal
          type={eventDraft.type}
          event={eventDraft.event}
          defaultCourt={eventDraft.court}
          defaultDate={eventDraft.date}
          defaultTime={eventDraft.time}
          userName={userName}
          onClose={() => setEventDraft(null)}
          onSaved={() => {
            setEventDraft(null);
            refresh();
          }}
          onOpenCourt={(reservation) => {
            setEventDraft(null);
            setOpenDraft({ court: reservation.court, reservation });
          }}
        />
      )}

      {showPlayed && (
        <PlayedTurnoModal
          userName={userName}
          onClose={() => setShowPlayed(false)}
          onDone={(sessionId) => {
            setShowPlayed(false);
            refresh();
            setTurnoId(sessionId);
          }}
        />
      )}

      {openDraft && (
        <OpenCourtModal
          court={openDraft.court}
          reservation={openDraft.reservation}
          userName={userName}
          onClose={() => setOpenDraft(null)}
          onDone={(sessionId) => {
            setOpenDraft(null);
            refresh();
            setTurnoId(sessionId);
          }}
        />
      )}
    </div>
  );
}
