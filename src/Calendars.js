import { useState, useEffect, useCallback } from 'react';
import { supabase } from './supabaseClient';
import { useUser } from './UserContext';

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getDaysInMonth(year, month) { return new Date(year, month + 1, 0).getDate(); }
function getFirstDayOfMonth(year, month) { return new Date(year, month, 1).getDay(); }
function toYMD(date) { return date.toISOString().split('T')[0]; }
function todayYMD() { return toYMD(new Date()); }
function fmtMonthYear(year, month) { return new Date(year, month, 1).toLocaleString('default', { month: 'long', year: 'numeric' }); }
function fmtDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':');
  const hour = parseInt(h);
  const ampm = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return `${h12}:${m} ${ampm}`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function getNthWeekdayLabel(date) {
  const d = new Date(date + 'T00:00:00');
  const dayName = DAY_NAMES[d.getDay()];
  // Calculate true nth: which occurrence of this weekday is it in the month?
  let count = 0;
  for (let i = 1; i <= d.getDate(); i++) {
    if (new Date(d.getFullYear(), d.getMonth(), i).getDay() === d.getDay()) count++;
  }
  const nthLabel = ['','first','second','third','fourth','fifth'][count] || 'last';
  return { value: `monthly_first_${dayName.toLowerCase()}`, label: `Monthly on the ${nthLabel} ${dayName}` };
}

function getRecurrenceOptions(dateStr) {
  if (!dateStr) return [{ value: 'none', label: 'Does not repeat' }];
  const d = new Date(dateStr + 'T00:00:00');
  const dayName = DAY_NAMES[d.getDay()];
  const monthName = MONTH_NAMES[d.getMonth()];
  const dayOfMonth = d.getDate();
  const nthDay = getNthWeekdayLabel(dateStr);
  return [
    { value: 'none', label: 'Does not repeat' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: `Weekly on ${dayName}` },
    nthDay,
    { value: 'annual', label: `Annually on ${monthName} ${dayOfMonth}` },
    { value: 'weekdays', label: 'Every weekday (Monday to Friday)' },
    { value: 'custom', label: 'Custom...' },
  ];
}

const CUSTOM_RECURRENCE_OPTIONS = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every 2 Weeks' },
  { value: 'monthly_date', label: 'Monthly (same date)' },
  { value: 'monthly_first_sunday', label: 'Monthly (1st Sunday)' },
  { value: 'monthly_first_monday', label: 'Monthly (1st Monday)' },
  { value: 'monthly_first_tuesday', label: 'Monthly (1st Tuesday)' },
  { value: 'monthly_first_wednesday', label: 'Monthly (1st Wednesday)' },
  { value: 'monthly_first_thursday', label: 'Monthly (1st Thursday)' },
  { value: 'monthly_first_friday', label: 'Monthly (1st Friday)' },
  { value: 'monthly_first_saturday', label: 'Monthly (1st Saturday)' },
  { value: 'monthly_last_sunday', label: 'Monthly (Last Sunday)' },
  { value: 'monthly_last_friday', label: 'Monthly (Last Friday)' },
];

// ─── Shared styles ────────────────────────────────────────────────────────────
// Maps a solid accent color to its translucent tint (light bg + colored border/text),
// matching the translucent button/badge style used throughout the app.
const TINT_MAP = {
  '#b22222': '#fee2e2', '#dc2626': '#fee2e2',
  '#2563eb': '#dbeafe',
  '#db2777': '#fce7f3',
  '#059669': '#d1fae5', '#16a34a': '#dcfce7',
  '#ca8a04': '#fef3c7', '#b45309': '#fef3c7',
  '#7c3aed': '#ede9fe',
  '#4b5563': '#e4e4e8', '#6b7280': '#e4e4e8',
};
const tint = (color) => {
  const c = color || '#b22222';
  return { bg: TINT_MAP[c] || '#fee2e2', border: c, text: c };
};

const s = {
  tabBtn: (active) => ({ padding: '9px 20px', borderRadius: 8, border: '1px solid #b8b8bf', cursor: 'pointer', fontSize: 14, background: active ? '#c9c9cf' : 'transparent', color: active ? '#18181b' : '#52525b', fontWeight: active ? 600 : 400 }),
  card: { background: '#f7f7f9', borderRadius: 12, padding: '20px 22px', border: '1px solid #c9c9cf', marginBottom: 20 },
  label: { fontSize: 12, color: '#52525b', marginBottom: 5, display: 'block' },
  input: { background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: 8, padding: '8px 12px', color: '#18181b', fontSize: 14, width: '100%', boxSizing: 'border-box' },
  select: { background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: 8, padding: '8px 12px', color: '#18181b', fontSize: 14, width: '100%', boxSizing: 'border-box' },
  btn: (color) => { const t = tint(color); return { padding: '9px 18px', borderRadius: 8, border: `1px solid ${t.border}`, cursor: 'pointer', fontSize: 13, fontWeight: 600, background: t.bg, color: t.text }; },
  ghost: { padding: '7px 14px', borderRadius: 8, border: '1px solid #b8b8bf', cursor: 'pointer', fontSize: 13, background: 'transparent', color: '#52525b' },
  badge: (color) => { const t = tint(color); return { display: 'inline-block', background: t.bg, color: t.text, border: `1px solid ${t.border}`, borderRadius: 4, fontSize: 10, fontWeight: 700, padding: '2px 6px', marginLeft: 4 }; },
};

// ─── Calendar Grid ────────────────────────────────────────────────────────────
function CalendarGrid({ year, month, eventsByDate, onDayClick, onPrev, onNext, renderDot }) {
  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDayOfMonth(year, month);
  const today = todayYMD();
  const cells = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <button onClick={onPrev} style={s.ghost}>‹</button>
        <span style={{ fontSize: 20, fontWeight: 700, color: '#18181b' }}>{fmtMonthYear(year, month)}</span>
        <button onClick={onNext} style={s.ghost}>›</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, marginBottom: 6 }}>
        {DAYS.map(d => <div key={d} style={{ fontSize: 12, color: '#18181b', textAlign: 'center', fontWeight: 700, padding: '6px 0', background: '#e4e4e8', borderRadius: 4 }}>{d}</div>)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
        {cells.map((day, i) => {
          if (!day) return <div key={`e${i}`} style={{ minHeight: 80, background: '#ffffff', borderRadius: 8, border: '1px solid #c9c9cf' }} />;
          const ymd = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const events = eventsByDate[ymd] || [];
          const isToday = ymd === today;
          return (
            <div key={ymd} onClick={() => onDayClick && onDayClick(ymd, events)}
              style={{ minHeight: 80, width: '100%', boxSizing: 'border-box', overflow: 'hidden', background: isToday ? '#fee2e2' : '#cfcfd4', borderRadius: 8, padding: '8px 6px', cursor: onDayClick ? 'pointer' : 'default', border: isToday ? '1px solid #b22222' : '1px solid #c9c9cf' }}>
              <div style={{ fontSize: 14, color: isToday ? '#e05555' : '#52525b', fontWeight: isToday ? 700 : 500, marginBottom: 5 }}>{day}</div>
              {events.slice(0, 3).map((ev, j) => renderDot ? renderDot(ev, j) : (
                <div key={j} style={{ fontSize: 10, color: tint(ev.color).text, background: tint(ev.color).bg, border: `1px solid ${tint(ev.color).border}`, borderRadius: 4, padding: '2px 4px', marginBottom: 3, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontWeight: 500, width: '100%', boxSizing: 'border-box' }}>{ev.label}</div>
              ))}
              {events.length > 3 && <div style={{ fontSize: 11, color: '#52525b' }}>+{events.length - 3} more</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Modal ────────────────────────────────────────────────────────────────────
function Modal({ title, onClose, children }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#f7f7f9', borderRadius: 14, padding: 28, width: 480, maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto', border: '1px solid #c9c9cf' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <span style={{ fontSize: 18, fontWeight: 700, color: '#18181b' }}>{title}</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#52525b', cursor: 'pointer', fontSize: 20 }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// MOVE-IN CALENDAR
// ═══════════════════════════════════════════════════════════════════════════════
function MoveInCalendar() {
  const { isHouseManagerRole, assignedHouseIds } = useUser();
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth());
  const [clients, setClients] = useState([]);
  const [selectedDay, setSelectedDay] = useState(null);
  const [selectedEvents, setSelectedEvents] = useState([]);

  const fetchClients = useCallback(async () => {
    // A house manager with no houses assigned yet should see no move-ins —
    // not every house's.
    if (isHouseManagerRole && assignedHouseIds.length === 0) {
      setClients([]);
      return;
    }
    let query = supabase.from('clients').select('id, full_name, start_date, expected_move_in_date, house_id, houses(name), gender, status')
      .in('status', ['Active', 'Pending'])
      .order('start_date');
    if (isHouseManagerRole) query = query.in('house_id', assignedHouseIds);
    const { data } = await query;
    setClients(data || []);
  }, [isHouseManagerRole, assignedHouseIds]);

  useEffect(() => { fetchClients(); }, [fetchClients]);

  const eventsByDate = {};
  clients.forEach(c => {
    // Active clients use start_date, Pending clients use expected_move_in_date
    const dateKey = c.status === 'Active' ? c.start_date : c.expected_move_in_date;
    if (!dateKey) return;
    if (!eventsByDate[dateKey]) eventsByDate[dateKey] = [];
    eventsByDate[dateKey].push({
      label: c.full_name,
      house: c.houses?.name || '',
      gender: c.gender,
      status: c.status,
      color: c.status === 'Active' ? '#059669' : '#ca8a04',
    });
  });

  return (
    <div>
      <p style={{ fontSize: 13, color: '#4b5563', marginBottom: 20 }}>Clients with a move-in date appear here automatically. Set a client's start date in their profile to add them.</p>
      <div style={s.card}>
        <CalendarGrid year={year} month={month} eventsByDate={eventsByDate}
          onDayClick={(ymd, evs) => { if (evs.length) { setSelectedDay(ymd); setSelectedEvents(evs); } }}
          onPrev={() => { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); }}
          onNext={() => { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); }} />
      </div>
      {selectedDay && (
        <Modal title={`Move-ins on ${fmtDate(selectedDay)}`} onClose={() => setSelectedDay(null)}>
          {selectedEvents.map((ev, i) => (
            <div key={i} style={{ padding: '12px 0', borderBottom: '1px solid #c9c9cf' }}>
              <div style={{ fontWeight: 600, color: '#18181b', fontSize: 14 }}>{ev.label}</div>
              <div style={{ fontSize: 12, color: '#52525b', marginTop: 3 }}>{ev.house} · {ev.gender}</div>
              <span style={{ ...s.badge(ev.color), marginTop: 4 }}>{ev.status}</span>
            </div>
          ))}
        </Modal>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ORG-WIDE HOUSE EVENTS CALENDAR
// Shows one event per org-wide event (scoped to All / Men's / Women's)
// ═══════════════════════════════════════════════════════════════════════════════
function OrgEventsCalendar() {
  const { user, canAddOrgEvents } = useUser();
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth());
  const [events, setEvents] = useState([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedDay, setSelectedDay] = useState(null);
  const [selectedEvents, setSelectedEvents] = useState([]);
  const [form, setForm] = useState({ title: '', description: '', event_date: '', start_time: '', end_time: '', scope: 'all', is_recurring: false, recurrence: 'none' });
  const [saving, setSaving] = useState(false);

  const fetchEvents = useCallback(async () => {
    const { data } = await supabase.from('house_events').select('*').is('house_id', null).order('event_date');
    setEvents(data || []);
  }, []);

  useEffect(() => { fetchEvents(); }, [fetchEvents]);

  const SCOPE_COLORS = { all: '#b22222', mens: '#2563eb', womens: '#db2777' };
  const SCOPE_LABELS = { all: 'All Houses', mens: "Men's Houses", womens: "Women's Houses" };

  // Expand recurring events for current month
  const daysInMonth = getDaysInMonth(year, month);
  const eventsByDate = {};

  events.forEach(ev => {
    const addToDate = (ymd) => {
      if (!eventsByDate[ymd]) eventsByDate[ymd] = [];
      eventsByDate[ymd].push({ ...ev, label: ev.title, color: SCOPE_COLORS[ev.scope] || '#b22222' });
    };

    if (!ev.is_recurring || ev.recurrence === 'none') {
      if (ev.event_date) addToDate(ev.event_date);
    } else {
      const originDate = new Date(ev.event_date + 'T00:00:00');
      for (let d = 1; d <= daysInMonth; d++) {
        const date = new Date(year, month, d);
        const ymd = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const rec = ev.recurrence;
        if (rec === 'daily') {
          addToDate(ymd);
        } else if (rec === 'weekdays' && date.getDay() >= 1 && date.getDay() <= 5) {
          addToDate(ymd);
        } else if (rec === 'annual' && date.getMonth() === originDate.getMonth() && date.getDate() === originDate.getDate()) {
          addToDate(ymd);
        } else if (rec === 'weekly' && date.getDay() === originDate.getDay()) {
          addToDate(ymd);
        } else if (rec === 'biweekly' && date.getDay() === originDate.getDay()) {
          const diffWeeks = Math.round((date - originDate) / (7 * 24 * 60 * 60 * 1000));
          if (diffWeeks % 2 === 0) addToDate(ymd);
        } else if (rec === 'monthly_date' && date.getDate() === originDate.getDate()) {
          addToDate(ymd);
        } else if (rec && rec.startsWith('monthly_first_')) {
          const dayName = rec.replace('monthly_first_', '');
          const dayMap = { sunday:0, monday:1, tuesday:2, wednesday:3, thursday:4, friday:5, saturday:6 };
          const targetDay = dayMap[dayName];
          if (date.getDay() === targetDay) {
            // Check it's the first occurrence of that day in the month
            const firstOccurrence = new Date(year, month, 1);
            while (firstOccurrence.getDay() !== targetDay) firstOccurrence.setDate(firstOccurrence.getDate() + 1);
            if (date.getDate() === firstOccurrence.getDate()) addToDate(ymd);
          }
        } else if (rec && rec.startsWith('monthly_last_')) {
          const dayName = rec.replace('monthly_last_', '');
          const dayMap = { sunday:0, monday:1, tuesday:2, wednesday:3, thursday:4, friday:5, saturday:6 };
          const targetDay = dayMap[dayName];
          if (date.getDay() === targetDay) {
            // Check it's the last occurrence of that day in the month
            const lastOccurrence = new Date(year, month + 1, 0);
            while (lastOccurrence.getDay() !== targetDay) lastOccurrence.setDate(lastOccurrence.getDate() - 1);
            if (date.getDate() === lastOccurrence.getDate()) addToDate(ymd);
          }
        }
      }
    }
  });

  const saveEvent = async () => {
    if (!form.title || !form.event_date) return alert('Title and date are required.');
    setSaving(true);
    const { error: evErr } = await supabase.from('house_events').insert([{
      title: form.title, description: form.description || null,
      event_date: form.event_date, start_time: form.start_time || null, end_time: form.end_time || null,
      scope: form.scope,
      is_recurring: form.is_recurring,
      recurrence: form.is_recurring ? form.recurrence : 'none',
      required_for_levels: form.required_for_levels?.length ? form.required_for_levels : null,
      created_by: user?.id,
    }]);
    setSaving(false);
    if (evErr) { alert('Error saving event: ' + evErr.message); return; }
    setShowAddModal(false);
    setForm({ title: '', description: '', event_date: '', start_time: '', end_time: '', scope: 'all', is_recurring: false, recurrence: 'none', required_for_levels: [] });
    fetchEvents();
  };

  const deleteEvent = async (id) => {
    if (!window.confirm('Delete this event?')) return;
    await supabase.from('house_events').delete().eq('id', id);
    fetchEvents();
    setSelectedDay(null);
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {Object.entries(SCOPE_LABELS).map(([key, label]) => (
            <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <div style={{ width: 10, height: 10, borderRadius: 2, background: SCOPE_COLORS[key] }} />
              <span style={{ fontSize: 12, color: '#52525b' }}>{label}</span>
            </div>
          ))}
        </div>
        {canAddOrgEvents && <button style={s.btn()} onClick={() => setShowAddModal(true)}>+ Add Org Event</button>}
      </div>

      {!canAddOrgEvents && (
        <div style={{ background: '#f7f7f9', border: '1px solid #c9c9cf', borderRadius: 8, padding: '10px 14px', marginBottom: 16, fontSize: 13, color: '#4b5563' }}>
          Contact an admin to add org-wide events.
        </div>
      )}

      <div style={s.card}>
        <CalendarGrid year={year} month={month} eventsByDate={eventsByDate}
          onDayClick={(ymd, evs) => { if (evs.length) { setSelectedDay(ymd); setSelectedEvents(evs); } }}
          onPrev={() => { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); }}
          onNext={() => { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); }}
          renderDot={(ev, j) => (
            <div key={j} style={{ fontSize: 11, color: tint(SCOPE_COLORS[ev.scope]).text, background: tint(SCOPE_COLORS[ev.scope]).bg, border: `1px solid ${tint(SCOPE_COLORS[ev.scope]).border}`, borderRadius: 4, padding: '2px 6px', marginBottom: 3, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontWeight: 500 }}>{ev.label}</div>
          )}
        />
      </div>

      {selectedDay && (
        <Modal title={fmtDate(selectedDay)} onClose={() => setSelectedDay(null)}>
          {selectedEvents.map((ev, i) => (
            <div key={i} style={{ padding: '12px 0', borderBottom: '1px solid #c9c9cf' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div style={{ fontWeight: 600, color: '#18181b', fontSize: 14 }}>{ev.title}</div>
                  <div style={{ fontSize: 12, color: '#52525b', marginTop: 2 }}>{SCOPE_LABELS[ev.scope] || ev.scope}</div>
                  {ev.start_time && <div style={{ fontSize: 12, color: '#52525b' }}>{fmtTime(ev.start_time)}{ev.end_time ? ` – ${fmtTime(ev.end_time)}` : ''}</div>}
                  {ev.description && <div style={{ fontSize: 13, color: '#52525b', marginTop: 4 }}>{ev.description}</div>}
                  {ev.is_recurring && <span style={s.badge('#7c3aed')}>Recurring · {ev.recurrence}</span>}
                </div>
                {canAddOrgEvents && (
                  <button onClick={() => deleteEvent(ev.id)} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 12 }}>Delete</button>
                )}
              </div>
            </div>
          ))}
        </Modal>
      )}

      {showAddModal && (
        <Modal title="Add Org-Wide Event" onClose={() => setShowAddModal(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label style={s.label}>Applies To *</label>
              <select value={form.scope} onChange={e => setForm(f => ({ ...f, scope: e.target.value }))} style={s.select}>
                <option value="all">All Houses</option>
                <option value="mens">Men's Houses Only</option>
                <option value="womens">Women's Houses Only</option>
              </select>
            </div>
            <div>
              <label style={s.label}>Required For Levels (portal only)</label>
              <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 8px 0' }}>Select which levels this event is required for. Clients on unselected levels won't see it. Leave all unselected to show to everyone.</p>
              <div style={{ display: 'flex', gap: 8 }}>
                {[1,2,3,4].map(lvl => (
                  <button key={lvl} type="button"
                    onClick={() => {
                      const current = form.required_for_levels || [];
                      const updated = current.includes(lvl) ? current.filter(l => l !== lvl) : [...current, lvl];
                      setForm(f => ({ ...f, required_for_levels: updated }));
                    }}
                    style={{ padding: '7px 14px', borderRadius: 8, border: `1px solid ${(form.required_for_levels || []).includes(lvl) ? '#b22222' : '#b8b8bf'}`, background: (form.required_for_levels || []).includes(lvl) ? '#fee2e2' : 'transparent', color: (form.required_for_levels || []).includes(lvl) ? '#dc2626' : '#52525b', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                    Level {lvl}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label style={s.label}>Event Title *</label>
              <input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} style={s.input} placeholder="e.g. House Meeting, AA Meeting" />
            </div>
            <div>
              <label style={s.label}>Date *</label>
              <input type="date" value={form.event_date} onChange={e => setForm(f => ({ ...f, event_date: e.target.value }))} style={s.input} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div><label style={s.label}>Start Time</label><input type="text" value={form.start_time} onChange={e => setForm(f => ({ ...f, start_time: e.target.value }))} style={s.input} placeholder="e.g. 7:00 PM" /></div>
              <div><label style={s.label}>End Time</label><input type="text" value={form.end_time} onChange={e => setForm(f => ({ ...f, end_time: e.target.value }))} style={s.input} placeholder="e.g. 8:00 PM" /></div>
            </div>
            <div>
              <label style={s.label}>Description</label>
              <textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} style={{ ...s.input, height: 70, resize: 'vertical' }} />
            </div>
            <div>
              <label style={s.label}>Repeat</label>
              <select value={form.recurrence} onChange={e => {
                const val = e.target.value;
                if (val === 'custom') return; // keep open, user picks from custom below
                setForm(f => ({ ...f, recurrence: val, is_recurring: val !== 'none', showCustom: false }));
              }} style={s.select}>
                {getRecurrenceOptions(form.event_date).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            {form.recurrence === 'custom' && (
              <div>
                <label style={s.label}>Custom Recurrence</label>
                <select onChange={e => setForm(f => ({ ...f, recurrence: e.target.value, is_recurring: true }))} style={s.select} defaultValue="">
                  <option value="" disabled>Select...</option>
                  {CUSTOM_RECURRENCE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowAddModal(false)} style={s.ghost}>Cancel</button>
              <button onClick={saveEvent} disabled={saving} style={s.btn()}>{saving ? 'Saving...' : 'Save Event'}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// HOUSE-SPECIFIC CALENDAR (used inside Houses.js modal tab)
// ═══════════════════════════════════════════════════════════════════════════════
export function HouseCalendarTab({ houseId, houseType }) {
  const { user, isHouseManagerRole, assignedHouseIds, hasFullAccess } = useUser();
  const canEdit = hasFullAccess || (isHouseManagerRole && assignedHouseIds.includes(houseId));
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth());
  const [events, setEvents] = useState([]);
  const [orgEvents, setOrgEvents] = useState([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedDay, setSelectedDay] = useState(null);
  const [selectedEvents, setSelectedEvents] = useState([]);
  const [form, setForm] = useState({ title: '', description: '', event_date: '', start_time: '', end_time: '', is_recurring: false, recurrence: 'none' });
  const [saving, setSaving] = useState(false);

  const fetchEvents = useCallback(async () => {
    const { data } = await supabase.from('house_events').select('*').eq('house_id', houseId).order('event_date');
    setEvents(data || []);
  }, [houseId]);

  const fetchOrgEvents = useCallback(async () => {
    // Pull all org-wide events (house_id is null), then filter by scope client-side
    const { data } = await supabase.from('house_events').select('*').is('house_id', null).order('event_date');
    const matchingScopes = houseType === 'Women' ? ['all', 'womens', null] : ['all', 'mens', null];
    setOrgEvents((data || []).filter(ev => matchingScopes.includes(ev.scope)));
  }, [houseType]);

  useEffect(() => { fetchEvents(); fetchOrgEvents(); }, [fetchEvents, fetchOrgEvents]);

  const daysInMonth = getDaysInMonth(year, month);

  const expandRecurring = (evList, isOrg) => {
    const result = {};
    evList.forEach(ev => {
      const addToDate = (ymd) => {
        if (!result[ymd]) result[ymd] = [];
        let color;
        if (!isOrg) {
          color = '#4b5563'; // gray for house-specific events
        } else if (ev.scope === 'womens') {
          color = '#db2777'; // pink for women's
        } else if (ev.scope === 'mens') {
          color = '#2563eb'; // blue for men's
        } else {
          color = '#b22222'; // red for all-houses org events
        }
        result[ymd].push({ ...ev, label: ev.title, color, isOrg });
      };
      if (!ev.is_recurring || !ev.recurrence || ev.recurrence === 'none') {
        if (ev.event_date) addToDate(ev.event_date);
      } else {
        const originDate = new Date(ev.event_date + 'T00:00:00');
        for (let d = 1; d <= daysInMonth; d++) {
          const date = new Date(year, month, d);
          const ymd = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          const rec = ev.recurrence;
          if (rec === 'daily') {
            addToDate(ymd);
          } else if (rec === 'weekdays' && date.getDay() >= 1 && date.getDay() <= 5) {
            addToDate(ymd);
          } else if (rec === 'annual' && date.getMonth() === originDate.getMonth() && date.getDate() === originDate.getDate()) {
            addToDate(ymd);
          } else if (rec === 'weekly' && date.getDay() === originDate.getDay()) {
            addToDate(ymd);
          } else if (rec === 'biweekly' && date.getDay() === originDate.getDay()) {
            const diffWeeks = Math.round((date - originDate) / (7 * 24 * 60 * 60 * 1000));
            if (diffWeeks % 2 === 0) addToDate(ymd);
          } else if (rec === 'monthly_date' && date.getDate() === originDate.getDate()) {
            addToDate(ymd);
          } else if (rec && rec.startsWith('monthly_first_')) {
            const dayName = rec.replace('monthly_first_', '');
            const dayMap = { sunday:0, monday:1, tuesday:2, wednesday:3, thursday:4, friday:5, saturday:6 };
            const targetDay = dayMap[dayName];
            if (date.getDay() === targetDay) {
              const firstOccurrence = new Date(year, month, 1);
              while (firstOccurrence.getDay() !== targetDay) firstOccurrence.setDate(firstOccurrence.getDate() + 1);
              if (date.getDate() === firstOccurrence.getDate()) addToDate(ymd);
            }
          } else if (rec && rec.startsWith('monthly_last_')) {
            const dayName = rec.replace('monthly_last_', '');
            const dayMap = { sunday:0, monday:1, tuesday:2, wednesday:3, thursday:4, friday:5, saturday:6 };
            const targetDay = dayMap[dayName];
            if (date.getDay() === targetDay) {
              const lastOccurrence = new Date(year, month + 1, 0);
              while (lastOccurrence.getDay() !== targetDay) lastOccurrence.setDate(lastOccurrence.getDate() - 1);
              if (date.getDate() === lastOccurrence.getDate()) addToDate(ymd);
            }
          }
        }
      }
    });
    return result;
  };

  // Merge house-specific and org events
  const houseExpanded = expandRecurring(events, false);
  const orgExpanded = expandRecurring(orgEvents, true);
  const eventsByDate = {};
  [...Object.keys(houseExpanded), ...Object.keys(orgExpanded)].forEach(ymd => {
    eventsByDate[ymd] = [...(houseExpanded[ymd] || []), ...(orgExpanded[ymd] || [])];
  });

  const saveEvent = async () => {
    if (!form.title || !form.event_date) return alert('Title and date are required.');
    setSaving(true);
    await supabase.from('house_events').insert([{
      title: form.title, description: form.description || null,
      event_date: form.event_date, start_time: form.start_time || null, end_time: form.end_time || null,
      house_id: houseId, is_recurring: form.is_recurring,
      recurrence: form.is_recurring ? form.recurrence : 'none',
      required_for_levels: form.required_for_levels?.length ? form.required_for_levels : null,
      created_by: user?.id,
    }]);
    setSaving(false);
    setShowAddModal(false);
    setForm({ title: '', description: '', event_date: '', start_time: '', end_time: '', is_recurring: false, recurrence: 'none' });
    fetchEvents();
  };

  const deleteEvent = async (id) => {
    if (!window.confirm('Delete this event?')) return;
    await supabase.from('house_events').delete().eq('id', id);
    fetchEvents();
    setSelectedDay(null);
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}><div style={{ width: 10, height: 10, borderRadius: 2, background: '#6b7280' }} /><span style={{ fontSize: 12, color: '#52525b' }}>This House</span></div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}><div style={{ width: 10, height: 10, borderRadius: 2, background: '#b22222' }} /><span style={{ fontSize: 12, color: '#52525b' }}>Org-Wide</span></div>
        </div>
        {canEdit && <button style={{ ...s.btn(), padding: '6px 14px', fontSize: 12 }} onClick={() => setShowAddModal(true)}>+ Add Event</button>}
      </div>

      <div style={s.card}>
        <CalendarGrid year={year} month={month} eventsByDate={eventsByDate}
          onDayClick={(ymd, evs) => { if (evs.length) { setSelectedDay(ymd); setSelectedEvents(evs); } }}
          onPrev={() => { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); }}
          onNext={() => { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); }}
          renderDot={(ev, j) => (
            <div key={j} style={{ fontSize: 11, color: tint(ev.color).text, background: tint(ev.color).bg, border: `1px solid ${tint(ev.color).border}`, borderRadius: 4, padding: '2px 6px', marginBottom: 3, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontWeight: 500 }}>{ev.label}</div>
          )}
        />
      </div>

      {selectedDay && (
        <Modal title={fmtDate(selectedDay)} onClose={() => setSelectedDay(null)}>
          {selectedEvents.map((ev, i) => (
            <div key={i} style={{ padding: '12px 0', borderBottom: '1px solid #c9c9cf' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div style={{ fontWeight: 600, color: '#18181b', fontSize: 14 }}>{ev.title}</div>
                  {ev.isOrg && <span style={s.badge('#b45309')}>Org-Wide</span>}
                  {ev.start_time && <div style={{ fontSize: 12, color: '#52525b', marginTop: 4 }}>{ev.start_time}{ev.end_time ? ` – ${ev.end_time}` : ''}</div>}
                  {ev.description && <div style={{ fontSize: 13, color: '#52525b', marginTop: 4 }}>{ev.description}</div>}
                  {ev.is_recurring && <span style={s.badge('#7c3aed')}>Recurring · {ev.recurrence}</span>}
                </div>
                {canEdit && !ev.isOrg && (
                  <button onClick={() => deleteEvent(ev.id)} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 12 }}>Delete</button>
                )}
              </div>
            </div>
          ))}
        </Modal>
      )}

      {showAddModal && (
        <Modal title="Add House Event" onClose={() => setShowAddModal(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div><label style={s.label}>Event Title *</label><input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} style={s.input} placeholder="e.g. House Meeting" /></div>
            <div><label style={s.label}>Date *</label><input type="date" value={form.event_date} onChange={e => setForm(f => ({ ...f, event_date: e.target.value }))} style={s.input} /></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div><label style={s.label}>Start Time</label><input type="text" value={form.start_time} onChange={e => setForm(f => ({ ...f, start_time: e.target.value }))} style={s.input} placeholder="e.g. 7:00 PM" /></div>
              <div><label style={s.label}>End Time</label><input type="text" value={form.end_time} onChange={e => setForm(f => ({ ...f, end_time: e.target.value }))} style={s.input} placeholder="e.g. 8:00 PM" /></div>
            </div>
            <div><label style={s.label}>Description</label><textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} style={{ ...s.input, height: 70, resize: 'vertical' }} /></div>
            <div>
              <label style={s.label}>Required For Levels (portal only)</label>
              <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 8px 0' }}>Leave all unselected to show to everyone.</p>
              <div style={{ display: 'flex', gap: 8 }}>
                {[1,2,3,4].map(lvl => (
                  <button key={lvl} type="button"
                    onClick={() => {
                      const current = form.required_for_levels || [];
                      const updated = current.includes(lvl) ? current.filter(l => l !== lvl) : [...current, lvl];
                      setForm(f => ({ ...f, required_for_levels: updated }));
                    }}
                    style={{ padding: '7px 14px', borderRadius: 8, border: `1px solid ${(form.required_for_levels || []).includes(lvl) ? '#b22222' : '#b8b8bf'}`, background: (form.required_for_levels || []).includes(lvl) ? '#fee2e2' : 'transparent', color: (form.required_for_levels || []).includes(lvl) ? '#dc2626' : '#52525b', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                    Level {lvl}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label style={s.label}>Repeat</label>
              <select value={form.recurrence} onChange={e => {
                const val = e.target.value;
                setForm(f => ({ ...f, recurrence: val, is_recurring: val !== 'none' && val !== 'custom' }));
              }} style={s.select}>
                {getRecurrenceOptions(form.event_date).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            {form.recurrence === 'custom' && (
              <div>
                <label style={s.label}>Custom Recurrence</label>
                <select onChange={e => setForm(f => ({ ...f, recurrence: e.target.value, is_recurring: true }))} style={s.select} defaultValue="">
                  <option value="" disabled>Select...</option>
                  {CUSTOM_RECURRENCE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowAddModal(false)} style={s.ghost}>Cancel</button>
              <button onClick={saveEvent} disabled={saving} style={s.btn()}>{saving ? 'Saving...' : 'Save Event'}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// STAFF VACATION CALENDAR
// ═══════════════════════════════════════════════════════════════════════════════
function VacationCalendar() {
  const { user, hasFullAccess, isUpperManagement, isAdmin, isHeadHouseManager } = useUser();
  const canApprove = hasFullAccess || isUpperManagement || isAdmin || isHeadHouseManager;
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth());
  const [requests, setRequests] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [selectedDay, setSelectedDay] = useState(null);
  const [selectedEvents, setSelectedEvents] = useState([]);
  const [form, setForm] = useState({ start_date: '', end_date: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const [activeView, setActiveView] = useState('calendar');

  const fetchRequests = useCallback(async () => {
    const { data } = await supabase.from('vacation_requests').select('*').order('created_at', { ascending: false });
    setRequests(data || []);
  }, []);

  const fetchStaff = useCallback(async () => {
    const { data } = await supabase.from('user_profiles').select('id, full_name, email, role');
    setStaffList(data || []);
  }, []);

  useEffect(() => { fetchRequests(); fetchStaff(); }, [fetchRequests, fetchStaff]);

  const eventsByDate = {};
  requests.filter(r => r.status === 'approved').forEach(r => {
    const start = new Date(r.start_date + 'T00:00:00');
    const end = new Date(r.end_date + 'T00:00:00');
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const ymd = toYMD(d);
      if (!eventsByDate[ymd]) eventsByDate[ymd] = [];
      eventsByDate[ymd].push({ label: r.user_name || 'Staff', ...r });
    }
  });

  const submitRequest = async () => {
    if (!form.start_date || !form.end_date) return alert('Start and end date required.');
    if (form.end_date < form.start_date) return alert('End date must be after start date.');
    setSaving(true);
    const { data: profile } = await supabase.from('user_profiles').select('full_name, email').eq('id', user.id).single();
    const { error: vacErr } = await supabase.from('vacation_requests').insert([{
      user_id: user.id, user_name: profile?.full_name || profile?.email || user.email,
      start_date: form.start_date, end_date: form.end_date, notes: form.notes || null, status: 'pending',
    }]);
    if (vacErr) { setSaving(false); alert('Error submitting request: ' + vacErr.message); return; }
    const managers = staffList.filter(s => s.role === 'upper_management' || s.role === 'admin' || s.role === 'head_house_manager');
    if (managers.length > 0) {
      await supabase.from('notifications').insert(managers.map(m => ({
        user_id: m.id,
        type: 'vacation_request',
        message: `${profile?.full_name || user.email} submitted a vacation request for ${fmtDate(form.start_date)} – ${fmtDate(form.end_date)}`,
      })));
    }
    setSaving(false);
    setShowRequestModal(false);
    setForm({ start_date: '', end_date: '', notes: '' });
    fetchRequests();
  };

  const reviewRequest = async (id, status, requestUserId, userName, startDate, endDate) => {
    const { data: me } = await supabase.from('user_profiles').select('full_name, email').eq('id', user.id).single();
    await supabase.from('vacation_requests').update({ status, reviewed_by: user.id, reviewed_at: new Date().toISOString() }).eq('id', id);
    await supabase.from('notifications').insert([{
      user_id: requestUserId,
      type: 'vacation_request',
      message: `Your vacation request (${fmtDate(startDate)} – ${fmtDate(endDate)}) was ${status} by ${me?.full_name || me?.email || 'management'}.`,
    }]);
    fetchRequests();
  };

  const statusColor = (st) => st === 'approved' ? '#059669' : st === 'denied' ? '#dc2626' : '#b45309';
  const pendingRequests = requests.filter(r => r.status === 'pending');
  const myRequests = requests.filter(r => r.user_id === user?.id);

  // House managers (and anyone else who can't approve) only ever need to see
  // their own requests — the "My Requests" tab already covers that, so the
  // org-wide "Requests" review tab is hidden from them entirely instead of
  // showing everyone's requests behind a permission notice.
  useEffect(() => {
    if (!canApprove && activeView === 'requests') setActiveView('calendar');
  }, [canApprove, activeView]);

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={s.tabBtn(activeView === 'calendar')} onClick={() => setActiveView('calendar')}>Calendar</button>
          {canApprove && (
            <button style={s.tabBtn(activeView === 'requests')} onClick={() => setActiveView('requests')}>
              Requests {pendingRequests.length > 0 && <span style={s.badge('#b45309')}>{pendingRequests.length}</span>}
            </button>
          )}
          <button style={s.tabBtn(activeView === 'mine')} onClick={() => setActiveView('mine')}>My Requests</button>
        </div>
        <button style={s.btn()} onClick={() => setShowRequestModal(true)}>+ Request Time Off</button>
      </div>

      {activeView === 'calendar' && (
        <div style={s.card}>
          <CalendarGrid year={year} month={month} eventsByDate={eventsByDate}
            onDayClick={(ymd, evs) => { if (evs.length) { setSelectedDay(ymd); setSelectedEvents(evs); } }}
            onPrev={() => { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); }}
            onNext={() => { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); }} />
        </div>
      )}

      {activeView === 'requests' && canApprove && (
        <div style={s.card}>
          <div style={{ fontSize: 13, color: '#4b5563', marginBottom: 16 }}>All submitted vacation requests</div>
          {requests.length === 0 && <div style={{ color: '#52525b', fontSize: 14 }}>No requests yet.</div>}
          {requests.map(r => (
            <div key={r.id} style={{ padding: '14px 0', borderBottom: '1px solid #c9c9cf' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 600, color: '#18181b', fontSize: 14 }}>{r.user_name}</div>
                  <div style={{ fontSize: 13, color: '#52525b', marginTop: 2 }}>{fmtDate(r.start_date)} – {fmtDate(r.end_date)}</div>
                  {r.notes && <div style={{ fontSize: 12, color: '#4b5563', marginTop: 3 }}>{r.notes}</div>}
                  <span style={{ ...s.badge(statusColor(r.status)), marginTop: 4 }}>{r.status}</span>
                </div>
                {r.status === 'pending' && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => reviewRequest(r.id, 'approved', r.user_id, r.user_name, r.start_date, r.end_date)} style={{ ...s.btn('#059669'), padding: '6px 14px', fontSize: 12 }}>Approve</button>
                    <button onClick={() => reviewRequest(r.id, 'denied', r.user_id, r.user_name, r.start_date, r.end_date)} style={{ ...s.btn('#dc2626'), padding: '6px 14px', fontSize: 12 }}>Deny</button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {activeView === 'mine' && (
        <div style={s.card}>
          {myRequests.length === 0 && <div style={{ color: '#52525b', fontSize: 14 }}>No requests submitted yet.</div>}
          {myRequests.map(r => (
            <div key={r.id} style={{ padding: '14px 0', borderBottom: '1px solid #c9c9cf' }}>
              <div style={{ fontWeight: 600, color: '#18181b', fontSize: 14 }}>{fmtDate(r.start_date)} – {fmtDate(r.end_date)}</div>
              {r.notes && <div style={{ fontSize: 12, color: '#4b5563', marginTop: 3 }}>{r.notes}</div>}
              <span style={{ ...s.badge(statusColor(r.status)), marginTop: 4 }}>{r.status}</span>
            </div>
          ))}
        </div>
      )}

      {selectedDay && (
        <Modal title={`Approved time off — ${fmtDate(selectedDay)}`} onClose={() => setSelectedDay(null)}>
          {selectedEvents.map((ev, i) => (
            <div key={i} style={{ padding: '10px 0', borderBottom: '1px solid #c9c9cf' }}>
              <div style={{ fontWeight: 600, color: '#18181b' }}>{ev.label}</div>
              <div style={{ fontSize: 12, color: '#52525b' }}>{fmtDate(ev.start_date)} – {fmtDate(ev.end_date)}</div>
            </div>
          ))}
        </Modal>
      )}

      {showRequestModal && (
        <Modal title="Request Time Off" onClose={() => setShowRequestModal(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div><label style={s.label}>Start Date *</label><input type="date" value={form.start_date} onChange={e => setForm(f => ({ ...f, start_date: e.target.value }))} style={s.input} /></div>
            <div><label style={s.label}>End Date *</label><input type="date" value={form.end_date} onChange={e => setForm(f => ({ ...f, end_date: e.target.value }))} style={s.input} /></div>
            <div><label style={s.label}>Notes (optional)</label><textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} style={{ ...s.input, height: 70, resize: 'vertical' }} placeholder="Any details..." /></div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowRequestModal(false)} style={s.ghost}>Cancel</button>
              <button onClick={submitRequest} disabled={saving} style={s.btn()}>{saving ? 'Submitting...' : 'Submit Request'}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS BELL
// ═══════════════════════════════════════════════════════════════════════════════
export function NotificationsBell({ userId }) {
  const [notifications, setNotifications] = useState([]);
  const [open, setOpen] = useState(false);

  const fetchNotifications = useCallback(async () => {
    if (!userId) return;
    const { data } = await supabase.from('notifications').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(20);
    setNotifications(data || []);
  }, [userId]);

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 30000);
    return () => clearInterval(interval);
  }, [fetchNotifications]);

  const markRead = async (id) => {
    await supabase.from('notifications').update({ read: true }).eq('id', id);
    fetchNotifications();
  };

  const markAllRead = async () => {
    await supabase.from('notifications').update({ read: true }).eq('user_id', userId).eq('read', false);
    fetchNotifications();
  };

  const unread = notifications.filter(n => !n.read).length;

  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => setOpen(o => !o)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#52525b', fontSize: 20, position: 'relative', padding: '4px 8px' }}>
        🔔
        {unread > 0 && <span style={{ position: 'absolute', top: 0, right: 0, background: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: '50%', fontSize: 10, fontWeight: 700, width: 16, height: 16, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div style={{ position: 'absolute', right: 0, top: 36, width: 320, background: '#f7f7f9', border: '1px solid #c9c9cf', borderRadius: 12, zIndex: 500, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid #c9c9cf', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: '#18181b' }}>Notifications</span>
            {unread > 0 && <button onClick={markAllRead} style={{ background: 'none', border: 'none', color: '#52525b', fontSize: 12, cursor: 'pointer' }}>Mark all read</button>}
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {notifications.length === 0 && <div style={{ padding: 16, color: '#52525b', fontSize: 13 }}>No notifications</div>}
            {notifications.map(n => (
              <div key={n.id} onClick={() => markRead(n.id)} style={{ padding: '12px 16px', borderBottom: '1px solid #c9c9cf', background: n.read ? 'transparent' : '#fee2e2', cursor: 'pointer' }}>
                <div style={{ fontSize: 13, color: n.read ? '#52525b' : '#18181b' }}>{n.message}</div>
                <div style={{ fontSize: 11, color: '#52525b', marginTop: 4 }}>{new Date(n.created_at).toLocaleDateString()}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN CALENDARS PAGE
// ═══════════════════════════════════════════════════════════════════════════════
export default function Calendars() {
  const [activeTab, setActiveTab] = useState('movein');
  const [pendingVacationCount, setPendingVacationCount] = useState(0);
  const { hasFullAccess, isHeadHouseManager } = useUser();
  // Everyone can open Staff Vacation — submit their own time off, see their own
  // requests, and see approved vacation on the calendar. Only the PENDING-count
  // badge (here and on the sidebar) is limited to whoever can actually review/
  // approve requests — the "Requests" review tab inside VacationCalendar is
  // already hidden from everyone else.
  const canApproveVacation = hasFullAccess || isHeadHouseManager;

  useEffect(() => {
    if (!canApproveVacation) return;
    const fetchPending = async () => {
      const { count } = await supabase.from('vacation_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending');
      setPendingVacationCount(count || 0);
    };
    fetchPending();
    const channel = supabase.channel('calendars_vacation_badge')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vacation_requests' },
        () => fetchPending())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [canApproveVacation]);

  return (
    <div style={{ fontFamily: "'Inter', 'system-ui', sans-serif" }}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 28, flexWrap: 'wrap' }}>
        <button style={s.tabBtn(activeTab === 'movein')} onClick={() => setActiveTab('movein')}>Move-In Calendar</button>
        <button style={s.tabBtn(activeTab === 'org')} onClick={() => setActiveTab('org')}>Org Events</button>
        <button style={s.tabBtn(activeTab === 'vacation')} onClick={() => setActiveTab('vacation')}>
          Staff Vacation
          {canApproveVacation && pendingVacationCount > 0 && (
            <span style={{ marginLeft: 6, background: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: 10, padding: '1px 6px', fontSize: 11, fontWeight: 700 }}>
              {pendingVacationCount}
            </span>
          )}
        </button>
      </div>
      {activeTab === 'movein' && <MoveInCalendar />}
      {activeTab === 'org' && <OrgEventsCalendar />}
      {activeTab === 'vacation' && <VacationCalendar />}
    </div>
  );
}