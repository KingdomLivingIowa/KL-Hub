import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './supabaseClient';
import { useUser } from './UserContext';
import { HouseCalendarTab } from './Calendars';

// Balances are added up in the database (client_balances view) — one row per client.
// Asked for in chunks so long client lists don't hit request-size or 1,000-row limits.
async function fetchBalanceRows(ids) {
  const rows = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('client_balances')
      .select('client_id, total_charged, total_paid, balance')
      .in('client_id', ids.slice(i, i + 200));
    if (error) console.error('Balances fetch error:', error);
    rows.push(...(data || []));
  }
  return rows;
}

// Pending move-ins stay pinned at the top of a resident list so they're
// easy to spot and confirm; everyone else — and pending residents among
// themselves — sorts alphabetically. Once a pending client is confirmed
// as Active, they simply fall into alphabetical order with the rest.
function sortResidentsPendingFirst(list) {
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'Pending' ? -1 : 1;
    return (a.full_name || '').localeCompare(b.full_name || '');
  });
}

function houseTypeBadgeColor(type) {
  if (type === 'Women') return { bg: '#fce7f3', color: '#db2777' };
  if (type === 'Co-ed') return { bg: '#dcfce7', color: '#16a34a' };
  return { bg: '#dbeafe', color: '#2563eb' };
}

const WALKTHROUGH_SECTIONS = [
  {
    section: 'Entrances, Exits & Egress',
    items: [
      { id: 'ee1', std: '14c', text: 'Windows serving as fire exits (2nd/3rd floor bedrooms, basement) are functional and open/close properly.' },
      { id: 'ee2', std: '14c', text: 'All doors and windows used as exits are free of obstructions (no debris, storage, or broken locks).' },
      { id: 'ee3', std: '14c', text: 'Fire exits are clearly marked.' },
      { id: 'ee4', std: '17j', text: 'Windows are in working condition, free of broken glass/missing panes, lock properly, and are not nailed shut (unless not the only fire exit).' },
    ],
  },
  {
    section: 'Bedrooms',
    items: [
      { id: 'br1', std: '14a', text: 'Rooms are in good repair, clean, well maintained. Livable-area temperature is between 65–79°F.' },
      { id: 'br2', std: '14f', text: 'Each resident has personal item storage: a dresser, hanging area, and reasonable storage space per bed.' },
      { id: 'br3', std: '14b', text: 'Furnishings are typical of a single-family home/apartment, not institutional.' },
    ],
  },
  {
    section: 'Bathrooms',
    items: [
      { id: 'ba1', std: '14e', text: 'Bathrooms are clean, have hot and cold running water, and fully functional plumbing.' },
    ],
  },
  {
    section: 'Kitchen & Food Storage',
    items: [
      { id: 'kf1', std: '14g', text: 'Each resident has food storage space.' },
      { id: 'kf2', std: '14g', text: 'Hand-washing facilities have hot/cold water, soap, and hand-drying means, accessible to residents and staff.' },
      { id: 'kf3', std: '14g', text: 'Refrigerator, stove, and microwave are clean and in safe, good operating condition.' },
      { id: 'kf4', std: '14g', text: 'Fresh water available to individuals at all times.' },
      { id: 'kf5', std: '14g', text: 'Food prep areas and utensils are cleaned/sanitized after use and kept in good repair.' },
      { id: 'kf6', std: '14i', text: 'All appliances are in safe, working condition.' },
    ],
  },
  {
    section: 'Common & Living Areas',
    items: [
      { id: 'cl1', std: '15b', text: 'A comfortable group area for small-group activities and socializing is maintained and usable.' },
      { id: 'cl2', std: '15d', text: 'Entertainment or recreational areas/furnishings promoting social engagement are provided and in usable condition.' },
      { id: 'cl3', std: '14h', text: 'Laundry services are accessible and in working order for all residents.' },
    ],
  },
  {
    section: 'Structural Conditions',
    items: [
      { id: 'sc1', std: '17f', text: 'Ceilings free of severe bulging/buckling, large holes, missing parts, or drafts from large cracks/holes.' },
      { id: 'sc2', std: '17g', text: 'Walls free of serious defects (severe buckling, bulging, leaning, large holes, air infiltration); minor defects noted if present.' },
      { id: 'sc3', std: '17h', text: 'Floors free of serious defects (buckling, major movement, large cracks/holes); minor wear noted if present.' },
      { id: 'sc4', std: '17i', text: 'Interior stairs free of loose, broken, or missing steps. Handrail present on multi-step staircases. Halls/stairs free of tripping hazards.' },
      { id: 'sc5', std: '17e', text: 'Plumbing free of major leaks (main drains/feed pipes), standing water, or raw sewage conditions.' },
      { id: 'sc6', std: '17k', text: 'No other interior hazards: broken glass, protruding nails, broken bathroom fixtures with sharp edges, standing water, raw sewage, etc.' },
    ],
  },
  {
    section: 'Electrical & Fire Safety Equipment',
    items: [
      { id: 'ef1', std: '17d', text: 'Working electrical outlets and lighting in every room. No extension cords used room-to-room. No exposed wires, missing cover plates, cracked outlets, or unsupported light fixtures.' },
      { id: 'ef2', std: '17c', text: 'Functional smoke detectors in all bedroom spaces and elsewhere as code demands.' },
      { id: 'ef3', std: '17c', text: 'Functional carbon monoxide detectors present if the residence has gas HVAC, hot water, or gas appliances.' },
      { id: 'ef4', std: '17c', text: 'Functional fire extinguisher(s) in plain sight and/or clearly marked locations.' },
      { id: 'ef5', std: '17c', text: 'Regular, documented inspections of smoke detectors, CO detectors, and fire extinguishers.' },
      { id: 'ef6', std: '17c', text: 'Fire/emergency evacuation drills held at least quarterly and documented.' },
      { id: 'ef7', std: '17c', text: 'First aid kit is readily accessible and adequately stocked.' },
    ],
  },
  {
    section: 'Exterior',
    items: [
      { id: 'ex1', std: '17l', text: 'Proper exterior lighting is present.' },
      { id: 'ex2', std: '17l', text: 'Yard is maintained and grass does not exceed city ordinances.' },
      { id: 'ex3', std: '17l', text: 'Walkways are clear of obstruction and tripping hazards.' },
      { id: 'ex4', std: '17l', text: 'Trash/garbage contained in covered cans or dumpsters, with no excessive accumulation.' },
    ],
  },
  {
    section: 'Policies & Documentation On File ("D" Items)',
    items: [
      { id: 'pd1', std: '16a', text: 'Policy prohibits use/seeking of alcohol and/or illicit drugs by staff or residents.' },
      { id: 'pd2', std: '16b', text: 'Policy lists prohibited items and states procedures for associated searches by staff.' },
      { id: 'pd3', std: '16c', text: 'Policy and procedures for drug screening and/or toxicology protocols.' },
      { id: 'pd4', std: '16d', text: 'Policy and procedures addressing residents\' prescription/non-prescription medication usage and storage, consistent with residence level and state law.' },
      { id: 'pd5', std: '16e', text: 'Policy and procedures encouraging residents to take responsibility for their own and other residents\' safety and health.' },
      { id: 'pd6', std: '18a', text: 'Policy regarding smoke-free living environment and/or designated outdoor smoking area.' },
      { id: 'pd7', std: '18b', text: 'Policy regarding exposure to bodily fluids and contagious disease.' },
      { id: 'pd8', std: '19b', text: 'Documentation that emergency contact information is collected from residents.' },
      { id: 'pd9', std: '19c', text: 'Documentation that residents are oriented to emergency procedures.' },
      { id: 'pd10', std: '19d', text: 'Naloxone accessible at each location; staff/residents knowledgeable and trained in its use.' },
    ],
  },
  {
    section: 'Emergency Preparedness — Posted in the House',
    items: [
      { id: 'ep1', std: '19a', text: 'Emergency numbers, procedures (including overdose and other emergency responses), and evacuation maps are posted in conspicuous locations.' },
    ],
  },
];

const TOTAL_WALKTHROUGH_ITEMS = WALKTHROUGH_SECTIONS.reduce((sum, s) => sum + s.items.length, 0);

const ENTRY_TYPES = ['House Check-In', 'Batch UA', 'Crisis', 'Event Attendance', 'General Note', 'House Inspection', 'House Meeting Notes', 'Supplies/Inventory', 'Maintenance Request'];

const toYMD = (date) => date.toISOString().split('T')[0];
const reverseGeocode = async (lat, lng) => {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`);
    const data = await res.json();
    if (data && data.display_name) {
      const a = data.address || {};
      const parts = [
        a.house_number && a.road ? `${a.house_number} ${a.road}` : a.road,
        a.city || a.town || a.village,
        a.state,
      ].filter(Boolean);
      return parts.join(', ') || data.display_name;
    }
    return null;
  } catch { return null; }
};

function HouseWeeklyReflectionForm({ entryForm, setEntryForm }) {
  return (
    <>
      <div style={{ marginBottom: '12px' }}>
        <label style={s.label}>Overall mood this week (1–10): {entryForm.reflection_mood || 5}</label>
        <input type="range" min="1" max="10" value={entryForm.reflection_mood || 5}
          onChange={e => setEntryForm(p => ({ ...p, reflection_mood: e.target.value }))} style={{ width: '100%' }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', color: '#52525b', marginTop: '2px' }}>
          <span>1 — Rough</span><span>10 — Great</span>
        </div>
      </div>
      <div style={{ marginBottom: '12px' }}>
        <label style={s.label}>Biggest challenge this week</label>
        <textarea value={entryForm.reflection_challenge || ''} onChange={e => setEntryForm(p => ({ ...p, reflection_challenge: e.target.value }))}
          style={{ ...s.input, resize: 'vertical' }} rows={2} placeholder="What was hard this week?" />
      </div>
      <div style={{ marginBottom: '12px' }}>
        <label style={s.label}>A win or something to be proud of</label>
        <textarea value={entryForm.reflection_win || ''} onChange={e => setEntryForm(p => ({ ...p, reflection_win: e.target.value }))}
          style={{ ...s.input, resize: 'vertical' }} rows={2} placeholder="What went well?" />
      </div>
      <div style={{ marginBottom: '12px' }}>
        <label style={s.label}>Goals for next week</label>
        <textarea value={entryForm.reflection_goals || ''} onChange={e => setEntryForm(p => ({ ...p, reflection_goals: e.target.value }))}
          style={{ ...s.input, resize: 'vertical' }} rows={2} placeholder="What do you want to focus on next week?" />
      </div>
    </>
  );
}

function HouseWeeklyReflectionCard({ entry }) {
  let data = null;
  try { data = entry.reflection_data ? JSON.parse(entry.reflection_data) : null; } catch { data = null; }
  return (
    <div style={{ marginTop: '6px' }}>
      {data?.mood && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
          <span style={{ fontSize: '14px', color: '#52525b' }}>Mood:</span>
          <span style={{ fontSize: '14px', padding: '2px 8px', borderRadius: '20px', background: '#ffedd5', color: '#c2410c', fontWeight: '500' }}>{data.mood}/10</span>
        </div>
      )}
      {data?.challenge && <div style={{ marginBottom: '8px' }}><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Challenge</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{data.challenge}</p></div>}
      {data?.win && <div style={{ marginBottom: '8px' }}><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Win</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{data.win}</p></div>}
      {data?.goals && <div style={{ marginBottom: '8px' }}><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Goals for next week</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{data.goals}</p></div>}
      {entry.notes && <div><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Additional notes</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{entry.notes}</p></div>}
    </div>
  );
}

function Houses({ onOpenClient, reopenHouseId, onHouseReopened }) {
  const { hasFullAccess, isHouseManagerRole, assignedHouseIds, user, fullName } = useUser();

  const [houses, setHouses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [, setLastRefreshed] = useState(null);
  const [, setRefreshing] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [selected, setSelected] = useState(null);
  const [residents, setResidents] = useState([]);
  // clientId -> list_type, for residents who are also on a bed waiting list
  // while still living here (Live-Outs or Level 4) — shows the "waiting for
  // a bed" badge next to their name.
  const [residentWaitlist, setResidentWaitlist] = useState({});
  const [activeTab, setActiveTab] = useState('residents');
  const [rooms, setRooms] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [locationLabels, setLocationLabels] = useState({});
  const [showAddRoom, setShowAddRoom] = useState(false);
  const [showAddEntry, setShowAddEntry] = useState(false);
  const [roomForm, setRoomForm] = useState({ name: '', type: 'Double', beds: '2' });
  const [editingHouse, setEditingHouse] = useState(false);
  const [houseEditForm, setHouseEditForm] = useState({});
  const [entryType, setEntryType] = useState('House Check-In');
  const [entryForm, setEntryForm] = useState({
    author: fullName || user?.email || '', notes: '', severity: 'Low', event_name: '',
    reflection_mood: '5', reflection_challenge: '', reflection_win: '', reflection_goals: '',
  });
  const [residentChecks, setResidentChecks] = useState({});
  const [mainView, setMainView] = useState('houses');
  const [allResidents, setAllResidents] = useState([]);
  const [editingNotes, setEditingNotes] = useState({});
  const [form, setForm] = useState({
    name: '', address: '', city: '', zip: '', type: 'Men', program: 'KL Programs',
    total_beds: '', house_manager: '', phone: '', notes: '',
  });
  const [moveInModal, setMoveInModal] = useState(null);
  const [moveInRoomType, setMoveInRoomType] = useState('Double');
  const [moveInDate, setMoveInDate] = useState('');
  const [savingMoveIn, setSavingMoveIn] = useState(false);
  const [didNotMoveInMode, setDidNotMoveInMode] = useState(false);
  const [didNotMoveInReason, setDidNotMoveInReason] = useState('');
  const [houseChatUnread, setHouseChatUnread] = useState({});
  const [houseFormsPending, setHouseFormsPending] = useState({});
  // Approved move-outs, keyed by the client_id who is moving out, so a staff member
  // can link a specific incoming resident to that exact bed — e.g. "Lacey McVey moving
  // out 12/24, Natalie Olivais moving in 12/31" shown side by side on the same row.
  const [moveOutLinks, setMoveOutLinks] = useState({});
  const [assigningMoveOut, setAssigningMoveOut] = useState(null); // move_out_requests.id currently showing the picker
  const [incomingSearch, setIncomingSearch] = useState('');
  const [incomingSearchResults, setIncomingSearchResults] = useState([]);
  const [savingIncomingLink, setSavingIncomingLink] = useState(false);

  // ── Search (highlights only — nothing is hidden) ──
  const [search, setSearch] = useState('');
  const firstMatchRef = useRef(null);
  const term = search.trim().toLowerCase();
  const textHas = (v) => !!term && (v || '').toString().toLowerCase().includes(term);
  const residentMatches = (r) => !!term && [r.full_name, r.first_name, r.last_name, r.email, r.phone].some(textHas);
  const matchingResidentsIn = (houseId) => term ? allResidents.filter(r => r.house_id === houseId && residentMatches(r)) : [];
  const houseMatches = (h) => !!term && ([h.name, h.address, h.city, h.house_manager].some(textHas) || matchingResidentsIn(h.id).length > 0);
  const matchedHouseCount = term ? houses.filter(houseMatches).length : 0;
  const matchedResidentCount = term ? allResidents.filter(r => houses.some(h => h.id === r.house_id) && residentMatches(r)).length : 0;
  const firstMatchKey = !term ? null
    : mainView === 'houses' ? (houses.find(houseMatches)?.id || null)
    : (allResidents.find(r => houses.some(h => h.id === r.house_id) && residentMatches(r))?.id || null);

  // Inside an open house: bring the first highlighted resident into view
  const modalMatchRef = useRef(null);
  const firstModalMatchId = term ? (residents.find(residentMatches)?.id || null) : null;
  useEffect(() => {
    if (term && modalMatchRef.current) {
      modalMatchRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [term, selected, firstModalMatchId]);

  // Bring the first highlighted house / resident into view
  useEffect(() => {
    if (term && firstMatchRef.current) {
      firstMatchRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [term, mainView, firstMatchKey]);

  // Wraps the matching part of the text in a yellow highlight
  const highlight = (text) => {
    if (!term || !text) return text;
    const str = String(text);
    const i = str.toLowerCase().indexOf(term);
    if (i === -1) return str;
    return (
      <>
        {str.slice(0, i)}
        <mark style={{ background: '#fde047', color: '#18181b', padding: '0 1px', borderRadius: 2 }}>{str.slice(i, i + term.length)}</mark>
        {str.slice(i + term.length)}
      </>
    );
  };

  const fetchHouseChatUnread = useCallback(async (houseId) => {
    if (!user?.id) return;
    const { data: conv } = await supabase.from('conversations').select('id').eq('house_id', houseId).maybeSingle();
    if (!conv) return;
    const { data: membership } = await supabase.from('conversation_members').select('last_read_at').eq('conversation_id', conv.id).eq('user_id', user.id).maybeSingle();
    const lastRead = membership?.last_read_at || '1970-01-01';
    const { count } = await supabase.from('messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conv.id).neq('sender_id', user.id).gt('created_at', lastRead);
    setHouseChatUnread(prev => ({ ...prev, [houseId]: count || 0 }));
  }, [user?.id]);

  const fetchFormsPendingCount = useCallback(async (houseId) => {
    const [{ count: moveOutCount }, { count: overnightCount }] = await Promise.all([
      supabase.from('move_out_requests').select('id', { count: 'exact', head: true }).eq('house_id', houseId).eq('status', 'pending'),
      supabase.from('overnight_requests').select('id', { count: 'exact', head: true }).eq('house_id', houseId).eq('status', 'pending'),
    ]);
    setHouseFormsPending(prev => ({ ...prev, [houseId]: (moveOutCount || 0) + (overnightCount || 0) }));
  }, []);
  const loadAllData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      let query = supabase.from('houses').select('*').order('name');
      if (isHouseManagerRole && assignedHouseIds.length > 0) {
        query = query.in('id', assignedHouseIds);
      } else if (isHouseManagerRole && assignedHouseIds.length === 0) {
        setHouses([]); setAllResidents([]);
        return;
      }
      const [{ data: housesData }, { data: clientsData }, { data: pendingMoveOuts }, { data: approvedMoveOuts }, { data: pendingOvernights }] = await Promise.all([
        query,
        supabase.from('clients').select('id, full_name, first_name, last_name, status, level, start_date, phone, staff_notes, house_id, room_type, room_id, bed_number, expected_move_in_date, photo_url').in('status', ['Active', 'Pending']).order('full_name'),
        supabase.from('move_out_requests').select('house_id').eq('status', 'pending'),
        supabase.from('move_out_requests').select('id, client_id, house_id, requested_move_out_date, incoming_client_id')
          .eq('status', 'approved')
          .gte('requested_move_out_date', new Date().toISOString().split('T')[0])
          .order('requested_move_out_date', { ascending: true }),
        supabase.from('overnight_requests').select('house_id').eq('status', 'pending'),
      ]);
      const moveOutCountMap = {};
      (pendingMoveOuts || []).forEach(r => { moveOutCountMap[r.house_id] = (moveOutCountMap[r.house_id] || 0) + 1; });
      const overnightCountMap = {};
      (pendingOvernights || []).forEach(r => { overnightCountMap[r.house_id] = (overnightCountMap[r.house_id] || 0) + 1; });

      const approvedMoveOutMap = {};
      const moveOutLinkMap = {};
      (approvedMoveOuts || []).forEach(r => {
        // Only still show this as a pending move-out if the resident is actually
        // still living here — once they're discharged (no longer Active/Pending at
        // all) or moved to a different house, the move-out already happened (or is
        // moot), so the badge should clear itself instead of sticking around
        // showing a generic "Resident" name forever.
        const mover = (clientsData || []).find(c => c.id === r.client_id);
        const stillPendingHere = mover && mover.status === 'Active' && mover.house_id === r.house_id;
        if (!stillPendingHere) return;
        if (!approvedMoveOutMap[r.house_id]) approvedMoveOutMap[r.house_id] = [];
        approvedMoveOutMap[r.house_id].push({ id: r.id, name: mover.full_name || 'Resident', date: r.requested_move_out_date });
        const incoming = (clientsData || []).find(c => c.id === r.incoming_client_id);
        moveOutLinkMap[r.client_id] = {
          moveOutRequestId: r.id,
          date: r.requested_move_out_date,
          incomingClientId: r.incoming_client_id || null,
          incomingName: incoming?.full_name || null,
          incomingMoveInDate: incoming?.expected_move_in_date || incoming?.start_date || null,
        };
      });

      // Calculate real balances from charges and payments
      const clientIds = (clientsData || []).map(c => c.id);
      let balanceMap = {};
      if (clientIds.length > 0) {
        // Balances are added up in the database (client_balances view), one row per client
        const balData = await fetchBalanceRows(clientIds);
        balData.forEach(b => { balanceMap[b.client_id] = parseFloat(b.balance || 0); });
      }

      const clientsWithBalance = sortResidentsPendingFirst((clientsData || []).map(c => ({ ...c, balance: balanceMap[c.id] ?? 0 })));
      const enriched = (housesData || []).map(h => ({
        ...h,
        occupied_beds: clientsWithBalance.filter(c => c.house_id === h.id && c.status === 'Active').length,
        pending_count: clientsWithBalance.filter(c => c.house_id === h.id && c.status === 'Pending').length,
        pending_move_out_count: moveOutCountMap[h.id] || 0,
        pending_overnight_count: overnightCountMap[h.id] || 0,
        approved_move_outs: approvedMoveOutMap[h.id] || [],
      }));
      setHouses(enriched);
      setAllResidents(clientsWithBalance);
      setMoveOutLinks(moveOutLinkMap);
      setLastRefreshed(new Date());
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isHouseManagerRole, assignedHouseIds]);

  useEffect(() => {
    loadAllData();
    // Safety-net poll in case a realtime event is ever missed (e.g. brief disconnect)
    const interval = setInterval(() => loadAllData(true), 300000);
    return () => clearInterval(interval);
  }, [loadAllData]);

  useEffect(() => {
    const channel = supabase.channel('houses_grid_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'houses' }, () => loadAllData(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, () => loadAllData(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'move_out_requests' }, () => loadAllData(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'overnight_requests' }, () => loadAllData(true))
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [loadAllData]);
  useEffect(() => {
    const channel = supabase.channel('houses_chat_unread_global')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' },
        () => { if (selected) fetchHouseChatUnread(selected.id); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const channel = supabase.channel('houses_forms_pending_global')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'move_out_requests' },
        () => { if (selected) fetchFormsPendingCount(selected.id); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'overnight_requests' },
        () => { if (selected) fetchFormsPendingCount(selected.id); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchResidents = useCallback(async (houseId) => {
    const { data } = await supabase.from('clients').select('id, full_name, first_name, last_name, status, level, start_date, room_type, room_id, bed_number, phone, staff_notes, email, date_of_birth, house_id, expected_move_in_date, photo_url').eq('house_id', houseId).in('status', ['Active', 'Pending']);
    const clientIds = (data || []).map(c => c.id);
    let balanceMap = {};
    if (clientIds.length > 0) {
      const balData = await fetchBalanceRows(clientIds);
      balData.forEach(b => { balanceMap[b.client_id] = parseFloat(b.balance || 0); });
    }
    const residentsWithBalance = sortResidentsPendingFirst((data || []).map(c => ({ ...c, balance: balanceMap[c.id] ?? 0 })));
    setResidents(residentsWithBalance);
    const checks = {};
    (residentsWithBalance).forEach(r => { checks[r.id] = { name: r.full_name, value: '' }; });
    setResidentChecks(checks);

    // Who here is ALSO on a bed waiting list (e.g. doing Live-Outs or at
    // Level 4 while they wait for a regular bed to open up)?
    if (clientIds.length > 0) {
      const { data: wl } = await supabase.from('waiting_list')
        .select('client_id, list_type').eq('status', 'waiting').in('client_id', clientIds);
      const wlMap = {};
      (wl || []).forEach(w => { wlMap[w.client_id] = w.list_type; });
      setResidentWaitlist(wlMap);
    } else {
      setResidentWaitlist({});
    }
  }, []);

  const fetchRooms = useCallback(async (houseId) => {
    const { data } = await supabase.from('rooms').select('*').eq('house_id', houseId).order('name');
    setRooms(data || []);
  }, []);

  const fetchTimeline = useCallback(async (houseId) => {
    const { data } = await supabase.from('house_timeline').select('*').eq('house_id', houseId).order('created_at', { ascending: false });
    setTimeline(data || []);
    setLocationLabels({});
  }, []);

  const openHouse = (house) => {
    setSelected(house);
    setActiveTab('residents');
    setShowAddEntry(false);
    setEntryType('House Check-In');
    setEntryForm({ author: fullName || user?.email || '', notes: '', severity: 'Low', event_name: '', reflection_mood: '5', reflection_challenge: '', reflection_win: '', reflection_goals: '' });
    fetchResidents(house.id);
    fetchRooms(house.id);
    fetchTimeline(house.id);
    fetchHouseChatUnread(house.id);
    fetchFormsPendingCount(house.id);
  };

  const openClientProfile = (client) => {
    if (onOpenClient) {
      onOpenClient(client.id, selected?.id || null);
    }
  };

  // Reopen the house we came from when returning here from a client's profile
  // (e.g. via the client page's "← Houses" back button).
  useEffect(() => {
    if (!reopenHouseId || houses.length === 0 || selected) return;
    const house = houses.find(h => h.id === reopenHouseId);
    if (house) openHouse(house);
    if (onHouseReopened) onHouseReopened();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reopenHouseId, houses]);

  // Debounced search for the "+ Assign incoming resident" picker — searches Pending
  // clients by name so staff can link whoever is taking over a specific move-out's bed.
  useEffect(() => {
    if (!assigningMoveOut || incomingSearch.trim().length < 2) { setIncomingSearchResults([]); return; }
    const handle = setTimeout(async () => {
      const { data } = await supabase.from('clients')
        .select('id, full_name, status, house_id, expected_move_in_date, start_date, houses(name)')
        .eq('status', 'Pending')
        .ilike('full_name', `%${incomingSearch.trim()}%`)
        .order('full_name')
        .limit(8);
      setIncomingSearchResults(data || []);
    }, 300);
    return () => clearTimeout(handle);
  }, [assigningMoveOut, incomingSearch]);

  const linkIncomingResident = async (moveOutRequestId, incomingClientId) => {
    setSavingIncomingLink(true);
    const { error } = await supabase.from('move_out_requests')
      .update({ incoming_client_id: incomingClientId })
      .eq('id', moveOutRequestId);
    setSavingIncomingLink(false);
    if (error) { alert('Error linking incoming resident: ' + error.message); return; }
    setAssigningMoveOut(null);
    setIncomingSearch('');
    setIncomingSearchResults([]);
    loadAllData(true);
  };

  const unlinkIncomingResident = async (moveOutRequestId) => {
    const { error } = await supabase.from('move_out_requests')
      .update({ incoming_client_id: null })
      .eq('id', moveOutRequestId);
    if (error) { alert('Error removing link: ' + error.message); return; }
    loadAllData(true);
  };

  // For when an approved move-out never actually happens — e.g. someone went to
  // Level 4 / Live-Outs and then came back to the same house without ever leaving
  // the program. Marks the request cancelled instead of deleting it, so there's
  // still a record of what was approved and why it didn't go through.
  const cancelMoveOut = async (moveOutRequestId) => {
    if (!window.confirm("Cancel this move-out? Use this when someone decided to stay — it won't delete their history, just stops showing them as moving out.")) return;
    const { error } = await supabase.from('move_out_requests')
      .update({ status: 'cancelled' })
      .eq('id', moveOutRequestId);
    if (error) { alert('Error cancelling move-out: ' + error.message); return; }
    loadAllData(true);
  };

  const confirmMoveIn = async () => {
    if (!moveInModal) return;
    setSavingMoveIn(true);
    // Use the date staff set in the modal (defaults to the expected move-in
    // date, not today) so confirming a few days late doesn't shift the
    // client's actual move-in date to whenever the button happened to get
    // clicked.
    const moveInDateValue = moveInDate || new Date().toISOString().split('T')[0];
    const { error } = await supabase.from('clients').update({
      status: 'Active', start_date: moveInDateValue, room_type: moveInRoomType,
    }).eq('id', moveInModal.id);

    // Remove from waiting list
    await supabase.from('waiting_list')
      .update({ status: 'removed' })
      .eq('client_id', moveInModal.id)
      .eq('status', 'waiting');
    if (error) { alert('Error confirming move-in: ' + error.message); setSavingMoveIn(false); return; }
    // Live-Outs houses have no move-in fee — everything else (including the
    // separate Level 4 in-house house) keeps the normal $150 fee.
    const isLiveOuts = (selected?.program || '').toLowerCase() === 'live-outs';
    if (!isLiveOuts) {
      await supabase.from('charges').insert([{
        client_id: moveInModal.id, charge_type: 'move_in_fee', amount: 150, due_date: moveInDateValue,
        description: 'Move-in fee', status: 'unpaid', amount_paid: 0, created_by: user?.email || null,
      }]);
    }
    await supabase.from('client_timeline').insert([{
      client_id: moveInModal.id, entry_type: 'General Note', author: user?.email || 'Staff',
      notes: `Move-in confirmed. Room type: ${moveInRoomType}.`,
      source: 'staff',
    }]);

    // Fire confirmed move-in email notification
    const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';
    try {
      await fetch('https://pmvxnetpbxuzkrxitioc.supabase.co/functions/v1/confirmed-move-in-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` },
        body: JSON.stringify({
          client_name: moveInModal.full_name,
          house_name: selected?.name || 'Unknown House',
          move_in_date: new Date(moveInDateValue + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
          level: 1,
          early_admission: false,
        }),
      });
    } catch (err) { console.error('Move-in notify error:', err); }

    setMoveInModal(null);
    setMoveInRoomType('Double');
    setMoveInDate('');
    setSavingMoveIn(false);
    loadAllData(true);
    if (selected) fetchResidents(selected.id);
  };

  const handleDidNotMoveIn = async () => {
    if (!moveInModal) return;
    if (!didNotMoveInReason.trim()) { alert('Please provide a reason.'); return; }
    setSavingMoveIn(true);

    const SUPABASE_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co';
    const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';

    // Revert client to Archived status
    await supabase.from('clients').update({
      status: 'Archived',
      house_id: null,
      start_date: null,
      room_type: null,
    }).eq('id', moveInModal.id);

    // Record in client_stays
    await supabase.from('client_stays').insert([{
      client_id: moveInModal.id,
      house_id: selected?.id || null,
      house_name: selected?.name || null,
      discharge_reason: 'Did Not Move In',
      discharge_notes: didNotMoveInReason.trim(),
      discharge_date: new Date().toISOString().split('T')[0],
      balance_at_discharge: 0,
      successful_discharge: false,
    }]);

    // Remove from waiting list
    await supabase.from('waiting_list')
      .update({ status: 'removed' })
      .eq('client_id', moveInModal.id)
      .eq('status', 'waiting');

    // Log to client timeline
    await supabase.from('client_timeline').insert([{
      client_id: moveInModal.id,
      entry_type: 'General Note',
      author: user?.email || 'Staff',
      notes: `Did not move in. Reason: ${didNotMoveInReason.trim()}`,
      source: 'staff',
    }]);

    // Send email notification
    fetch(`${SUPABASE_URL}/functions/v1/did-not-move-in-notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${ANON_KEY}` },
      body: JSON.stringify({
        client_name: moveInModal.full_name || `${moveInModal.first_name || ''} ${moveInModal.last_name || ''}`.trim(),
        house_name: selected?.name || 'Unknown House',
        reason: didNotMoveInReason.trim(),
      }),
    }).catch(err => console.error('did-not-move-in-notify error:', err));

    setMoveInModal(null);
    setMoveInRoomType('Double');
    setDidNotMoveInMode(false);
    setDidNotMoveInReason('');
    setSavingMoveIn(false);
    loadAllData(true);
    if (selected) fetchResidents(selected.id);
  };

  const deleteHouse = async (e, houseId) => {
    e.stopPropagation();
    if (!hasFullAccess) return;
    const { count } = await supabase.from('clients').select('*', { count: 'exact', head: true }).eq('house_id', houseId);
    if (count > 0) { alert('This house still has clients linked to it. Please reassign or discharge all residents first.'); return; }
    if (!window.confirm('Are you sure you want to delete this house? This cannot be undone.')) return;
    await supabase.from('rooms').delete().eq('house_id', houseId);
    await supabase.from('house_timeline').delete().eq('house_id', houseId);
    // The house's group chat (conversations row) also has to go before the house
    // can be deleted — otherwise Postgres blocks it with a foreign key error.
    const { data: houseConvs } = await supabase.from('conversations').select('id').eq('house_id', houseId);
    for (const conv of houseConvs || []) {
      await supabase.from('messages').delete().eq('conversation_id', conv.id);
      await supabase.from('conversation_members').delete().eq('conversation_id', conv.id);
      await supabase.from('conversations').delete().eq('id', conv.id);
    }
    const { error } = await supabase.from('houses').delete().eq('id', houseId);
    if (error) { alert('Error deleting: ' + error.message); return; }
    loadAllData(true);
  };

  const handleEntryTypeChange = (newType) => {
    setEntryType(newType);
    setEntryForm(prev => ({
      author: prev.author, notes: '', severity: 'Low', event_name: '',
      reflection_mood: '5', reflection_challenge: '', reflection_win: '', reflection_goals: '',
    }));
    setResidentChecks(prev => {
      const reset = {};
      Object.keys(prev).forEach(id => { reset[id] = { name: prev[id].name, value: '' }; });
      return reset;
    });
  };

  const set = (field, val) => setForm(p => ({ ...p, [field]: val }));

  const addHouse = async () => {
    if (!hasFullAccess) return;
    if (!form.name) { alert('House name is required.'); return; }
    if (!form.total_beds) { alert('Number of beds is required.'); return; }
    const { error } = await supabase.from('houses').insert([{
      name: form.name, address: form.address || null, city: form.city || null,
      zip: form.zip || null, type: form.type, program: form.program || 'KL Programs', total_beds: parseInt(form.total_beds),
      house_manager: form.house_manager || null, phone: form.phone || null, notes: form.notes || null,
    }]);
    if (error) { alert('Error: ' + error.message); return; }
    setForm({ name: '', address: '', city: '', zip: '', type: 'Men', program: 'KL Programs', total_beds: '', house_manager: '', phone: '', notes: '' });
    setShowAdd(false);
    loadAllData(true);
  };

  const saveHouseEdit = async () => {
    if (!selected) return;
    if (!houseEditForm.name?.trim()) { alert('House name is required.'); return; }
    const { error } = await supabase.from('houses').update({
      name: houseEditForm.name.trim(),
      address: houseEditForm.address || null,
      city: houseEditForm.city || null,
      zip: houseEditForm.zip || null,
      type: houseEditForm.type,
      program: houseEditForm.program || 'KL Programs',
      total_beds: parseInt(houseEditForm.total_beds) || selected.total_beds,
      house_manager: houseEditForm.house_manager || null,
      phone: houseEditForm.phone || null,
      door_code: houseEditForm.door_code || null,
    }).eq('id', selected.id);
    if (error) { alert('Error saving: ' + error.message); return; }
    setSelected(prev => ({ ...prev, ...houseEditForm, total_beds: parseInt(houseEditForm.total_beds) || prev.total_beds }));
    loadAllData(true);
    setEditingHouse(false);
  };

  const addRoom = async () => {
    if (!roomForm.name) { alert('Room name is required.'); return; }
    const { error } = await supabase.from('rooms').insert([{ house_id: selected.id, name: roomForm.name, type: roomForm.type, beds: parseInt(roomForm.beds) || 1 }]);
    if (error) { alert('Error: ' + error.message); return; }
    setRoomForm({ name: '', type: 'Double', beds: '2' });
    setShowAddRoom(false);
    fetchRooms(selected.id);
  };

  const deleteRoom = async (id) => {
    if (!window.confirm('Delete this room?')) return;
    await supabase.from('rooms').delete().eq('id', id);
    fetchRooms(selected.id);
  };

  const assignBed = async (clientId, roomId, bedNumber) => {
    const { error } = await supabase.from('clients').update({ room_id: roomId, bed_number: bedNumber }).eq('id', clientId);
    if (error) { alert('Error assigning bed: ' + error.message); return; }
    fetchResidents(selected.id);
  };

  const unassignBed = async (clientId) => {
    const { error } = await supabase.from('clients').update({ room_id: null, bed_number: null }).eq('id', clientId);
    if (error) { alert('Error: ' + error.message); return; }
    fetchResidents(selected.id);
  };

  const saveEntry = async () => {
    if (!entryForm.author) { alert('Author is required.'); return; }
    if (entryType === 'Crisis' && !entryForm.severity) { alert('Severity is required.'); return; }
    if (entryType === 'Event Attendance' && !entryForm.event_name) { alert('Event name is required.'); return; }
    const resData = Object.entries(residentChecks).map(([id, v]) => ({ id, name: v.name, value: v.value }));
    if ((entryType === 'House Check-In' || entryType === 'Batch UA') && resData.every(r => !r.value)) { alert('Please fill in at least one resident.'); return; }
    if (entryType === 'Event Attendance' && resData.every(r => r.value !== 'Attended')) { alert('Please select at least one resident.'); return; }
    let reflectionData = null;
    // eslint-disable-next-line no-unused-vars
const { error: insertError } = await supabase.from('house_timeline').insert([{
      house_id: selected.id, entry_type: entryType, author: entryForm.author,
      notes: entryForm.notes || null,
      severity: entryType === 'Crisis' ? entryForm.severity : null,
      event_name: entryType === 'Event Attendance' ? entryForm.event_name : null,
      resident_data: resData.length ? resData : null,
      reflection_data: reflectionData,
      inspection_result: entryType === 'House Inspection' ? entryForm.inspection_result : null,
      maintenance_status: null,
    }]);

    // If Maintenance Request, also create in maintenance_requests table
    if (entryType === 'Maintenance Request') {
      await supabase.from('maintenance_requests').insert([{
        house_id: selected.id,
        house_name: selected.name,
        issue_type: entryForm.issue_type || null,
        issue_location: entryForm.issue_location || null,
        description: entryForm.notes || null,
        previously_submitted: entryForm.previously_submitted || 'No',
        submitted_by: entryForm.author,
        status: 'Open',
      }]);

      // Fire email notification
      const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';
      fetch('https://pmvxnetpbxuzkrxitioc.supabase.co/functions/v1/maintenance-request-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` },
        body: JSON.stringify({
          house_name: selected.name,
          issue_type: entryForm.issue_type,
          issue_location: entryForm.issue_location,
          description: entryForm.notes,
          submitted_by: entryForm.author,
          previously_submitted: entryForm.previously_submitted,
        }),
      }).catch(err => console.error('Maintenance notify error:', err));
    }

    // If Supplies/Inventory, fire email notification
    if (entryType === 'Supplies/Inventory') {
      const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';
      fetch('https://pmvxnetpbxuzkrxitioc.supabase.co/functions/v1/supplies-inventory-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` },
        body: JSON.stringify({
          house_name: selected.name,
          notes: entryForm.notes,
          submitted_by: entryForm.author,
        }),
      }).catch(err => console.error('Supplies notify error:', err));
    }
    if (insertError) { alert('Error: ' + insertError.message); return; }

    if (['House Check-In', 'Batch UA', 'Event Attendance'].includes(entryType)) {
      const relevantResidents = resData.filter(r => r.value);
      for (const res of relevantResidents) {
        const { data: clientData } = await supabase.from('clients').select('id').eq('full_name', res.name).single();
        if (clientData) {
          await supabase.from('client_timeline').insert([{
            client_id: clientData.id,
            entry_type: entryType === 'Batch UA' ? 'UA' : entryType,
            author: entryForm.author, notes: entryForm.notes || null,
            event_name: entryType === 'Event Attendance' ? entryForm.event_name : res.value,
            source: 'house',
          }]);
        }
      }
    }
    setShowAddEntry(false);
    setEntryType('House Check-In');
    setEntryForm({ author: fullName || user?.email || '', notes: '', severity: 'Low', event_name: '', reflection_mood: '5', reflection_challenge: '', reflection_win: '', reflection_goals: '' });
    setResidentChecks(prev => {
      const reset = {};
      Object.keys(prev).forEach(id => { reset[id] = { name: prev[id].name, value: '' }; });
      return reset;
    });
    fetchTimeline(selected.id);
  };

  const deleteEntry = async (id) => {
    if (!window.confirm('Delete this entry?')) return;
    await supabase.from('house_timeline').delete().eq('id', id);
    fetchTimeline(selected.id);
  };

  const setResCheck = (resId, val) => setResidentChecks(p => ({ ...p, [resId]: { ...p[resId], value: val } }));
  const startEditingNotes = (residentId, currentNotes) => setEditingNotes(prev => ({ ...prev, [residentId]: currentNotes || '' }));

  const saveNotes = async (residentId) => {
    const newNotes = editingNotes[residentId];
    await supabase.from('clients').update({ staff_notes: newNotes || null }).eq('id', residentId);
    setAllResidents(prev => prev.map(r => r.id === residentId ? { ...r, staff_notes: newNotes } : r));
    setEditingNotes(prev => { const updated = { ...prev }; delete updated[residentId]; return updated; });
  };

  useEffect(() => {
    timeline.forEach(async entry => {
      if (entry.latitude && entry.longitude && !locationLabels[entry.id]) {
        const address = await reverseGeocode(entry.latitude, entry.longitude);
        if (address) setLocationLabels(prev => ({ ...prev, [entry.id]: address }));
      }
    });
  }, [timeline]); // eslint-disable-line react-hooks/exhaustive-deps

  const entryColor = (type) => {
    if (type === 'House Check-In') return '#7f77dd';
    if (type === 'Batch UA') return '#0d9488';
    if (type === 'Crisis') return '#e24b4a';
    if (type === 'Event Attendance') return '#2563eb';
    if (type === 'General Note') return '#b45309';
    if (type === 'Weekly Reflection') return '#7c3aed';
    if (type === 'Maintenance/Repair') return '#c2410c';
    if (type === 'House Inspection') return '#0891b2';
    if (type === 'House Meeting Notes') return '#65a30d';
    if (type === 'Supplies/Inventory') return '#c026d3';
    if (type === 'Maintenance Update') return '#2563eb';
    return '#52525b';
  };

  const severityColor = (sv) => {
    if (sv === 'High') return { bg: '#3a1e1e99', color: '#dc2626' };
    if (sv === 'Medium') return { bg: '#ffedd5', color: '#c2410c' };
    return { bg: '#dcfce7', color: '#16a34a' };
  };

  const statusColor = (st) => {
    if (st === 'Active') return { bg: '#f3e8ff', color: '#9333ea' };
    if (st === 'Pending') return { bg: '#ffedd5', color: '#ca8a04' };
    return { bg: '#c9c9cf', color: '#52525b' };
  };

  const initials = (name) => name ? name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : '??';
  const bedLabel = (r) => {
    if (!r.room_id || !r.bed_number) return null;
    const room = rooms.find(rm => rm.id === r.room_id);
    return room ? `${room.name} · Bed ${r.bed_number}` : `Bed ${r.bed_number}`;
  };
  const formatDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  // Balance owed = charges minus payments. Positive = owes (red). Negative = paid ahead,
  // shown as a credit in green without a minus sign.
  const formatBalance = (b) => {
    if (b == null) return '—';
    const num = parseFloat(b);
    if (num < -0.004) return '$' + Math.abs(num).toFixed(2) + ' credit';
    return '$' + Math.max(num, 0).toFixed(2);
  };

  const LocationPin = ({ entryId, lat, lng }) => {
    const address = locationLabels[entryId];
    const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;
    return (
      <div style={{ background: '#ffffff', borderRadius: '8px', padding: '8px 12px', marginBottom: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}>
          <span>📍</span>
          <span style={{ fontSize: '14px', color: '#52525b', lineHeight: '1.4' }}>{address || `${parseFloat(lat).toFixed(4)}, ${parseFloat(lng).toFixed(4)}`}</span>
        </div>
        <a href={mapsUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '14px', color: '#2563eb', textDecoration: 'none', whiteSpace: 'nowrap', padding: '3px 8px', border: '1px solid #dbeafe', borderRadius: '4px', flexShrink: 0 }}>View map →</a>
      </div>
    );
  };

  const weeklyRateForType = (rt) => {
    if (rt === 'Single') return '$160';
    if (rt === 'Houseperson') return '$110';
    return '$135';
  };


  const canSeeHouseChat = selected && (hasFullAccess || (isHouseManagerRole && assignedHouseIds.includes(selected.id)));

  // --- All Residents grouping (mirrors the old Waitlist spreadsheet: houses bucketed by
  // Women's/Men's/Kinship, with Live-Outs tracked as a flat roster of people rather than
  // its own house block, since those residents are "pulled from whichever house they're
  // actually in" rather than living at one dedicated address on this list). ---
  const kinshipHousesList = houses.filter(h => (h.program || '').toLowerCase() === 'kinship');
  const liveOutsHouseIds = new Set(houses.filter(h => (h.program || '').toLowerCase() === 'live-outs').map(h => h.id));
  const regularHousesList = houses.filter(h => {
    const p = (h.program || '').toLowerCase();
    return p !== 'kinship' && p !== 'live-outs';
  });
  const womenHousesList = regularHousesList.filter(h => h.type === 'Women');
  const menHousesList = regularHousesList.filter(h => h.type === 'Men');
  const otherHousesList = regularHousesList.filter(h => h.type !== 'Women' && h.type !== 'Men');
  // Level 4 counts here too, wherever that resident actually lives — that's exactly when
  // staff want this list the most (see the waiting-for-a-bed tag elsewhere on this page).
  const liveOutsRoster = allResidents.filter(r => r.level === 4 || liveOutsHouseIds.has(r.house_id));

  const renderHouseBlock = (house) => {
    const houseResidents = allResidents.filter(r => r.house_id === house.id);
    if (houseResidents.length === 0) return null;
    return (
      <div key={house.id} style={s.houseGroup}>
        <div style={s.houseGroupHeader}>
          <span style={s.houseGroupName}>{highlight(house.name)}</span>
          <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <span style={{ ...s.typeBadge, background: houseTypeBadgeColor(house.type).bg, color: houseTypeBadgeColor(house.type).color }}>{house.type}</span>
            {(house.program || '').toLowerCase() === 'kinship' && <span style={{ ...s.typeBadge, background: '#ede9fe', color: '#7c3aed' }}>Kinship</span>}
            {(house.program || '').toLowerCase() === 'live-outs' && <span style={{ ...s.typeBadge, background: '#ccfbf1', color: '#0f766e' }}>Live-Outs</span>}
          </span>
          {(() => {
            const open = Math.max((house.total_beds || 0) - (house.occupied_beds || 0) - (house.pending_count || 0), 0);
            return (
              <span style={{ ...s.typeBadge, background: open > 0 ? '#dcfce7' : '#f4f4f5', color: open > 0 ? '#16a34a' : '#71717a' }}>
                {open} bed{open !== 1 ? 's' : ''} available
              </span>
            );
          })()}
          <span style={s.houseGroupCount}>{houseResidents.length} resident{houseResidents.length !== 1 ? 's' : ''}</span>
        </div>
        <div style={s.residentTable}>
          <div style={s.residentTableHeader}>
            <span style={{ flex: 2 }}>Name</span>
            <span style={{ flex: 1 }}>Status</span>
            <span style={{ flex: 1 }}>Start Date</span>
            <span style={{ flex: 1 }}>Balance</span>
            <span style={{ flex: 2 }}>Notes</span>
          </div>
          {houseResidents.map(r => (
            <div key={r.id} ref={r.id === firstMatchKey ? firstMatchRef : null}
              style={{ ...s.residentTableRow, ...(residentMatches(r) ? { background: '#fef9c3', borderLeft: '4px solid #eab308' } : {}) }}>
              <div style={{ flex: 2, display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={s.resAvatar}>
                  {r.photo_url
                    ? <img src={r.photo_url} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                    : initials(r.full_name)}
                </div>
                <div>
                  <span role="button" tabIndex={0} title="Open profile"
                    onClick={() => openClientProfile(r)}
                    onKeyDown={e => { if (e.key === 'Enter') openClientProfile(r); }}
                    onMouseEnter={e => { e.currentTarget.style.textDecoration = 'underline'; e.currentTarget.style.color = '#b22222'; }}
                    onMouseLeave={e => { e.currentTarget.style.textDecoration = 'none'; e.currentTarget.style.color = '#18181b'; }}
                    style={{ color: '#18181b', fontSize: '14px', fontWeight: '500', margin: 0, cursor: 'pointer', display: 'inline-block' }}>
                    {highlight(r.full_name)}
                  </span>
                  <p style={{ color: '#4b5563', fontSize: '14px', margin: '2px 0 0 0' }}>{r.status === 'Active' && r.level ? `Level ${r.level}` : '—'}</p>
                  {moveOutLinks[r.id] && (
                    <div style={{ marginTop: '4px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }} onClick={e => e.stopPropagation()}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#fee2e2', border: '1px solid #b22222', color: '#b22222', borderRadius: '20px', padding: '2px 8px', fontSize: '12px', fontWeight: '600' }}>
                        🚪 Moving out {new Date(moveOutLinks[r.id].date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                        {hasFullAccess && (
                          <button onClick={() => cancelMoveOut(moveOutLinks[r.id].moveOutRequestId)} title="Cancel — they're staying"
                            style={{ background: 'none', border: 'none', color: '#b22222', cursor: 'pointer', fontSize: '12px', padding: 0, marginLeft: '2px' }}>✕</button>
                        )}
                      </span>
                      {moveOutLinks[r.id].incomingClientId ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#dcfce7', border: '1px solid #16a34a', color: '#16a34a', borderRadius: '20px', padding: '2px 8px', fontSize: '12px', fontWeight: '600' }}>
                          → {moveOutLinks[r.id].incomingName || 'Resident'} moving in {moveOutLinks[r.id].incomingMoveInDate ? new Date(moveOutLinks[r.id].incomingMoveInDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'soon'}
                          {hasFullAccess && (
                            <button onClick={() => unlinkIncomingResident(moveOutLinks[r.id].moveOutRequestId)} title="Remove link"
                              style={{ background: 'none', border: 'none', color: '#16a34a', cursor: 'pointer', fontSize: '12px', padding: 0, marginLeft: '2px' }}>✕</button>
                          )}
                        </span>
                      ) : hasFullAccess ? (
                        assigningMoveOut === moveOutLinks[r.id].moveOutRequestId ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            <input autoFocus value={incomingSearch} onChange={e => setIncomingSearch(e.target.value)}
                              disabled={savingIncomingLink}
                              placeholder="Search pending residents..."
                              style={{ fontSize: '13px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #c9c9cf', width: '210px' }} />
                            {savingIncomingLink && <span style={{ fontSize: '12px', color: '#71717a' }}>Saving...</span>}
                            {!savingIncomingLink && incomingSearchResults.length > 0 && (
                              <div style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.12)', maxHeight: '180px', overflowY: 'auto', width: '230px' }}>
                                {incomingSearchResults.map(c => (
                                  <div key={c.id} onClick={() => linkIncomingResident(moveOutLinks[r.id].moveOutRequestId, c.id)}
                                    style={{ padding: '6px 10px', fontSize: '13px', cursor: 'pointer', borderBottom: '1px solid #f0f0f0' }}
                                    onMouseEnter={e => e.currentTarget.style.background = '#f7f7f9'}
                                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                    <div style={{ color: '#18181b', fontWeight: '500' }}>{c.full_name}</div>
                                    <div style={{ color: '#71717a', fontSize: '12px' }}>{c.houses?.name ? `Pending at ${c.houses.name}` : 'Pending, no house yet'}</div>
                                  </div>
                                ))}
                              </div>
                            )}
                            <button onClick={() => { setAssigningMoveOut(null); setIncomingSearch(''); setIncomingSearchResults([]); }}
                              style={{ fontSize: '12px', color: '#71717a', background: 'none', border: 'none', cursor: 'pointer', padding: 0, textAlign: 'left' }}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button onClick={() => { setAssigningMoveOut(moveOutLinks[r.id].moveOutRequestId); setIncomingSearch(''); setIncomingSearchResults([]); }}
                            style={{ background: 'none', border: '1px dashed #9ca3af', color: '#52525b', borderRadius: '20px', padding: '2px 10px', fontSize: '12px', cursor: 'pointer' }}>
                            + Assign incoming resident
                          </button>
                        )
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
              <span style={{ flex: 1 }}>
                <span style={{ ...s.typeBadge, background: statusColor(r.status).bg, color: statusColor(r.status).color }}>{r.status}</span>
              </span>
              {r.status === 'Pending' ? (
                // Pending residents haven't moved in yet — show their expected move-in date,
                // plus quick actions so staff don't have to open the house modal just to
                // confirm (or back out) a move-in.
                <div style={{ flex: 1 }} onClick={e => e.stopPropagation()}>
                  <span style={{ fontSize: '14px', color: (r.expected_move_in_date || r.start_date) ? '#b45309' : '#71717a' }}
                    title="Expected move-in">
                    {(r.expected_move_in_date || r.start_date)
                      ? `Exp. ${r.expected_move_in_date || r.start_date}`
                      : <span style={{ fontStyle: 'italic' }}>No date set</span>}
                  </span>
                  <div style={{ display: 'flex', gap: '4px', marginTop: '4px' }}>
                    <button onClick={() => { setMoveInModal(r); setMoveInRoomType(r.room_type || 'Double'); setMoveInDate(r.expected_move_in_date || new Date().toISOString().split('T')[0]); setDidNotMoveInMode(false); }}
                      style={{ background: '#16a34a', border: 'none', color: '#18181b', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', cursor: 'pointer', fontWeight: '600' }}>
                      ✓ Move-In
                    </button>
                    <button onClick={() => { setMoveInModal(r); setDidNotMoveInMode(true); }}
                      style={{ background: 'transparent', border: '1px solid #fee2e2', color: '#dc2626', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', cursor: 'pointer', fontWeight: '500' }}>
                      Did Not Move In
                    </button>
                  </div>
                </div>
              ) : (
                <span style={{ flex: 1, color: '#52525b', fontSize: '14px' }}>{r.start_date || '—'}</span>
              )}
              <span style={{ flex: 1, color: parseFloat(r.balance) > 0 ? '#dc2626' : '#16a34a', fontSize: '14px', fontWeight: '500' }}>{formatBalance(r.balance)}</span>
              <div style={{ flex: 2 }} onClick={e => e.stopPropagation()}>
                {editingNotes.hasOwnProperty(r.id) ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <textarea autoFocus value={editingNotes[r.id]}
                      onChange={e => setEditingNotes(prev => ({ ...prev, [r.id]: e.target.value }))}
                      onBlur={() => saveNotes(r.id)}
                      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveNotes(r.id); } }}
                      rows={2} placeholder="Add a note..."
                      style={{ width: '100%', backgroundColor: '#ffffff', border: '1px solid #71717a', borderRadius: '6px', padding: '6px 8px', color: '#18181b', fontSize: '14px', resize: 'none', boxSizing: 'border-box', outline: 'none' }} />
                    <span style={{ color: '#52525b', fontSize: '13px' }}>Enter to save · Shift+Enter for new line</span>
                  </div>
                ) : (
                  <div onClick={e => { e.stopPropagation(); startEditingNotes(r.id, r.staff_notes); }}
                    style={{ color: r.staff_notes ? '#52525b' : '#4b5563', fontSize: '14px', lineHeight: '1.4', cursor: 'text', minHeight: '20px', padding: '4px 6px', borderRadius: '6px', border: '1px solid transparent', transition: 'border-color 0.15s' }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = '#4b5563'}
                    onMouseLeave={e => e.currentTarget.style.borderColor = 'transparent'}>
                    {r.staff_notes || <span style={{ fontStyle: 'italic' }}>Click to add notes...</span>}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderHouseSection = (title, list, theme) => {
    const blocks = list.map(renderHouseBlock).filter(Boolean);
    if (blocks.length === 0) return null;
    return (
      <div key={title} style={{ marginBottom: '8px' }}>
        <div style={{ padding: '10px 16px', margin: '24px 0 10px', fontWeight: '700', fontSize: '16px', color: theme.color, background: theme.bg, border: `1px solid ${theme.border}`, borderRadius: '10px' }}>
          {title}
        </div>
        {blocks}
      </div>
    );
  };

  const renderLiveOutsRoster = (list) => {
    if (list.length === 0) return null;
    return (
      <div style={{ marginBottom: '8px' }}>
        <div style={{ padding: '10px 16px', margin: '24px 0 10px', fontWeight: '700', fontSize: '16px', color: '#0f766e', background: '#ccfbf1', border: '1px solid #5eead4', borderRadius: '10px' }}>
          🚶 Level 4 &amp; Live-Outs — {list.length} resident{list.length !== 1 ? 's' : ''} doing live-outs or waiting for a bed
        </div>
        <div style={s.residentTable}>
          <div style={s.residentTableHeader}>
            <span style={{ flex: 2 }}>Name</span>
            <span style={{ flex: 2 }}>House</span>
            <span style={{ flex: 1 }}>Status</span>
            <span style={{ flex: 1 }}>Start Date</span>
            <span style={{ flex: 1 }}>Balance</span>
            <span style={{ flex: 2 }}>Notes</span>
          </div>
          {list.map(r => {
            const house = houses.find(h => h.id === r.house_id);
            return (
              <div key={r.id} ref={r.id === firstMatchKey ? firstMatchRef : null}
                style={{ ...s.residentTableRow, ...(residentMatches(r) ? { background: '#fef9c3', borderLeft: '4px solid #eab308' } : {}) }}>
                <div style={{ flex: 2, display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={s.resAvatar}>
                    {r.photo_url
                      ? <img src={r.photo_url} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                      : initials(r.full_name)}
                  </div>
                  <div>
                    <span role="button" tabIndex={0} title="Open profile"
                      onClick={() => openClientProfile(r)}
                      onKeyDown={e => { if (e.key === 'Enter') openClientProfile(r); }}
                      onMouseEnter={e => { e.currentTarget.style.textDecoration = 'underline'; e.currentTarget.style.color = '#b22222'; }}
                      onMouseLeave={e => { e.currentTarget.style.textDecoration = 'none'; e.currentTarget.style.color = '#18181b'; }}
                      style={{ color: '#18181b', fontSize: '14px', fontWeight: '500', margin: 0, cursor: 'pointer', display: 'inline-block' }}>
                      {highlight(r.full_name)}
                    </span>
                    <p style={{ color: '#4b5563', fontSize: '14px', margin: '2px 0 0 0' }}>{r.status === 'Active' && r.level ? `Level ${r.level}` : '—'}</p>
                  </div>
                </div>
                <span style={{ flex: 2, fontSize: '14px', color: '#52525b' }}>{house ? highlight(house.name) : '—'}</span>
                <span style={{ flex: 1 }}>
                  <span style={{ ...s.typeBadge, background: statusColor(r.status).bg, color: statusColor(r.status).color }}>{r.status}</span>
                </span>
                {r.status === 'Pending' ? (
                  <span style={{ flex: 1, fontSize: '14px', color: (r.expected_move_in_date || r.start_date) ? '#b45309' : '#71717a' }}
                    title="Expected move-in">
                    {(r.expected_move_in_date || r.start_date)
                      ? `Exp. ${r.expected_move_in_date || r.start_date}`
                      : <span style={{ fontStyle: 'italic' }}>No date set</span>}
                  </span>
                ) : (
                  <span style={{ flex: 1, color: '#52525b', fontSize: '14px' }}>{r.start_date || '—'}</span>
                )}
                <span style={{ flex: 1, color: parseFloat(r.balance) > 0 ? '#dc2626' : '#16a34a', fontSize: '14px', fontWeight: '500' }}>{formatBalance(r.balance)}</span>
                <div style={{ flex: 2 }} onClick={e => e.stopPropagation()}>
                  {editingNotes.hasOwnProperty(r.id) ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <textarea autoFocus value={editingNotes[r.id]}
                        onChange={e => setEditingNotes(prev => ({ ...prev, [r.id]: e.target.value }))}
                        onBlur={() => saveNotes(r.id)}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveNotes(r.id); } }}
                        rows={2} placeholder="Add a note..."
                        style={{ width: '100%', backgroundColor: '#ffffff', border: '1px solid #71717a', borderRadius: '6px', padding: '6px 8px', color: '#18181b', fontSize: '14px', resize: 'none', boxSizing: 'border-box', outline: 'none' }} />
                      <span style={{ color: '#52525b', fontSize: '13px' }}>Enter to save · Shift+Enter for new line</span>
                    </div>
                  ) : (
                    <div onClick={e => { e.stopPropagation(); startEditingNotes(r.id, r.staff_notes); }}
                      style={{ color: r.staff_notes ? '#52525b' : '#4b5563', fontSize: '14px', lineHeight: '1.4', cursor: 'text', minHeight: '20px', padding: '4px 6px', borderRadius: '6px', border: '1px solid transparent', transition: 'border-color 0.15s' }}
                      onMouseEnter={e => e.currentTarget.style.borderColor = '#4b5563'}
                      onMouseLeave={e => e.currentTarget.style.borderColor = 'transparent'}>
                      {r.staff_notes || <span style={{ fontStyle: 'italic' }}>Click to add notes...</span>}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div>
          <p style={s.sub}>{houses.length} {isHouseManagerRole ? 'assigned' : 'total'}</p>
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <div style={s.viewToggle}>
            <button onClick={() => setMainView('houses')} style={{ ...s.toggleBtn, ...(mainView === 'houses' ? s.toggleBtnActive : {}) }}>Houses</button>
            <button onClick={() => setMainView('residents')} style={{ ...s.toggleBtn, ...(mainView === 'residents' ? s.toggleBtnActive : {}) }}>All Residents</button>
          </div>
          {hasFullAccess && <button onClick={() => setShowAdd(!showAdd)} style={s.addBtn}>{showAdd ? 'Cancel' : '+ Add House'}</button>}
        </div>
      </div>

      {/* Search (highlights only) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18, flexWrap: 'wrap' }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setSearch(''); }}
          placeholder="Search houses or residents by name..."
          style={{ ...s.input, maxWidth: 420 }}
        />
        {term && (
          <>
            <span style={{ fontSize: 13, color: (matchedHouseCount || matchedResidentCount) ? '#18181b' : '#b22222' }}>
              {matchedHouseCount === 0 && matchedResidentCount === 0
                ? 'No matches'
                : `${matchedHouseCount} house${matchedHouseCount === 1 ? '' : 's'} · ${matchedResidentCount} resident${matchedResidentCount === 1 ? '' : 's'}`}
            </span>
            <button onClick={() => setSearch('')}
              style={{ backgroundColor: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '6px 12px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer' }}>
              Clear
            </button>
          </>
        )}
      </div>

      {showAdd && hasFullAccess && (
        <div style={s.addForm}>
          <p style={s.addTitle}>New House</p>
          <div style={s.grid2}>
            <div><label style={s.label}>House Name *</label><input value={form.name} onChange={e => set('name', e.target.value)} style={s.input} /></div>
            <div><label style={s.label}>Type</label><select value={form.type} onChange={e => set('type', e.target.value)} style={s.input}><option>Men</option><option>Women</option><option>Co-ed</option></select></div>
            <div><label style={s.label}>Program</label><select value={form.program} onChange={e => set('program', e.target.value)} style={s.input}><option value="KL Programs">KL Programs</option><option value="Kinship">Kinship Program</option><option value="Live-Outs">Live-Outs Program</option></select></div>
            <div><label style={s.label}>Address</label><input value={form.address} onChange={e => set('address', e.target.value)} style={s.input} /></div>
            <div><label style={s.label}>City</label><input value={form.city} onChange={e => set('city', e.target.value)} style={s.input} /></div>
            <div><label style={s.label}>Zip</label><input value={form.zip} onChange={e => set('zip', e.target.value)} style={s.input} /></div>
            <div><label style={s.label}>Total Beds *</label><input type="number" value={form.total_beds} onChange={e => set('total_beds', e.target.value)} style={s.input} /></div>
            <div><label style={s.label}>House Manager</label><input value={form.house_manager} onChange={e => set('house_manager', e.target.value)} style={s.input} /></div>
            <div><label style={s.label}>Phone</label><input value={form.phone} onChange={e => set('phone', e.target.value)} style={s.input} /></div>
            <div style={{ gridColumn: 'span 2' }}><label style={s.label}>Notes</label><textarea value={form.notes} onChange={e => set('notes', e.target.value)} style={{ ...s.input, resize: 'vertical' }} rows={2} /></div>
          </div>
          <button onClick={addHouse} style={s.saveBtn}>Save House</button>
        </div>
      )}

      {loading ? <p style={{ color: '#52525b' }}>Loading...</p> : (
        <>
          {mainView === 'houses' && (
            houses.length === 0 ? <p style={{ color: '#52525b' }}>{isHouseManagerRole ? 'No houses have been assigned to you yet.' : 'No houses yet.'}</p> : (
              <div style={s.houseGrid}>
                {houses.map(house => {
                  const hMatch = houseMatches(house);
                  const hResMatches = matchingResidentsIn(house.id);
                  return (
                  <div key={house.id} ref={house.id === firstMatchKey ? firstMatchRef : null}
                    style={{ ...s.houseCard, ...(hMatch ? { background: '#fef9c3', border: '2px solid #eab308' } : {}) }}
                    onClick={() => openHouse(house)}>
                    <div style={s.houseCardTop}>
                      <div>
                        <p style={s.houseName}>{highlight(house.name)}</p>
                        <p style={s.houseAddress}>{highlight(house.address)}{house.city ? <>, {highlight(house.city)}</> : ''}</p>
                      </div>
                      <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                        <span style={{ ...s.typeBadge, background: houseTypeBadgeColor(house.type).bg, color: houseTypeBadgeColor(house.type).color }}>{house.type}</span>
                        {(house.program || '').toLowerCase() === 'kinship' && <span style={{ ...s.typeBadge, background: '#ede9fe', color: '#7c3aed' }}>Kinship</span>}
                        {(house.program || '').toLowerCase() === 'live-outs' && <span style={{ ...s.typeBadge, background: '#ccfbf1', color: '#0f766e' }}>Live-Outs</span>}
                      </span>
                    </div>
                    <div style={s.bedBar}><div style={s.bedBarFill(house)} /></div>
                    <div style={s.houseStats}>
                      <span style={s.statItem}><span style={s.statNum}>{house.total_beds || 0}</span><span style={s.statLbl}>Total</span></span>
                      <span style={s.statItem}><span style={{ ...s.statNum, color: '#9333ea' }}>{house.occupied_beds || 0}</span><span style={s.statLbl}>Active</span></span>
                      <span style={s.statItem}><span style={{ ...s.statNum, color: '#ca8a04' }}>{house.pending_count || 0}</span><span style={s.statLbl}>Pending</span></span>
                      <span style={s.statItem}><span style={{ ...s.statNum, color: '#16a34a' }}>{(house.total_beds || 0) - (house.occupied_beds || 0) - (house.pending_count || 0)}</span><span style={s.statLbl}>Available</span></span>
                    </div>
                    <div style={{ marginTop: '6px', paddingRight: hasFullAccess ? '28px' : 0 }}>
                      {hResMatches.length > 0 && (
                        <p style={{ margin: '0 0 6px', fontSize: '13px', color: '#18181b' }}>
                          👤 {hResMatches.map((r, i) => <span key={r.id}>{i > 0 ? ', ' : ''}{highlight(r.full_name)}</span>)}
                        </p>
                      )}
                      {house.house_manager && (
                        <>
                          <p style={s.manager}>Manager: {highlight(house.house_manager)}</p>
                          {house.phone && <p style={s.managerPhone}>{house.phone}</p>}
                        </>
                      )}
                      {house.pending_move_out_count > 0 && (
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '8px', marginRight: '6px',
                          background: '#fee2e2', border: '1px solid #b22222', color: '#b22222',
                          borderRadius: '20px', padding: '3px 10px', fontSize: '12px', fontWeight: '600',
                        }}>
                          🚪 {house.pending_move_out_count} pending move-out{house.pending_move_out_count !== 1 ? 's' : ''}
                        </span>
                      )}
                      {house.pending_overnight_count > 0 && (
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '8px', marginRight: '6px',
                          background: '#ede9fe', border: '1px solid #7c3aed', color: '#7c3aed',
                          borderRadius: '20px', padding: '3px 10px', fontSize: '12px', fontWeight: '600',
                        }}>
                          🌙 {house.pending_overnight_count} pending overnight{house.pending_overnight_count !== 1 ? 's' : ''}
                        </span>
                      )}
                      {(house.approved_move_outs || []).map((mo, i) => (
                        <span key={i} style={{
                          display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '8px', marginRight: '6px',
                          background: '#dcfce7', border: '1px solid #16a34a', color: '#16a34a',
                          borderRadius: '20px', padding: '3px 10px', fontSize: '12px', fontWeight: '600',
                        }}>
                          ✓ {mo.name} moving out {new Date(mo.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                          {hasFullAccess && (
                            <button onClick={e => { e.stopPropagation(); cancelMoveOut(mo.id); }} title="Cancel — they're staying"
                              style={{ background: 'none', border: 'none', color: '#16a34a', cursor: 'pointer', fontSize: '12px', padding: 0, marginLeft: '2px' }}>✕</button>
                          )}
                        </span>
                      ))}
                    </div>
                    {hasFullAccess && (
                      <button onClick={e => deleteHouse(e, house.id)} style={s.deleteHouseBtn} title="Delete house" aria-label="Delete house">✕</button>
                    )}
                  </div>
                  );
                })}
              </div>
            )
          )}

          {mainView === 'residents' && (
            <div>
              {renderHouseSection("🩷 Women's Houses", womenHousesList, { bg: '#fdf2f8', border: '#f9a8d4', color: '#9d174d' })}
              {renderHouseSection("🩵 Men's Houses", menHousesList, { bg: '#eff6ff', border: '#93c5fd', color: '#1e40af' })}
              {otherHousesList.length > 0 && renderHouseSection('🏠 Other Houses', otherHousesList, { bg: '#f4f4f5', border: '#d4d4d8', color: '#3f3f46' })}
              {renderHouseSection('🤝 Kinship Houses', kinshipHousesList, { bg: '#f5f3ff', border: '#c4b5fd', color: '#6d28d9' })}
              {renderLiveOutsRoster(liveOutsRoster)}
              {allResidents.length === 0 && <p style={{ color: '#52525b' }}>{isHouseManagerRole ? 'No residents found in your assigned houses.' : 'No active residents found.'}</p>}
            </div>
          )}
        </>
      )}

      {/* House detail modal */}
      {selected && (
        <div style={s.overlay} onClick={() => setSelected(null)}>
          <div style={s.modal} onClick={e => e.stopPropagation()}>
            <div style={s.modalHeader}>
              <div style={{ flex: 1 }}>
                <h2 style={s.modalName}>{selected.name}</h2>
                <p style={s.modalSub}>{selected.address}{selected.city ? `, ${selected.city}` : ''}{selected.zip ? ` ${selected.zip}` : ''}</p>
                <div style={{ display: 'flex', gap: '8px', marginTop: '6px', flexWrap: 'wrap' }}>
                  <span style={{ ...s.typeBadge, background: houseTypeBadgeColor(selected.type).bg, color: houseTypeBadgeColor(selected.type).color }}>{selected.type}</span>
                  {(selected.program || '').toLowerCase() === 'kinship' && <span style={{ ...s.typeBadge, background: '#ede9fe', color: '#7c3aed' }}>Kinship Program</span>}
                  {(selected.program || '').toLowerCase() === 'live-outs' && <span style={{ ...s.typeBadge, background: '#ccfbf1', color: '#0f766e' }}>Live-Outs Program</span>}
                  <span style={{ ...s.typeBadge, background: '#f3e8ff', color: '#9333ea' }}>{selected.occupied_beds || 0} active</span>
                  <span style={{ ...s.typeBadge, background: '#ffedd5', color: '#ca8a04' }}>{selected.pending_count || 0} pending</span>
                  <span style={{ ...s.typeBadge, background: '#dcfce7', color: '#16a34a' }}>{(selected.total_beds || 0) - (selected.occupied_beds || 0) - (selected.pending_count || 0)} available</span>
                  {selected.house_manager && <span style={{ ...s.typeBadge, background: '#f7f7f9', color: '#52525b' }}>Manager: {selected.house_manager}{selected.phone ? ` · ${selected.phone}` : ''}</span>}
                  {selected.door_code && <span style={{ ...s.typeBadge, background: '#ffedd5', color: '#c2410c' }}>🔑 Door: {selected.door_code}</span>}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button onClick={() => { setHouseEditForm({ name: selected.name || '', address: selected.address || '', city: selected.city || '', zip: selected.zip || '', type: selected.type, program: selected.program || 'KL Programs', total_beds: selected.total_beds, house_manager: selected.house_manager || '', phone: selected.phone || '', door_code: selected.door_code || '' }); setEditingHouse(true); }}
                  style={{ background: '#f7f7f9', border: '1px solid #c9c9cf', color: '#52525b', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer' }}>
                  ✏ Edit House
                </button>
                <button onClick={() => setSelected(null)} style={s.closeBtn}>×</button>
              </div>
            </div>

            {editingHouse && (
              <div style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', padding: '16px 20px', marginBottom: '16px' }}>
                <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: '0 0 14px 0' }}>Edit House Details</p>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                  <div style={{ gridColumn: 'span 2' }}>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>House Name</label>
                    <input value={houseEditForm.name} onChange={e => setHouseEditForm(p => ({ ...p, name: e.target.value }))}
                      placeholder="House name"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div style={{ gridColumn: 'span 2' }}>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Address</label>
                    <input value={houseEditForm.address} onChange={e => setHouseEditForm(p => ({ ...p, address: e.target.value }))}
                      placeholder="Street address"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>City</label>
                    <input value={houseEditForm.city} onChange={e => setHouseEditForm(p => ({ ...p, city: e.target.value }))}
                      placeholder="City"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Zip</label>
                    <input value={houseEditForm.zip} onChange={e => setHouseEditForm(p => ({ ...p, zip: e.target.value }))}
                      placeholder="Zip code"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Type</label>
                    <select value={houseEditForm.type} onChange={e => setHouseEditForm(p => ({ ...p, type: e.target.value }))}
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px' }}>
                      <option value="Men">Men</option>
                      <option value="Women">Women</option>
                      <option value="Co-ed">Co-ed</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Program (for Reports)</label>
                    <select value={houseEditForm.program || 'KL Programs'} onChange={e => setHouseEditForm(p => ({ ...p, program: e.target.value }))}
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px' }}>
                      <option value="KL Programs">KL Programs</option>
                      <option value="Kinship">Kinship Program</option>
                      <option value="Live-Outs">Live-Outs Program</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Total Beds</label>
                    <input type="number" value={houseEditForm.total_beds} onChange={e => setHouseEditForm(p => ({ ...p, total_beds: e.target.value }))}
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>House Manager</label>
                    <input value={houseEditForm.house_manager} onChange={e => setHouseEditForm(p => ({ ...p, house_manager: e.target.value }))}
                      placeholder="Manager name"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Manager Phone</label>
                    <input value={houseEditForm.phone} onChange={e => setHouseEditForm(p => ({ ...p, phone: e.target.value }))}
                      placeholder="Phone number"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ color: '#52525b', fontSize: '12px', display: 'block', marginBottom: '4px' }}>Door Code</label>
                    <input value={houseEditForm.door_code} onChange={e => setHouseEditForm(p => ({ ...p, door_code: e.target.value }))}
                      placeholder="e.g. 1234#"
                      style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 10px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button onClick={saveHouseEdit}
                    style={{ background: '#0d9488', border: 'none', color: '#18181b', padding: '8px 18px', borderRadius: '8px', fontSize: '13px', fontWeight: '600', cursor: 'pointer' }}>
                    Save Changes
                  </button>
                  <button onClick={() => setEditingHouse(false)}
                    style={{ background: 'transparent', border: '1px solid #b0b0b7', color: '#52525b', padding: '8px 18px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer' }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div style={s.tabs}>
              {['residents', 'timeline', 'rooms', 'calendar', 'forms', 'chores', 'messages'].map(t => (
                <button key={t} onClick={() => { setActiveTab(t); if (t === 'messages') setHouseChatUnread(prev => ({ ...prev, [selected.id]: 0 })); }}
                  style={{ ...s.tab, ...(activeTab === t ? s.tabActive : {}), position: 'relative' }}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                  {t === 'forms' && houseFormsPending[selected?.id] > 0 && (
                    <span style={{ position: 'absolute', top: '6px', right: '2px', background: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: '10px', padding: '1px 5px', fontSize: '10px', fontWeight: '700' }}>
                      {houseFormsPending[selected.id]}
                    </span>
                  )}
                  {t === 'messages' && houseChatUnread[selected?.id] > 0 && (
                    <span style={{ position: 'absolute', top: '6px', right: '2px', background: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: '10px', padding: '1px 5px', fontSize: '10px', fontWeight: '700' }}>
                      {houseChatUnread[selected.id]}
                    </span>
                  )}
                </button>
              ))}
            </div>

            <div style={s.modalBody}>
              {activeTab === 'residents' && (
                <>
                  <p style={s.sectionLabel}>Current residents ({residents.length})</p>
                  {residents.length === 0 ? <p style={{ color: '#4b5563', fontSize: '14px' }}>No current residents.</p> : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {residents.map(r => (
                        <div key={r.id} ref={r.id === firstModalMatchId ? modalMatchRef : null} style={{ ...s.residentCard, cursor: 'pointer', ...(residentMatches(r) ? { background: '#fef9c3', border: '2px solid #eab308' } : {}) }} onClick={() => { setSelected(null); openClientProfile(r); }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: r.status === 'Pending' ? '10px' : '0' }}>
                            <div style={s.resAvatar}>
                              {r.photo_url
                                ? <img src={r.photo_url} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                                : initials(r.full_name)}
                            </div>
                            <div style={{ flex: 1 }}>
                              <p style={s.resName}>{highlight(r.full_name)}</p>
                              <p style={s.resMeta}>{r.status === 'Active' && r.level ? `Level ${r.level}` : '—'}{bedLabel(r) ? ` · ${bedLabel(r)}` : (r.room_type ? ` · ${r.room_type}` : '')}</p>
                            </div>
                            <span style={{ ...s.typeBadge, background: statusColor(r.status).bg, color: statusColor(r.status).color }}>{r.status}</span>
                            {(r.status === 'Active' || r.status === 'Pending') && residentWaitlist[r.id] && ((selected.program || '').toLowerCase() === 'live-outs' || r.level === 4) && (
                              <span style={{ ...s.typeBadge, background: '#fef3c7', color: '#92400e' }}
                                title={`On the ${residentWaitlist[r.id]} waiting list for a bed`}>
                                ⏳ Waiting for a bed
                              </span>
                            )}
                          </div>
                          {r.status === 'Pending' && (
                            <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #c9c9cf' }} onClick={e => e.stopPropagation()}>
                              {r.expected_move_in_date && (
                                <div style={{ marginBottom: '8px', padding: '6px 10px', background: '#ffedd5', borderRadius: '6px', border: '1px solid #f3f3e7' }}>
                                  <span style={{ fontSize: '14px', color: '#52525b' }}>Expected move-in: </span>
                                  <span style={{ fontSize: '14px', color: '#ca8a04', fontWeight: '600' }}>
                                    {new Date(r.expected_move_in_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                                  </span>
                                </div>
                              )}
                              <div style={{ display: 'flex', gap: '8px' }}>
                                <button onClick={e => { e.stopPropagation(); setMoveInModal(r); setMoveInRoomType(r.room_type || 'Double'); setMoveInDate(r.expected_move_in_date || new Date().toISOString().split('T')[0]); setDidNotMoveInMode(false); }}
                                  style={{ background: '#16a34a', border: 'none', color: '#18181b', padding: '7px 16px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600', flex: 2 }}>
                                  ✓ Confirm Move-In
                                </button>
                                <button onClick={e => { e.stopPropagation(); setMoveInModal(r); setDidNotMoveInMode(true); }}
                                  style={{ background: 'transparent', border: '1px solid #fee2e2', color: '#dc2626', padding: '7px 12px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer', fontWeight: '500', flex: 1 }}>
                                  Did Not Move In
                                </button>
                              </div>
                            </div>
                          )}
                          {r.status === 'Active' && (
                            <div style={s.resDetailGrid}>
                              <div style={s.resDetailItem}><span style={s.resDetailLabel}>Start Date</span><span style={s.resDetailVal}>{r.start_date || '—'}</span></div>
                              <div style={s.resDetailItem}><span style={s.resDetailLabel}>Room Type</span><span style={s.resDetailVal}>{r.room_type || '—'}</span></div>
                              <div style={s.resDetailItem}><span style={s.resDetailLabel}>Bed</span><span style={s.resDetailVal}>{bedLabel(r) || 'Not assigned'}</span></div>
                              <div style={s.resDetailItem}><span style={s.resDetailLabel}>Phone</span><span style={s.resDetailVal}>{r.phone || '—'}</span></div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {selected.notes && (
                    <>
                      <p style={{ ...s.sectionLabel, marginTop: '20px' }}>House notes</p>
                      <p style={{ color: '#52525b', fontSize: '14px', lineHeight: '1.6' }}>{selected.notes}</p>
                    </>
                  )}
                </>
              )}

              {activeTab === 'timeline' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <p style={{ ...s.sectionLabel, margin: 0 }}>Timeline</p>
                    <button onClick={() => setShowAddEntry(!showAddEntry)} style={s.smallAddBtn}>{showAddEntry ? 'Cancel' : '+ Add Entry'}</button>
                  </div>
                  {showAddEntry && (
                    <div style={s.miniForm}>
                      <div style={{ marginBottom: '12px' }}>
                        <label style={s.label}>Entry Type *</label>
                        <select value={entryType} onChange={e => handleEntryTypeChange(e.target.value)} style={s.input}>
                          {ENTRY_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </div>
                      {entryType === 'Crisis' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Severity *</label>
                          <div style={{ display: 'flex', gap: '16px' }}>
                            {['Low', 'Medium', 'High'].map(sv => (
                              <label key={sv} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="severity" value={sv} checked={entryForm.severity === sv} onChange={() => setEntryForm(p => ({ ...p, severity: sv }))} />{sv}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'House Inspection' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Result *</label>
                          <div style={{ display: 'flex', gap: '16px' }}>
                            {['Pass', 'Fail'].map(opt => (
                              <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="inspection_result" value={opt} checked={entryForm.inspection_result === opt} onChange={() => setEntryForm(p => ({ ...p, inspection_result: opt }))} />{opt}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'Maintenance/Repair' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Status</label>
                          <div style={{ display: 'flex', gap: '16px' }}>
                            {['Reported', 'In Progress', 'Completed'].map(opt => (
                              <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="maintenance_status" value={opt} checked={entryForm.maintenance_status === opt} onChange={() => setEntryForm(p => ({ ...p, maintenance_status: opt }))} />{opt}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'Maintenance Request' && (
                        <>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={s.label}>Issue Type *</label>
                            <select value={entryForm.issue_type || ''} onChange={e => setEntryForm(p => ({ ...p, issue_type: e.target.value }))} style={s.input}>
                              <option value="">Select issue type...</option>
                              {['Safety & Security', 'Plumbing', 'Electrical', 'HVAC', 'Appliances', 'Other'].map(t => (
                                <option key={t} value={t}>{t}</option>
                              ))}
                            </select>
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={s.label}>Location in house *</label>
                            <input value={entryForm.issue_location || ''} onChange={e => setEntryForm(p => ({ ...p, issue_location: e.target.value }))} style={s.input} placeholder="e.g. Upstairs bathroom, left bedroom..." />
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={s.label}>Previously submitted?</label>
                            <div style={{ display: 'flex', gap: '16px' }}>
                              {['Yes', 'No'].map(opt => (
                                <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                  <input type="radio" name="prev_submitted" value={opt} checked={entryForm.previously_submitted === opt} onChange={() => setEntryForm(p => ({ ...p, previously_submitted: opt }))} />{opt}
                                </label>
                              ))}
                            </div>
                          </div>
                        </>
                      )}
                      {entryType === 'Event Attendance' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Event Name *</label>
                          <input value={entryForm.event_name} onChange={e => setEntryForm(p => ({ ...p, event_name: e.target.value }))} style={s.input} placeholder="e.g. AA Meeting, Community Dinner" />
                        </div>
                      )}
                      {entryType === 'House Check-In' && residents.length > 0 && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Residents</label>
                          {residents.map(r => (
                            <div key={r.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #c9c9cf' }}>
                              <span style={{ color: '#3f3f46', fontSize: '14px' }}>{r.full_name}</span>
                              <div style={{ display: 'flex', gap: '12px' }}>
                                {['Here', 'Not Here'].map(opt => (
                                  <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                    <input type="radio" name={`checkin-${r.id}`} value={opt} checked={residentChecks[r.id]?.value === opt} onChange={() => setResCheck(r.id, opt)} />{opt}
                                  </label>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {entryType === 'Batch UA' && residents.length > 0 && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Results</label>
                          {residents.map(r => (
                            <div key={r.id} style={{ padding: '8px 0', borderBottom: '1px solid #c9c9cf' }}>
                              <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 4px 0' }}>{r.full_name}</p>
                              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                                {['Positive', 'Negative', 'Inconclusive', 'Refused'].map(opt => (
                                  <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                    <input type="radio" name={`ua-${r.id}`} value={opt} checked={residentChecks[r.id]?.value === opt} onChange={() => setResCheck(r.id, opt)} />{opt}
                                  </label>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {entryType === 'Event Attendance' && residents.length > 0 && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={s.label}>Attendance</label>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                            {residents.map(r => (
                              <label key={r.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="checkbox" checked={residentChecks[r.id]?.value === 'Attended'} onChange={e => setResCheck(r.id, e.target.checked ? 'Attended' : '')} />{r.full_name}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'Weekly Reflection' && (
                        <HouseWeeklyReflectionForm entryForm={entryForm} setEntryForm={setEntryForm} />
                      )}
                      <div style={{ marginBottom: '12px' }}>
                        <label style={s.label}>Author</label>
                        <input value={entryForm.author} readOnly style={{ ...s.input, opacity: 0.7, cursor: 'not-allowed' }} />
                      </div>
                      <div style={{ marginBottom: '12px' }}>
                        <label style={s.label}>{entryType === 'Weekly Reflection' ? 'Additional notes (optional)' : 'Notes'}</label>
                        <textarea value={entryForm.notes} onChange={e => setEntryForm(p => ({ ...p, notes: e.target.value }))} style={{ ...s.input, resize: 'vertical' }} rows={3} placeholder="Add any notes..." />
                      </div>
                      <button onClick={saveEntry} style={s.saveBtn}>Save Entry</button>
                    </div>
                  )}
                  {timeline.length === 0 ? <p style={{ color: '#4b5563', fontSize: '14px' }}>No timeline entries yet.</p> : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {timeline.map(entry => (
                        <div key={entry.id} style={s.timelineCard}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: entryColor(entry.entry_type), flexShrink: 0 }} />
                              <span style={{ color: '#18181b', fontSize: '14px', fontWeight: '500' }}>{entry.entry_type}</span>
                              {entry.severity && <span style={{ ...s.typeBadge, background: severityColor(entry.severity).bg, color: severityColor(entry.severity).color }}>{entry.severity}</span>}
                              {entry.event_name && <span style={{ color: '#2563eb', fontSize: '14px' }}>{entry.event_name}</span>}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span style={{ color: '#52525b', fontSize: '14px' }}>{formatDate(entry.created_at)}</span>
                              <button onClick={() => deleteEntry(entry.id)} style={{ ...s.deleteBtn, padding: '2px 8px', fontSize: '14px' }}>×</button>
                            </div>
                          </div>
                          {entry.latitude && entry.longitude && <LocationPin entryId={entry.id} lat={entry.latitude} lng={entry.longitude} />}
                          {entry.resident_data && entry.resident_data.length > 0 && (
                            <div style={{ marginBottom: '8px' }}>
                              {entry.entry_type === 'House Check-In' && (
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                                  {entry.resident_data.filter(r => r.value).map(r => (
                                    <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 6px', background: '#f7f7f9', borderRadius: '4px' }}>
                                      <span style={{ color: '#52525b', fontSize: '14px' }}>{r.name}</span>
                                      <span style={{ fontSize: '14px', color: r.value === 'Here' ? '#16a34a' : '#dc2626', fontWeight: '600' }}>{r.value}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {entry.entry_type === 'Batch UA' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                  {entry.resident_data.filter(r => r.value).map(r => (
                                    <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 6px', background: '#f7f7f9', borderRadius: '4px' }}>
                                      <span style={{ color: '#52525b', fontSize: '14px' }}>{r.name}</span>
                                      <span style={{ fontSize: '14px', fontWeight: '600', color: r.value === 'Negative' ? '#16a34a' : r.value === 'Positive' ? '#dc2626' : '#c2410c' }}>{r.value}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {entry.entry_type === 'Event Attendance' && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                  {entry.resident_data.filter(r => r.value === 'Attended').map(r => (
                                    <span key={r.id} style={{ ...s.typeBadge, background: '#dbeafe', color: '#2563eb', fontSize: '14px' }}>{r.name}</span>
                                  ))}
                                </div>
                              )}
                              {entry.entry_type === 'House Inspection' && entry.inspection_result && (
                                <span style={{ padding: '3px 10px', borderRadius: '12px', fontSize: '13px', fontWeight: '600', background: entry.inspection_result === 'Pass' ? '#14532d' : '#fee2e2', color: entry.inspection_result === 'Pass' ? '#16a34a' : '#dc2626' }}>
                                  {entry.inspection_result}
                                </span>
                              )}
                              {entry.entry_type === 'Maintenance/Repair' && entry.maintenance_status && (
                                <span style={{ padding: '3px 10px', borderRadius: '12px', fontSize: '13px', fontWeight: '600', background: entry.maintenance_status === 'Completed' ? '#14532d' : entry.maintenance_status === 'In Progress' ? '#78350f' : '#dbeafe', color: entry.maintenance_status === 'Completed' ? '#16a34a' : entry.maintenance_status === 'In Progress' ? '#c2410c' : '#2563eb' }}>
                                  {entry.maintenance_status}
                                </span>
                              )}
                            </div>
                          )}
                          {entry.entry_type === 'Weekly Reflection'
                            ? <HouseWeeklyReflectionCard entry={entry} />
                            : entry.notes && <p style={{ color: '#52525b', fontSize: '14px', margin: '6px 0 0 0', lineHeight: '1.5' }}>{entry.notes}</p>
                          }
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px' }}>
                            <span style={{ color: '#52525b', fontSize: '14px' }}>By {entry.author}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {activeTab === 'rooms' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <p style={{ ...s.sectionLabel, margin: 0 }}>Rooms & beds</p>
                    <button onClick={() => setShowAddRoom(!showAddRoom)} style={s.smallAddBtn}>{showAddRoom ? 'Cancel' : '+ Add Room'}</button>
                  </div>
                  {showAddRoom && (
                    <div style={s.miniForm}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginBottom: '12px' }}>
                        <div><label style={s.label}>Room Name *</label><input value={roomForm.name} onChange={e => setRoomForm(p => ({ ...p, name: e.target.value }))} style={s.input} placeholder="e.g. Room 1" /></div>
                        <div><label style={s.label}>Type</label><select value={roomForm.type} onChange={e => setRoomForm(p => ({ ...p, type: e.target.value }))} style={s.input}><option>Single</option><option>Double</option><option>Triple</option></select></div>
                        <div><label style={s.label}>Beds</label><input type="number" value={roomForm.beds} onChange={e => setRoomForm(p => ({ ...p, beds: e.target.value }))} style={s.input} /></div>
                      </div>
                      <button onClick={addRoom} style={s.saveBtn}>Save Room</button>
                    </div>
                  )}
                  {rooms.length === 0 ? <p style={{ color: '#4b5563', fontSize: '14px' }}>No rooms added yet.</p> : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {rooms.map(r => (
                        <div key={r.id} style={{ ...s.roomRow, flexDirection: 'column', alignItems: 'stretch', gap: '10px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                            <div style={{ flex: 1 }}>
                              <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '500', margin: 0 }}>{r.name}</p>
                              <p style={{ color: '#4b5563', fontSize: '14px', margin: '2px 0 0 0' }}>{r.type} · {r.beds} bed{r.beds !== 1 ? 's' : ''}</p>
                            </div>
                            <button onClick={() => deleteRoom(r.id)} style={s.deleteBtn}>Remove</button>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            {Array.from({ length: r.beds || 0 }, (_, i) => i + 1).map(bedNum => {
                              const occupant = residents.find(res => res.room_id === r.id && res.bed_number === bedNum);
                              return (
                                <div key={bedNum} style={{ display: 'flex', alignItems: 'center', gap: '10px', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '8px', padding: '6px 10px' }}>
                                  <span style={{ fontSize: '13px', color: '#71717a', minWidth: '54px', flexShrink: 0 }}>Bed {bedNum}</span>
                                  {occupant ? (
                                    <>
                                      <span style={{ flex: 1, fontSize: '14px', color: '#18181b', fontWeight: '500' }}>{occupant.full_name}</span>
                                      <button onClick={() => unassignBed(occupant.id)} style={{ ...s.deleteBtn, fontSize: '12px', padding: '3px 10px' }}>Unassign</button>
                                    </>
                                  ) : (
                                    <select
                                      value=""
                                      onChange={e => { if (e.target.value) assignBed(e.target.value, r.id, bedNum); }}
                                      style={{ ...s.input, flex: 1, padding: '6px 10px', fontSize: '13px' }}
                                    >
                                      <option value="">— Empty · assign resident —</option>
                                      {residents.filter(res => !(res.room_id && res.bed_number)).map(res => (
                                        <option key={res.id} value={res.id}>{res.full_name}</option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {activeTab === 'calendar' && (
                <HouseCalendarTab houseId={selected.id} houseType={selected.type} />
              )}

                            {activeTab === 'forms' && (
                <FormsTab houseId={selected.id} houseName={selected.name} currentUser={user}
                  onReviewed={() => fetchFormsPendingCount(selected.id)} />
              )}

              {activeTab === 'chores' && (
                <ChoreRotationTab houseId={selected.id} houseName={selected.name} residents={residents} currentUser={user} />
              )}

              {activeTab === 'messages' && (
                canSeeHouseChat ? (
                  <HouseChatTab houseId={selected.id} houseName={selected.name} user={user} />
                ) : (
                  <p style={{ color: '#6b7280', fontSize: '14px' }}>You don't have access to this house's chat.</p>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirm Move-In modal */}
      {moveInModal && (
        <div style={{ ...s.overlay, zIndex: 2000 }} onClick={() => { setMoveInModal(null); setMoveInDate(''); setDidNotMoveInMode(false); setDidNotMoveInReason(''); }}>
          <div style={{ background: '#ffffff', borderRadius: '16px', border: '1px solid #c9c9cf', width: '100%', maxWidth: '400px', marginTop: '120px', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #c9c9cf' }}>
              <h3 style={{ color: '#18181b', margin: 0, fontSize: '16px' }}>{didNotMoveInMode ? 'Did Not Move In' : 'Confirm Move-In'}</h3>
              <p style={{ color: '#4b5563', fontSize: '14px', margin: '4px 0 0 0' }}>{moveInModal.full_name}</p>
            </div>
            <div style={{ padding: '20px 24px' }}>
              {!didNotMoveInMode ? (
                <>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={s.label}>Room Type *</label>
                    <select value={moveInRoomType} onChange={e => setMoveInRoomType(e.target.value)} style={s.input}>
                      <option value="Single">Single — $160/week</option>
                      <option value="Double">Double — $135/week</option>
                      <option value="Houseperson">Houseperson — $110/week</option>
                    </select>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={s.label}>Move-In Date *</label>
                    <input type="date" value={moveInDate} onChange={e => setMoveInDate(e.target.value)} style={s.input} />
                    <p style={{ color: '#71717a', fontSize: '12px', margin: '4px 0 0 0' }}>
                      {moveInModal.expected_move_in_date
                        ? "Defaults to the client's expected move-in date, not today — adjust it if they actually moved in on a different day."
                        : 'No expected move-in date was on file, so this defaults to today — adjust it if needed.'}
                    </p>
                  </div>
                  <div style={{ background: '#f7f7f9', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px' }}>
                    <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 6px 0' }}>This will:</p>
                    <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 4px 0' }}>✓ Set status to <strong>Active</strong> with the move-in date above</p>
                    <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 4px 0' }}>✓ Create a <strong>$150 move-in fee</strong> charge</p>
                    <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0 }}>✓ Weekly charges of <strong>{weeklyRateForType(moveInRoomType)}</strong> start next Sunday</p>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', marginBottom: '10px' }}>
                    <button onClick={confirmMoveIn} disabled={savingMoveIn || !moveInDate}
                      style={{ flex: 2, background: '#16a34a', border: 'none', color: '#18181b', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}>
                      {savingMoveIn ? 'Confirming...' : 'Confirm Move-In'}
                    </button>
                    <button onClick={() => setDidNotMoveInMode(true)}
                      style={{ flex: 1, background: 'transparent', border: '1px solid #fee2e2', color: '#dc2626', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '500' }}>
                      Did Not Move In
                    </button>
                  </div>
                  <button onClick={() => { setMoveInModal(null); setMoveInDate(''); }}
                    style={{ width: '100%', background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 12px 0' }}>
                    This will move <strong style={{ color: '#18181b' }}>{moveInModal.full_name}</strong> to Archived status and log the reason in their stays history.
                  </p>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={s.label}>Reason *</label>
                    <textarea
                      value={didNotMoveInReason}
                      onChange={e => setDidNotMoveInReason(e.target.value)}
                      rows={3}
                      placeholder="e.g. Chose another facility, violated terms before move-in, could not be reached..."
                      style={{ ...s.input, resize: 'vertical', height: 'auto', fontFamily: 'inherit' }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '10px' }}>
                    <button onClick={handleDidNotMoveIn} disabled={savingMoveIn}
                      style={{ flex: 1, background: '#fee2e2', border: 'none', color: '#dc2626', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}>
                      {savingMoveIn ? 'Saving...' : 'Confirm Did Not Move In'}
                    </button>
                    <button onClick={() => { setDidNotMoveInMode(false); setDidNotMoveInReason(''); }}
                      style={{ flex: 1, background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}>
                      Back
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


// Suppress unused warning

const s = {
  page: { padding: '32px', fontFamily: "'Inter', 'system-ui', sans-serif", color: '#18181b' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px' },
  title: { fontSize: '24px', fontWeight: '700', margin: 0 },
  sub: { color: '#4b5563', fontSize: '14px', margin: '4px 0 0 0' },
  addBtn: { backgroundColor: '#fee2e2', border: '1px solid #b22222', color: '#b22222', padding: '10px 20px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '500' },
  smallAddBtn: { backgroundColor: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '6px 14px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' },
  addForm: { background: '#f7f7f9', borderRadius: '12px', padding: '20px 24px', marginBottom: '24px', border: '1px solid #c9c9cf' },
  miniForm: { background: '#f7f7f9', borderRadius: '10px', padding: '14px 16px', marginBottom: '16px', border: '1px solid #c9c9cf' },
  addTitle: { color: '#18181b', fontSize: '15px', fontWeight: '600', margin: '0 0 16px 0' },
  grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '16px' },
  label: { display: 'block', color: '#52525b', fontSize: '14px', marginBottom: '4px' },
  input: { width: '100%', backgroundColor: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' },
  saveBtn: { backgroundColor: '#16a34a', border: 'none', color: '#18181b', padding: '10px 24px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' },
  deleteBtn: { backgroundColor: 'transparent', border: '1px solid #dc2626', color: '#dc2626', padding: '4px 10px', borderRadius: '6px', fontSize: '14px', cursor: 'pointer' },
  deleteHouseBtn: { position: 'absolute', bottom: '14px', right: '16px', backgroundColor: '#fee2e2', border: '1px solid #dc2626', color: '#dc2626', width: '12px', height: '12px', borderRadius: '4px', fontSize: '7px', lineHeight: '10px', padding: 0, cursor: 'pointer' },
  viewToggle: { display: 'flex', background: '#f7f7f9', borderRadius: '8px', border: '1px solid #c9c9cf', overflow: 'hidden' },
  toggleBtn: { padding: '8px 16px', border: 'none', background: 'transparent', color: '#52525b', cursor: 'pointer', fontSize: '14px' },
  toggleBtnActive: { background: '#e4e4e8', border: '1px solid #b0b0b7', color: '#3f3f46' },
  houseGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '16px' },
  houseCard: { position: 'relative', background: '#f7f7f9', borderRadius: '12px', padding: '18px 20px', border: '1px solid #c9c9cf', cursor: 'pointer' },
  houseCardTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px' },
  houseName: { color: '#18181b', fontSize: '15px', fontWeight: '600', margin: '0 0 4px 0' },
  houseAddress: { color: '#4b5563', fontSize: '14px', margin: 0 },
  typeBadge: { fontSize: '14px', padding: '3px 8px', borderRadius: '20px', fontWeight: '500', whiteSpace: 'nowrap' },
  bedBar: { height: '4px', background: '#f7f7f9', borderRadius: '2px', marginBottom: '12px', overflow: 'hidden' },
  bedBarFill: (house) => ({ height: '100%', width: `${Math.min((((house.occupied_beds || 0) + (house.pending_count || 0)) / (house.total_beds || 1)) * 100, 100)}%`, background: '#9333ea', borderRadius: '2px' }),
  houseStats: { display: 'flex', gap: '16px', marginBottom: '10px' },
  statItem: { display: 'flex', flexDirection: 'column', gap: '2px' },
  statNum: { fontSize: '18px', fontWeight: '700', color: '#18181b' },
  statLbl: { fontSize: '14px', color: '#4b5563' },
  manager: { color: '#52525b', fontSize: '14px', margin: 0 },
  managerPhone: { color: '#71717a', fontSize: '13px', margin: '2px 0 0 0' },
  houseGroup: { marginBottom: '32px' },
  houseGroupHeader: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', paddingBottom: '10px', borderBottom: '1px solid #c9c9cf' },
  houseGroupName: { fontSize: '16px', fontWeight: '600', color: '#18181b' },
  houseGroupCount: { fontSize: '14px', color: '#4b5563', marginLeft: 'auto' },
  residentTable: { background: '#f7f7f9', borderRadius: '10px', overflow: 'hidden', border: '1px solid #c9c9cf' },
  residentTableHeader: { display: 'flex', padding: '10px 16px', background: '#f7f7f9', fontSize: '14px', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em', gap: '12px' },
  residentTableRow: { display: 'flex', alignItems: 'center', padding: '12px 16px', borderTop: '1px solid #c9c9cf', gap: '12px' },
  overlay: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '24px 16px', zIndex: 1000, overflowY: 'auto' },
  modal: { background: '#ffffff', borderRadius: '16px', border: '1px solid #c9c9cf', width: '100%', maxWidth: '680px', overflow: 'hidden' },
  modalHeader: { display: 'flex', alignItems: 'flex-start', gap: '14px', padding: '20px 24px', borderBottom: '1px solid #c9c9cf' },
  modalName: { fontSize: '20px', fontWeight: '600', margin: 0, color: '#18181b' },
  modalSub: { fontSize: '14px', color: '#4b5563', margin: '4px 0 0 0' },
  closeBtn: { width: '30px', height: '30px', borderRadius: '50%', border: '1px solid #b8b8bf', background: 'transparent', cursor: 'pointer', color: '#52525b', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  tabs: { display: 'flex', borderBottom: '1px solid #c9c9cf', padding: '0 20px' },
  tab: { padding: '10px 16px', fontSize: '14px', cursor: 'pointer', color: '#4b5563', background: 'transparent', border: 'none', borderBottom: '2px solid transparent', whiteSpace: 'nowrap' },
  tabActive: { color: '#18181b', borderBottomColor: '#18181b' },
  modalBody: { padding: '20px 24px', maxHeight: '520px', overflowY: 'auto' },
  sectionLabel: { fontSize: '14px', fontWeight: '500', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 12px 0' },
  residentCard: { background: '#f7f7f9', borderRadius: '10px', padding: '14px 16px', border: '1px solid #c9c9cf' },
  resAvatar: { width: '36px', height: '36px', borderRadius: '50%', background: '#f3e8ff', color: '#9333ea', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', fontWeight: '500', flexShrink: 0 },
  resName: { color: '#18181b', fontSize: '14px', fontWeight: '500', margin: 0 },
  resMeta: { color: '#4b5563', fontSize: '14px', margin: '2px 0 0 0' },
  resDetailGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginTop: '10px' },
  resDetailItem: { display: 'flex', flexDirection: 'column', gap: '2px' },
  resDetailLabel: { fontSize: '13px', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em' },
  resDetailVal: { fontSize: '14px', color: '#3f3f46' },
  roomRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 14px', background: '#f7f7f9', borderRadius: '10px' },
  timelineCard: { background: '#f7f7f9', borderRadius: '10px', padding: '12px 14px', border: '1px solid #c9c9cf' },
};

// ── Chore Rotation Tab ────────────────────────────────────────────────────────
const addDaysISO = (isoDate, days) => {
  const d = new Date(isoDate + 'T12:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
};
const todayISO = () => new Date().toISOString().split('T')[0];

function ChoreRotationTab({ houseId, houseName, residents, currentUser }) {
  const [settings, setSettings] = useState(null);
  const [chores, setChores] = useState([]);
  const [exclusions, setExclusions] = useState([]); // [{ chore_id, client_id }]
  const [assignments, setAssignments] = useState([]);
  const [completionCounts, setCompletionCounts] = useState({}); // assignment_id -> days checked off (read-only)
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [newChoreName, setNewChoreName] = useState('');
  const [newChoreDesc, setNewChoreDesc] = useState('');
  const [addingChore, setAddingChore] = useState(false);
  const [managingExclusionsFor, setManagingExclusionsFor] = useState(null);
  const [reassigningId, setReassigningId] = useState(null);
  const [periodDaysInput, setPeriodDaysInput] = useState(7);

  const activeResidents = residents.filter(r => r.status === 'Active');
  const residentName = (id) => activeResidents.find(r => r.id === id)?.full_name
    || residents.find(r => r.id === id)?.full_name || 'Unknown';

  const exclusionsMap = {};
  exclusions.forEach(e => {
    if (!exclusionsMap[e.chore_id]) exclusionsMap[e.chore_id] = new Set();
    exclusionsMap[e.chore_id].add(e.client_id);
  });

  useEffect(() => { init(); }, [houseId]); // eslint-disable-line react-hooks/exhaustive-deps

  const init = async () => {
    setLoading(true);
    let { data: settingsRow } = await supabase.from('chore_rotation_settings').select('*').eq('house_id', houseId).maybeSingle();
    if (!settingsRow) {
      const { data: created } = await supabase.from('chore_rotation_settings')
        .insert([{ house_id: houseId, period_days: 7, rotation_order: [], queue_pointer: 0 }])
        .select().single();
      settingsRow = created;
    }
    setPeriodDaysInput(settingsRow.period_days);

    const { data: choresData } = await supabase.from('chores').select('*').eq('house_id', houseId).eq('active', true).order('created_at', { ascending: true });
    const { data: exclusionsData } = await supabase.from('chore_exclusions').select('chore_id, client_id')
      .in('chore_id', (choresData || []).map(c => c.id).length ? (choresData || []).map(c => c.id) : ['00000000-0000-0000-0000-000000000000']);

    setChores(choresData || []);
    setExclusions(exclusionsData || []);
    setSettings(settingsRow);

    await ensureCurrentPeriod(settingsRow, choresData || [], exclusionsData || []);
    setLoading(false);
  };

  const buildExclusionsMap = (exclusionsData) => {
    const m = {};
    (exclusionsData || []).forEach(e => {
      if (!m[e.chore_id]) m[e.chore_id] = new Set();
      m[e.chore_id].add(e.client_id);
    });
    return m;
  };

  const generateRotationOrder = (existingOrder, activeRes) => {
    const activeIds = activeRes.map(r => r.id);
    const kept = (existingOrder || []).filter(id => activeIds.includes(id));
    const newcomers = activeIds.filter(id => !kept.includes(id))
      .sort((a, b) => (activeRes.find(r => r.id === a)?.full_name || '').localeCompare(activeRes.find(r => r.id === b)?.full_name || ''));
    return [...kept, ...newcomers];
  };

  const ensureCurrentPeriod = async (settingsRow, choresData, exclusionsData) => {
    const needsNewPeriod = !settingsRow.current_period_end || todayISO() >= settingsRow.current_period_end;
    if (needsNewPeriod) {
      await runRotation(settingsRow, choresData, exclusionsData);
      return;
    }
    // Period is active — just load its assignments, and backfill any active chore that has no assignment yet
    // (covers a chore added mid-period whose ad-hoc assignment didn't get created for some reason)
    const { data: existingAssignments } = await supabase.from('chore_assignments').select('*')
      .eq('house_id', houseId).eq('period_start', settingsRow.current_period_start);
    const missing = choresData.filter(c => !(existingAssignments || []).some(a => a.chore_id === c.id));
    let pointer = settingsRow.queue_pointer;
    const order = settingsRow.rotation_order || [];
    const usedThisPeriod = new Set((existingAssignments || []).filter(a => a.client_id).map(a => a.client_id));
    const exMap = buildExclusionsMap(exclusionsData);
    const newRows = [];
    for (const chore of missing) {
      const { assignee, nextPointer } = pickAssignee(order, pointer, usedThisPeriod, exMap[chore.id] || new Set());
      pointer = nextPointer;
      if (assignee) usedThisPeriod.add(assignee);
      newRows.push({
        house_id: houseId, chore_id: chore.id, client_id: assignee,
        period_start: settingsRow.current_period_start, period_end: settingsRow.current_period_end,
        status: 'pending', is_manual: false,
      });
    }
    if (newRows.length) {
      await supabase.from('chore_assignments').insert(newRows);
      await supabase.from('chore_rotation_settings').update({ queue_pointer: pointer, updated_at: new Date().toISOString() }).eq('house_id', houseId);
      setSettings(prev => ({ ...prev, queue_pointer: pointer }));
    }
    await loadAssignments(settingsRow.current_period_start);
  };

  // Walk the rotation queue (starting at `pointer`) for one eligible resident: not excluded from this
  // chore, and not already used this period. Falls back to the least-used eligible resident if everyone
  // eligible already has a chore this period (more chores than residents).
  const pickAssignee = (order, pointer, usedThisPeriod, excludedSet, usageCounts = {}) => {
    if (!order || order.length === 0) return { assignee: null, nextPointer: pointer };
    const len = order.length;
    const start = ((pointer % len) + len) % len;
    const queue = [...order.slice(start), ...order.slice(0, start)];
    let assignee = queue.find(id => !usedThisPeriod.has(id) && !excludedSet.has(id));
    if (!assignee) {
      const eligible = queue.filter(id => !excludedSet.has(id));
      if (eligible.length > 0) {
        assignee = eligible.reduce((best, id) => (usageCounts[id] || 0) < (usageCounts[best] || 0) ? id : best, eligible[0]);
      }
    }
    const usedIndex = assignee ? order.indexOf(assignee) : -1;
    const nextPointer = usedIndex >= 0 ? (usedIndex + 1) % len : pointer;
    return { assignee: assignee || null, nextPointer };
  };

  const runRotation = async (settingsRow, choresData, exclusionsData) => {
    setRotating(true);
    const order = generateRotationOrder(settingsRow.rotation_order, activeResidents);
    const exMap = buildExclusionsMap(exclusionsData);
    const usedThisPeriod = new Set();
    const usageCounts = {};
    let pointer = settingsRow.queue_pointer || 0;
    const assignedList = [];

    for (const chore of choresData) {
      const { assignee, nextPointer } = pickAssignee(order, pointer, usedThisPeriod, exMap[chore.id] || new Set(), usageCounts);
      pointer = nextPointer;
      if (assignee) {
        usedThisPeriod.add(assignee);
        usageCounts[assignee] = (usageCounts[assignee] || 0) + 1;
      }
      assignedList.push({ chore_id: chore.id, client_id: assignee });
    }

    const periodStart = settingsRow.current_period_end || todayISO();
    const periodEnd = addDaysISO(periodStart, settingsRow.period_days);

    await supabase.from('chore_rotation_settings').update({
      rotation_order: order, queue_pointer: pointer,
      current_period_start: periodStart, current_period_end: periodEnd,
      updated_at: new Date().toISOString(),
    }).eq('house_id', houseId);

    if (assignedList.length) {
      await supabase.from('chore_assignments').insert(assignedList.map(a => ({
        house_id: houseId, chore_id: a.chore_id, client_id: a.client_id,
        period_start: periodStart, period_end: periodEnd, status: 'pending', is_manual: false,
      })));
    }

    const newSettings = { ...settingsRow, rotation_order: order, queue_pointer: pointer, current_period_start: periodStart, current_period_end: periodEnd };
    setSettings(newSettings);
    await loadAssignments(periodStart);
    setRotating(false);
  };

  const loadAssignments = async (periodStart) => {
    const { data } = await supabase.from('chore_assignments').select('*').eq('house_id', houseId).eq('period_start', periodStart);
    const rows = data || [];
    setAssignments(rows);
    await loadCompletionCounts(rows.map(a => a.id));
  };

  const handleAddChore = async () => {
    if (!newChoreName.trim()) return;
    setAddingChore(true);
    const { data: newChore, error } = await supabase.from('chores')
      .insert([{ house_id: houseId, name: newChoreName.trim(), description: newChoreDesc.trim() || null, active: true }])
      .select().single();
    if (error) { alert('Error adding chore: ' + error.message); setAddingChore(false); return; }

    const updatedChores = [...chores, newChore];
    setChores(updatedChores);
    setNewChoreName(''); setNewChoreDesc('');

    // If a period is already running, hand this chore to whoever's turn it is right now —
    // everyone else keeps what they already have, and the schedule doesn't restart.
    if (settings?.current_period_end && todayISO() < settings.current_period_end) {
      const usedThisPeriod = new Set(assignments.filter(a => a.client_id).map(a => a.client_id));
      const { assignee, nextPointer } = pickAssignee(settings.rotation_order, settings.queue_pointer, usedThisPeriod, exclusionsMap[newChore.id] || new Set());
      await supabase.from('chore_assignments').insert([{
        house_id: houseId, chore_id: newChore.id, client_id: assignee,
        period_start: settings.current_period_start, period_end: settings.current_period_end,
        status: 'pending', is_manual: false,
      }]);
      await supabase.from('chore_rotation_settings').update({ queue_pointer: nextPointer, updated_at: new Date().toISOString() }).eq('house_id', houseId);
      setSettings(prev => ({ ...prev, queue_pointer: nextPointer }));
      await loadAssignments(settings.current_period_start);
    }
    setAddingChore(false);
  };

  const handleRemoveChore = async (choreId) => {
    if (!window.confirm('Remove this chore? It will stop being assigned in future rotations.')) return;
    await supabase.from('chores').update({ active: false }).eq('id', choreId);
    setChores(prev => prev.filter(c => c.id !== choreId));
  };

  const toggleExclusion = async (choreId, clientId) => {
    const isExcluded = exclusionsMap[choreId]?.has(clientId);
    if (isExcluded) {
      await supabase.from('chore_exclusions').delete().eq('chore_id', choreId).eq('client_id', clientId);
      setExclusions(prev => prev.filter(e => !(e.chore_id === choreId && e.client_id === clientId)));
    } else {
      await supabase.from('chore_exclusions').insert([{ chore_id: choreId, client_id: clientId }]);
      setExclusions(prev => [...prev, { chore_id: choreId, client_id: clientId }]);
    }
  };

  const handleReassign = async (assignmentId, newClientId) => {
    await supabase.from('chore_assignments').update({ client_id: newClientId || null, is_manual: true }).eq('id', assignmentId);
    setAssignments(prev => prev.map(a => a.id === assignmentId ? { ...a, client_id: newClientId || null, is_manual: true } : a));
    setReassigningId(null);
  };

  // Read-only: how many days each assignment has been checked off by the resident so far this
  // period. Staff can see progress but never mark chores done — only the resident does that.
  const loadCompletionCounts = async (assignmentIds) => {
    if (!assignmentIds.length) { setCompletionCounts({}); return; }
    const { data } = await supabase.from('chore_completions').select('assignment_id').in('assignment_id', assignmentIds);
    const counts = {};
    (data || []).forEach(c => { counts[c.assignment_id] = (counts[c.assignment_id] || 0) + 1; });
    setCompletionCounts(counts);
  };

  const savePeriodDays = async () => {
    const days = parseInt(periodDaysInput) || 7;
    await supabase.from('chore_rotation_settings').update({ period_days: days, updated_at: new Date().toISOString() }).eq('house_id', houseId);
    setSettings(prev => ({ ...prev, period_days: days }));
  };

  if (loading) return <p style={{ color: '#6b7280', fontSize: '14px' }}>Loading chore rotation...</p>;

  const fmtD = (d) => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

  return (
    <div>
      {/* Rotation settings */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '18px', padding: '12px 14px', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px' }}>
        <div>
          <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: '0 0 2px' }}>
            Current period: {fmtD(settings?.current_period_start)} → {fmtD(settings?.current_period_end)}
          </p>
          <p style={{ color: '#6b7280', fontSize: '12px', margin: 0 }}>Rotates automatically when the period ends.</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ color: '#52525b', fontSize: '13px' }}>Rotate every</label>
          <input type="number" min="1" value={periodDaysInput} onChange={e => setPeriodDaysInput(e.target.value)}
            onBlur={savePeriodDays}
            style={{ width: '56px', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '6px', padding: '5px 8px', color: '#18181b', fontSize: '13px', textAlign: 'center' }} />
          <span style={{ color: '#52525b', fontSize: '13px' }}>days</span>
        </div>
      </div>

      {/* Chore list */}
      <div style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <p style={s.sectionLabel}>Chores ({chores.length})</p>
        </div>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '14px', flexWrap: 'wrap' }}>
          <input value={newChoreName} onChange={e => setNewChoreName(e.target.value)} placeholder="New chore name (e.g. Kitchen)"
            style={{ flex: '1 1 200px', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '9px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
          <input value={newChoreDesc} onChange={e => setNewChoreDesc(e.target.value)} placeholder="Notes (optional)"
            style={{ flex: '1 1 200px', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '9px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
          <button onClick={handleAddChore} disabled={addingChore || !newChoreName.trim()}
            style={{ background: '#dbeafe', border: '1px solid #2563eb', color: '#2563eb', padding: '9px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: '600', cursor: 'pointer' }}>
            {addingChore ? 'Adding...' : '+ Add Chore'}
          </button>
        </div>
        {chores.length === 0 ? (
          <p style={{ color: '#71717a', fontSize: '13px', fontStyle: 'italic' }}>No chores set up yet — add one above.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {chores.map(chore => {
              const excludedIds = exclusionsMap[chore.id] || new Set();
              return (
                <div key={chore.id} style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', padding: '10px 14px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                    <div>
                      <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: 0 }}>{chore.name}</p>
                      {chore.description && <p style={{ color: '#6b7280', fontSize: '12px', margin: '2px 0 0' }}>{chore.description}</p>}
                      {excludedIds.size > 0 && (
                        <p style={{ color: '#c2410c', fontSize: '12px', margin: '4px 0 0' }}>
                          Excluded: {[...excludedIds].map(residentName).join(', ')}
                        </p>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                      <button onClick={() => setManagingExclusionsFor(managingExclusionsFor === chore.id ? null : chore.id)}
                        style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', borderRadius: '6px', padding: '5px 10px', fontSize: '12px', cursor: 'pointer' }}>
                        Exclusions
                      </button>
                      <button onClick={() => handleRemoveChore(chore.id)}
                        style={{ background: 'transparent', border: '1px solid #fee2e2', color: '#dc2626', borderRadius: '6px', padding: '5px 10px', fontSize: '12px', cursor: 'pointer' }}>
                        Remove
                      </button>
                    </div>
                  </div>
                  {managingExclusionsFor === chore.id && (
                    <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #c9c9cf', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {activeResidents.length === 0 && <p style={{ color: '#71717a', fontSize: '12px' }}>No active residents.</p>}
                      {activeResidents.map(r => {
                        const isExcluded = excludedIds.has(r.id);
                        return (
                          <button key={r.id} onClick={() => toggleExclusion(chore.id, r.id)}
                            style={{
                              padding: '5px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: '600', cursor: 'pointer',
                              border: `1px solid ${isExcluded ? '#fee2e2' : '#b8b8bf'}`,
                              background: isExcluded ? '#fee2e2' : '#f7f7f9',
                              color: isExcluded ? '#dc2626' : '#52525b',
                            }}>
                            {isExcluded ? '✗ ' : ''}{r.full_name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* This period's assignments */}
      <div style={{ borderTop: '1px solid #cfcfd4', paddingTop: '20px' }}>
        <p style={s.sectionLabel}>This Period's Assignments</p>
        {rotating ? (
          <p style={{ color: '#6b7280', fontSize: '14px' }}>Generating this period's assignments...</p>
        ) : chores.length === 0 ? (
          <p style={{ color: '#71717a', fontSize: '13px', fontStyle: 'italic' }}>Add a chore above to start the rotation.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {chores.map(chore => {
              const assignment = assignments.find(a => a.chore_id === chore.id);
              if (!assignment) return null;
              const unfilled = !assignment.client_id;
              const doneCount = completionCounts[assignment.id] || 0;
              const elapsedEnd = settings?.current_period_end && settings.current_period_end < todayISO() ? settings.current_period_end : todayISO();
              const totalDaysSoFar = settings?.current_period_start
                ? Math.max(Math.round((new Date(elapsedEnd + 'T12:00:00') - new Date(settings.current_period_start + 'T12:00:00')) / 86400000) + 1, 0)
                : 0;
              const totalPeriodDays = settings?.current_period_start && settings?.current_period_end
                ? Math.max(Math.round((new Date(settings.current_period_end + 'T12:00:00') - new Date(settings.current_period_start + 'T12:00:00')) / 86400000) + 1, 0)
                : 0;
              return (
                <div key={chore.id} style={{
                  background: '#ffffff', borderRadius: '10px', padding: '12px 14px',
                  border: `1px solid ${unfilled ? '#fee2e2' : '#c9c9cf'}`,
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                    <div>
                      <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: '0 0 3px' }}>{chore.name}</p>
                      {unfilled ? (
                        <p style={{ color: '#dc2626', fontSize: '13px', fontWeight: '600', margin: 0 }}>⚠ Unfilled — no eligible resident</p>
                      ) : (
                        <p style={{ color: '#52525b', fontSize: '13px', margin: 0 }}>{residentName(assignment.client_id)}</p>
                      )}
                      <div style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
                        {!unfilled && (
                          <span style={{ background: '#dbeafe', color: '#2563eb', fontSize: '11px', fontWeight: '700', padding: '2px 8px', borderRadius: '10px' }}>
                            {doneCount}/{totalDaysSoFar} days done{totalPeriodDays ? ` (${totalPeriodDays}-day period, checked daily)` : ''}
                          </span>
                        )}
                        {assignment.is_manual && <span style={{ background: '#ffedd5', color: '#c2410c', fontSize: '11px', fontWeight: '700', padding: '2px 8px', borderRadius: '10px' }}>Manually changed</span>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button onClick={() => setReassigningId(reassigningId === assignment.id ? null : assignment.id)}
                        style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', borderRadius: '6px', padding: '5px 10px', fontSize: '12px', cursor: 'pointer' }}>
                        Reassign
                      </button>
                    </div>
                  </div>
                  {reassigningId === assignment.id && (
                    <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #c9c9cf', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      <button onClick={() => handleReassign(assignment.id, null)}
                        style={{ padding: '5px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: '600', cursor: 'pointer', border: '1px solid #fecaca', background: '#fee2e2', color: '#dc2626' }}>
                        Unassign
                      </button>
                      {activeResidents.map(r => (
                        <button key={r.id} onClick={() => handleReassign(assignment.id, r.id)}
                          style={{
                            padding: '5px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: '600', cursor: 'pointer',
                            border: `1px solid ${assignment.client_id === r.id ? '#2563eb' : '#b8b8bf'}`,
                            background: assignment.client_id === r.id ? '#dbeafe' : '#f7f7f9',
                            color: assignment.client_id === r.id ? '#2563eb' : '#52525b',
                          }}>
                          {r.full_name}{exclusionsMap[chore.id]?.has(r.id) ? ' (excluded)' : ''}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Forms Tab (Walkthroughs / Move-Out / Overnight, split into clear sub-sections) ──
function FormsTab({ houseId, houseName, currentUser, onReviewed }) {
  const [subTab, setSubTab] = useState('walkthroughs');
  const [counts, setCounts] = useState({ moveOut: 0, overnight: 0 });

  const fetchCounts = useCallback(async () => {
    const [{ count: moveOutCount }, { count: overnightCount }] = await Promise.all([
      supabase.from('move_out_requests').select('id', { count: 'exact', head: true }).eq('house_id', houseId).eq('status', 'pending'),
      supabase.from('overnight_requests').select('id', { count: 'exact', head: true }).eq('house_id', houseId).eq('status', 'pending'),
    ]);
    setCounts({ moveOut: moveOutCount || 0, overnight: overnightCount || 0 });
  }, [houseId]);

  useEffect(() => { fetchCounts(); }, [houseId, fetchCounts]);

  const handleReviewed = () => {
    fetchCounts();
    if (onReviewed) onReviewed();
  };

  const SUB_TABS = [
    { id: 'walkthroughs', label: '📋 Walkthroughs' },
    { id: 'moveout', label: '🚪 Move-Out Requests', count: counts.moveOut },
    { id: 'overnight', label: '🌙 Overnight Passes', count: counts.overnight },
  ];

  return (
    <div>
      <div style={{ display: 'flex', gap: '8px', marginBottom: '22px', paddingBottom: '16px', borderBottom: '1px solid #c9c9cf', flexWrap: 'wrap' }}>
        {SUB_TABS.map(t => (
          <button key={t.id} onClick={() => setSubTab(t.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: '7px',
              padding: '9px 16px', borderRadius: '9px', cursor: 'pointer',
              fontSize: '14px', fontWeight: '600', whiteSpace: 'nowrap',
              background: subTab === t.id ? '#fee2e2' : '#ffffff',
              border: subTab === t.id ? '1px solid #b22222' : '1px solid transparent',
              color: subTab === t.id ? '#b22222' : '#4b5563',
              transition: 'background 0.15s, color 0.15s',
            }}>
            {t.label}
            {!!t.count && (
              <span style={{
                background: '#fee2e2', border: '1px solid #b22222',
                color: '#b22222', fontSize: '11px', fontWeight: '700',
                borderRadius: '10px', padding: '1px 7px', minWidth: '18px', textAlign: 'center',
              }}>
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {subTab === 'walkthroughs' && <HouseWalkthroughTab houseId={houseId} houseName={houseName} currentUser={currentUser} />}
      {subTab === 'moveout' && <MoveOutRequestsTab houseId={houseId} houseName={houseName} onReviewed={handleReviewed} />}
      {subTab === 'overnight' && <OvernightRequestsTab houseId={houseId} houseName={houseName} onReviewed={handleReviewed} />}
    </div>
  );
}

function HouseWalkthroughTab({ houseId, houseName, currentUser }) {
  const [walkthroughs, setWalkthroughs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [viewingId, setViewingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [walkthroughDate, setWalkthroughDate] = useState(new Date().toISOString().split('T')[0]);
  const [overallResult, setOverallResult] = useState('');
  const [items, setItems] = useState({});
  const [correctiveActions, setCorrectiveActions] = useState('');

  useEffect(() => { fetchWalkthroughs(); }, [houseId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchWalkthroughs = async () => {
    setLoading(true);
    const { data } = await supabase.from('house_walkthroughs').select('*')
      .eq('house_id', houseId).order('walkthrough_date', { ascending: false });
    setWalkthroughs(data || []);
    setLoading(false);
  };

  const toggleItem = (itemId) => {
    setItems(prev => ({ ...prev, [itemId]: { ...prev[itemId], ok: !prev[itemId]?.ok } }));
  };

  const setItemNote = (itemId, note) => {
    setItems(prev => ({ ...prev, [itemId]: { ...prev[itemId], notes: note } }));
  };

  const score = Object.values(items).filter(i => i?.ok).length;

  const handleSubmit = async () => {
    if (!overallResult) { alert('Please select an overall result before submitting.'); return; }
    setSaving(true);
    const { error } = await supabase.from('house_walkthroughs').insert([{
      house_id: houseId,
      house_name: houseName,
      submitted_by: currentUser?.email || '',
      walkthrough_date: walkthroughDate,
      overall_result: overallResult,
      items,
      corrective_actions: correctiveActions,
      score,
      total_items: TOTAL_WALKTHROUGH_ITEMS,
    }]);
    if (error) { alert('Error saving walkthrough: ' + error.message); setSaving(false); return; }
    setShowForm(false);
    setItems({});
    setOverallResult('');
    setCorrectiveActions('');
    setWalkthroughDate(new Date().toISOString().split('T')[0]);
    fetchWalkthroughs();
    setSaving(false);
  };

  const generateWalkthroughPDF = (w) => {
    const fmtDate = (d) => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '—';
    const resultLabel = w.overall_result === 'meets_standard' ? 'Meets Standard' : w.overall_result === 'needs_improvement' ? 'Needs Improvement' : 'Not Acceptable — Corrective Action Required';
    const resultColor = w.overall_result === 'meets_standard' ? '#16a34a' : w.overall_result === 'needs_improvement' ? '#d97706' : '#dc2626';
    const itemsData = w.items || {};
    const sectionsHtml = WALKTHROUGH_SECTIONS.map(sec => `
      <div style="margin-bottom:20px;">
        <div style="background:#dbeafe;color:#18181b;padding:8px 12px;font-size:13px;font-weight:700;border-radius:4px;margin-bottom:8px;">${sec.section}</div>
        <table width="100%" style="border-collapse:collapse;font-size:13px;">
          <thead><tr>
            <th style="width:50px;padding:6px 8px;background:#f5f5f5;border:1px solid #3f3f46;text-align:center;">OK</th>
            <th style="width:60px;padding:6px 8px;background:#f5f5f5;border:1px solid #3f3f46;text-align:center;">Std.</th>
            <th style="padding:6px 8px;background:#f5f5f5;border:1px solid #3f3f46;">Item</th>
            <th style="width:200px;padding:6px 8px;background:#f5f5f5;border:1px solid #3f3f46;">Notes</th>
          </tr></thead>
          <tbody>
            ${sec.items.map(item => `<tr>
              <td style="padding:7px 8px;border:1px solid #3f3f46;text-align:center;font-size:16px;">${itemsData[item.id]?.ok ? '✓' : ''}</td>
              <td style="padding:7px 8px;border:1px solid #3f3f46;text-align:center;color:#71717a;">${item.std}</td>
              <td style="padding:7px 8px;border:1px solid #3f3f46;">${item.text}</td>
              <td style="padding:7px 8px;border:1px solid #3f3f46;color:#71717a;">${itemsData[item.id]?.notes || ''}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>House Walkthrough — ${w.house_name}</title>
    <style>
      body { font-family: Arial, sans-serif; margin: 40px; color: #f4f4f6; font-size: 14px; }
      .print-btn { position: fixed; top: 16px; right: 16px; padding: 10px 20px; background: #dbeafe; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
      @media print { .print-btn { display: none; } }
    </style></head><body>
    <button class="print-btn" onclick="window.print()">⬇ Print / Save PDF</button>
    <div style="text-align:right;font-size:11px;color:#6b7280;margin-bottom:4px;">INTERNAL USE ONLY — Staff / House Manager Walkthrough</div>
    <h2 style="text-align:center;margin:0 0 4px;">House Walkthrough Checklist</h2>
    <p style="text-align:center;font-style:italic;color:#71717a;margin:0 0 20px;font-size:13px;">Physical Environment — NARR Standard 3.0, Domain 2 (Standards 14–19)</p>
    <p><strong>Address:</strong> ${w.house_name}</p>
    <p><strong>House Manager:</strong> ${w.submitted_by}</p>
    <p><strong>Date of Walkthrough:</strong> ${fmtDate(w.walkthrough_date)}</p>
    <p style="margin:12px 0;"><strong>Result:</strong> <span style="color:${resultColor};font-weight:700;">${resultLabel}</span></p>
    <p style="margin:0 0 20px;"><strong>Score:</strong> ${w.score} / ${w.total_items} items checked OK (${Math.round((w.score / w.total_items) * 100)}%)</p>
    ${sectionsHtml}
    ${w.corrective_actions ? `<div style="margin-top:20px;"><strong>Corrective Actions Needed:</strong><p style="margin-top:8px;line-height:1.6;">${w.corrective_actions}</p></div>` : ''}
    <div style="margin-top:40px;border-top:1px solid #52525b;padding-top:16px;display:flex;gap:60px;">
      <div><strong>House Manager Signature:</strong> _____________________________</div>
      <div><strong>Date:</strong> _________________</div>
    </div>
    </body></html>`;

    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
  };

  const viewingWalkthrough = walkthroughs.find(w => w.id === viewingId);

  const resultBadge = (result) => {
    const map = {
      meets_standard: { label: 'Meets Standard', bg: '#14532d', color: '#16a34a' },
      needs_improvement: { label: 'Needs Improvement', bg: '#ffedd5', color: '#c2410c' },
      not_acceptable: { label: 'Not Acceptable', bg: '#fee2e2', color: '#dc2626' },
    };
    const r = map[result] || { label: result, bg: '#c9c9cf', color: '#52525b' };
    return <span style={{ background: r.bg, color: r.color, fontSize: '11px', fontWeight: '700', padding: '3px 8px', borderRadius: '10px', whiteSpace: 'nowrap' }}>{r.label}</span>;
  };

  if (showForm) return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h3 style={{ color: '#18181b', margin: 0, fontSize: '16px', fontWeight: '600' }}>New House Walkthrough</h3>
        <button onClick={() => setShowForm(false)} style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', borderRadius: '7px', padding: '5px 12px', cursor: 'pointer', fontSize: '13px' }}>Cancel</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '20px' }}>
        <div>
          <label style={{ display: 'block', fontSize: '12px', color: '#52525b', marginBottom: '4px' }}>Date of Walkthrough</label>
          <input type="date" value={walkthroughDate} onChange={e => setWalkthroughDate(e.target.value)}
            style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '9px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: '12px', color: '#52525b', marginBottom: '4px' }}>Overall Result</label>
          <select value={overallResult} onChange={e => setOverallResult(e.target.value)}
            style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '9px 12px', color: overallResult ? '#18181b' : '#71717a', fontSize: '14px', boxSizing: 'border-box' }}>
            <option value="">Select result...</option>
            <option value="meets_standard">Meets Standard</option>
            <option value="needs_improvement">Needs Improvement</option>
            <option value="not_acceptable">Not Acceptable — Corrective Action Required</option>
          </select>
        </div>
      </div>
      <div style={{ marginBottom: '16px', padding: '10px 14px', background: '#ffffff', borderRadius: '8px', border: '1px solid #c9c9cf' }}>
        <p style={{ color: '#52525b', fontSize: '13px', margin: 0 }}>
          Progress: <span style={{ color: '#18181b', fontWeight: '600' }}>{score} / {TOTAL_WALKTHROUGH_ITEMS}</span> items checked OK
          &nbsp;·&nbsp; <span style={{ color: score === TOTAL_WALKTHROUGH_ITEMS ? '#16a34a' : '#c2410c' }}>{Math.round((score / TOTAL_WALKTHROUGH_ITEMS) * 100)}%</span>
        </p>
      </div>
      {WALKTHROUGH_SECTIONS.map(sec => (
        <div key={sec.section} style={{ marginBottom: '20px' }}>
          <div style={{ background: '#dbeafe', padding: '8px 14px', borderRadius: '6px', marginBottom: '8px' }}>
            <p style={{ color: '#18181b', fontWeight: '700', fontSize: '13px', margin: 0 }}>{sec.section}</p>
          </div>
          {sec.items.map(item => (
            <div key={item.id} style={{ padding: '10px 0', borderBottom: '1px solid #ffffff' }}>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                <button onClick={() => toggleItem(item.id)}
                  style={{ width: '24px', height: '24px', borderRadius: '4px', border: `2px solid ${items[item.id]?.ok ? '#16a34a' : '#b8b8bf'}`, background: items[item.id]?.ok ? '#16a34a' : 'transparent', color: '#18181b', cursor: 'pointer', flexShrink: 0, fontSize: '14px', display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: '2px' }}>
                  {items[item.id]?.ok ? '✓' : ''}
                </button>
                <div style={{ flex: 1 }}>
                  <p style={{ color: '#3f3f46', fontSize: '13px', margin: '0 0 6px', lineHeight: '1.5' }}>
                    <span style={{ color: '#6b7280', fontSize: '11px', marginRight: '6px' }}>[{item.std}]</span>
                    {item.text}
                  </p>
                  <input placeholder="Notes (optional)" value={items[item.id]?.notes || ''}
                    onChange={e => setItemNote(item.id, e.target.value)}
                    style={{ width: '100%', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '6px', padding: '6px 10px', color: '#3f3f46', fontSize: '12px', boxSizing: 'border-box' }} />
                </div>
              </div>
            </div>
          ))}
        </div>
      ))}
      <div style={{ marginBottom: '20px' }}>
        <label style={{ display: 'block', fontSize: '12px', color: '#52525b', marginBottom: '6px' }}>Corrective Actions Needed</label>
        <textarea value={correctiveActions} onChange={e => setCorrectiveActions(e.target.value)} rows={4}
          placeholder="Describe any corrective actions needed..."
          style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 12px', color: '#18181b', fontSize: '14px', resize: 'vertical', fontFamily: "'Inter','system-ui',sans-serif", boxSizing: 'border-box' }} />
      </div>
      <button onClick={handleSubmit} disabled={saving}
        style={{ width: '100%', padding: '12px', background: saving ? '#c9c9cf' : '#dbeafe', border: `1px solid ${saving ? '#b0b0b7' : '#2563eb'}`, borderRadius: '9px', color: saving ? '#71717a' : '#2563eb', fontSize: '15px', fontWeight: '600', cursor: saving ? 'not-allowed' : 'pointer' }}>
        {saving ? 'Saving...' : 'Submit Walkthrough'}
      </button>
    </div>
  );

  if (viewingWalkthrough) return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <div>
          <p style={{ color: '#18181b', fontWeight: '600', margin: '0 0 4px' }}>
            {new Date(viewingWalkthrough.walkthrough_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
          </p>
          <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>By {viewingWalkthrough.submitted_by}</p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={() => generateWalkthroughPDF(viewingWalkthrough)}
            style={{ background: '#dcfce7', border: '1px solid #2a5a2a', color: '#16a34a', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}>
            ⬇ Export PDF
          </button>
          <button onClick={() => setViewingId(null)}
            style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', borderRadius: '7px', padding: '6px 12px', cursor: 'pointer', fontSize: '13px' }}>
            ← Back
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
        {resultBadge(viewingWalkthrough.overall_result)}
        <span style={{ color: '#52525b', fontSize: '13px', alignSelf: 'center' }}>
          Score: <strong style={{ color: '#18181b' }}>{viewingWalkthrough.score} / {viewingWalkthrough.total_items}</strong>
          ({Math.round((viewingWalkthrough.score / viewingWalkthrough.total_items) * 100)}%)
        </span>
      </div>
      {WALKTHROUGH_SECTIONS.map(sec => (
        <div key={sec.section} style={{ marginBottom: '16px' }}>
          <div style={{ background: '#dbeafe', padding: '7px 12px', borderRadius: '6px', marginBottom: '6px' }}>
            <p style={{ color: '#18181b', fontWeight: '700', fontSize: '12px', margin: 0 }}>{sec.section}</p>
          </div>
          {sec.items.map(item => {
            const itemData = viewingWalkthrough.items?.[item.id] || {};
            return (
              <div key={item.id} style={{ display: 'flex', gap: '10px', padding: '7px 0', borderBottom: '1px solid #ffffff', alignItems: 'flex-start' }}>
                <span style={{ fontSize: '14px', flexShrink: 0, width: '20px', color: itemData.ok ? '#16a34a' : '#dc2626' }}>{itemData.ok ? '✓' : '✗'}</span>
                <div style={{ flex: 1 }}>
                  <p style={{ color: itemData.ok ? '#3f3f46' : '#dc2626', fontSize: '13px', margin: 0, lineHeight: '1.5' }}>
                    <span style={{ color: '#71717a', fontSize: '11px', marginRight: '6px' }}>[{item.std}]</span>
                    {item.text}
                  </p>
                  {itemData.notes && <p style={{ color: '#6b7280', fontSize: '12px', margin: '3px 0 0', fontStyle: 'italic' }}>Note: {itemData.notes}</p>}
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {viewingWalkthrough.corrective_actions && (
        <div style={{ marginTop: '16px', padding: '12px 14px', background: '#fee2e2', border: '1px solid #fecaca', borderRadius: '8px' }}>
          <p style={{ color: '#dc2626', fontSize: '12px', fontWeight: '700', margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Corrective Actions Needed</p>
          <p style={{ color: '#dc2626', fontSize: '14px', margin: 0, lineHeight: '1.6' }}>{viewingWalkthrough.corrective_actions}</p>
        </div>
      )}
    </div>
  );

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <p style={{ color: '#18181b', fontWeight: '600', margin: 0, fontSize: '15px' }}>House Walkthroughs</p>
        <button onClick={() => setShowForm(true)}
          style={{ background: '#dbeafe', border: '1px solid #2563eb', color: '#2563eb', padding: '7px 14px', borderRadius: '8px', fontSize: '13px', fontWeight: '600', cursor: 'pointer' }}>
          + New Walkthrough
        </button>
      </div>
      {loading ? <p style={{ color: '#6b7280', fontSize: '14px' }}>Loading...</p> :
        walkthroughs.length === 0 ? (
          <div style={{ padding: '24px 0', textAlign: 'center' }}>
            <p style={{ color: '#6b7280', fontSize: '15px', margin: '0 0 4px' }}>No walkthroughs submitted yet.</p>
            <p style={{ color: '#71717a', fontSize: '13px', margin: 0 }}>Click "+ New Walkthrough" to complete the first one.</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {walkthroughs.map(w => {
              const pct = Math.round((w.score / w.total_items) * 100);
              const fmtD = new Date(w.walkthrough_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
              return (
                <div key={w.id} style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', padding: '12px 14px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                    <div>
                      <p style={{ color: '#18181b', fontWeight: '600', fontSize: '14px', margin: '0 0 2px' }}>{fmtD}</p>
                      <p style={{ color: '#6b7280', fontSize: '12px', margin: 0 }}>By {w.submitted_by}</p>
                    </div>
                    {resultBadge(w.overall_result)}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' }}>
                    <div style={{ flex: 1, height: '6px', background: '#e4e4e8', borderRadius: '3px', overflow: 'hidden' }}>
                      <div style={{ height: '100%', width: `${pct}%`, background: pct >= 90 ? '#16a34a' : pct >= 70 ? '#d97706' : '#dc2626', borderRadius: '3px', transition: 'width 0.3s' }} />
                    </div>
                    <span style={{ color: '#52525b', fontSize: '12px', whiteSpace: 'nowrap' }}>{w.score}/{w.total_items} ({pct}%)</span>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button onClick={() => setViewingId(w.id)}
                      style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', borderRadius: '6px', padding: '5px 12px', fontSize: '12px', cursor: 'pointer' }}>
                      View Full Report
                    </button>
                    <button onClick={() => generateWalkthroughPDF(w)}
                      style={{ background: 'transparent', border: '1px solid #2a5a2a', color: '#16a34a', borderRadius: '6px', padding: '5px 12px', fontSize: '12px', cursor: 'pointer' }}>
                      ⬇ Export PDF
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      }
    </div>
  );
}

function MoveOutRequestsTab({ houseId, houseName, onReviewed }) {
  const { isAdmin, isUpperManagement } = useUser();
  const canReview = isAdmin || isUpperManagement;

  const SUPABASE_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co';
  const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';

  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(null);
  const [reviewing, setReviewing] = useState(null); // { id, action }
  const [reviewNotes, setReviewNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('pending');

  const fetchRequests = useCallback(async () => {
    setLoading(true);
    let q = supabase.from('move_out_requests')
      // Disambiguated to the client_id FK — move_out_requests now has a second FK into
      // clients (incoming_client_id, for the "who's moving into this bed" feature), so an
      // unqualified clients(...) embed became ambiguous and PostgREST silently returned
      // nothing instead of erroring loudly.
      .select('*, clients!client_id(full_name, phone, level)')
      .eq('house_id', houseId)
      .order('created_at', { ascending: false });
    if (filter !== 'all') q = q.eq('status', filter);
    const { data, error } = await q;
    if (error) console.error('Move-out requests fetch error:', error);
    setRequests(data || []);
    setLoading(false);
  }, [houseId, filter]);

  useEffect(() => { fetchRequests(); }, [houseId, filter, fetchRequests]);

  useEffect(() => {
    const channel = supabase.channel(`move_out_requests_${houseId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'move_out_requests', filter: `house_id=eq.${houseId}` },
        () => { fetchRequests(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [houseId, fetchRequests]);

  const handleReview = async (request, action) => {
    setSaving(true);
    const { error } = await supabase.from('move_out_requests').update({
      status: action,
      reviewed_at: new Date().toISOString(),
      review_notes: reviewNotes || null,
    }).eq('id', request.id);

    if (error) { alert('Error: ' + error.message); setSaving(false); return; }

    // Send notifications via edge function
    await fetch(`${SUPABASE_URL}/functions/v1/move-out-request-reviewed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` },
      body: JSON.stringify({
        request_id: request.id,
        client_id: request.client_id,
        house_id: houseId,
        client_name: request.clients?.full_name,
        house_name: houseName,
        action,
        review_notes: reviewNotes || null,
        move_out_date: request.requested_move_out_date,
      }),
    }).catch(err => console.error('Notification error:', err));

    setReviewing(null);
    setReviewNotes('');
    fetchRequests();
    if (onReviewed) onReviewed();
    setSaving(false);
  };

  const LEVEL_REQS = [
    'Completed Thursday Night Alive Sessions', '90 days in house residency',
    'Employed (min. 30 hours/week)', 'Sponsor (min. 4 contacts/week)',
    'Attend 4 AA or NA meetings per week', 'Sunday morning house meeting',
    'Participate in weekly house dinner', 'Zero balance',
    'Complete Step 9 with a sponsor', 'Must have a service position in your home group',
  ];

  const statusColor = (s) => s === 'approved' ? '#16a34a' : s === 'denied' ? '#dc2626' : '#c2410c';
  const statusBg = (s) => s === 'approved' ? '#dcfce7' : s === 'denied' ? '#fee2e2' : '#ffedd5';
  const statusLabel = (s) => s === 'approved' ? '✓ Approved' : s === 'denied' ? '✗ Denied' : '⏳ Pending';

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <p style={s.sectionLabel}>Move-Out Requests</p>
        <div style={{ display: 'flex', gap: '6px' }}>
          {['pending', 'approved', 'denied', 'all'].map(f => (
            <button key={f} onClick={() => setFilter(f)}
              style={{ padding: '5px 12px', borderRadius: '20px', fontSize: '13px', fontWeight: '600', cursor: 'pointer', background: filter === f ? '#fee2e2' : '#f7f7f9', border: filter === f ? '1px solid #b22222' : '1px solid #c9c9cf', color: filter === f ? '#b22222' : '#6b7280' }}>
              {f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p style={{ color: '#6b7280', fontSize: '14px' }}>Loading...</p>
      ) : requests.length === 0 ? (
        <p style={{ color: '#6b7280', fontSize: '14px' }}>No {filter === 'all' ? '' : filter} move-out requests.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {requests.map(r => (
            <div key={r.id} style={{ background: '#ffffff', border: `1px solid ${r.status === 'pending' ? '#fb923c44' : '#c9c9cf'}`, borderRadius: '10px', overflow: 'hidden' }}>
              {/* Header */}
              <div style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                onClick={() => setExpanded(expanded === r.id ? null : r.id)}>
                <div>
                  <p style={{ margin: 0, color: '#18181b', fontWeight: '600', fontSize: '15px' }}>{r.clients?.full_name}</p>
                  <p style={{ margin: '3px 0 0', color: '#6b7280', fontSize: '13px' }}>
                    Requested: {r.requested_move_out_date ? new Date(r.requested_move_out_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
                    &nbsp;·&nbsp; Submitted: {new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ padding: '4px 10px', borderRadius: '20px', fontSize: '13px', fontWeight: '600', background: statusBg(r.status), color: statusColor(r.status) }}>
                    {statusLabel(r.status)}
                  </span>
                  <span style={{ color: '#71717a', fontSize: '14px' }}>{expanded === r.id ? '▲' : '▼'}</span>
                </div>
              </div>

              {/* Expanded details */}
              {expanded === r.id && (
                <div style={{ borderTop: '1px solid #c9c9cf', padding: '16px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '16px' }}>
                    {[
                      ['Moving To', r.moving_to],
                      ['PO Name', r.po_name || '—'],
                      ['PO Phone', r.po_phone || '—'],
                      ['Change of Address', r.change_of_address ? 'Yes' : 'No'],
                      ['Continuing Level 4', r.continuing_level_4 ? 'Yes' : 'No'],
                      ['All Requirements Met', r.all_requirements_met ? 'Yes' : 'No'],
                      ['Marketing Permission', r.marketing_permission ? 'Yes' : 'No'],
                    ].map(([label, val]) => (
                      <div key={label} style={{ background: '#ffffff', borderRadius: '8px', padding: '10px 12px' }}>
                        <p style={{ margin: '0 0 4px', fontSize: '12px', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{label}</p>
                        <p style={{ margin: 0, fontSize: '14px', color: '#3f3f46' }}>{val || '—'}</p>
                      </div>
                    ))}
                  </div>

                  {/* Requirements checklist */}
                  <p style={{ margin: '0 0 8px', fontSize: '13px', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Requirements Checked Off</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '16px' }}>
                    {LEVEL_REQS.map(req => {
                      const done = (r.requirements_completed || []).includes(req);
                      return (
                        <div key={req} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', background: done ? '#dcfce7' : '#f4f4f6', borderRadius: '6px' }}>
                          <span style={{ color: done ? '#16a34a' : '#b0b0b7', fontSize: '14px' }}>{done ? '✓' : '○'}</span>
                          <span style={{ fontSize: '14px', color: done ? '#16a34a' : '#71717a' }}>{req}</span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Feedback */}
                  {(r.liked || r.disliked || r.other_notes) && (
                    <>
                      {r.liked && <div style={{ marginBottom: '10px' }}><p style={{ margin: '0 0 4px', fontSize: '12px', color: '#71717a', textTransform: 'uppercase' }}>What They Liked</p><p style={{ margin: 0, fontSize: '14px', color: '#52525b', fontStyle: 'italic' }}>{r.liked}</p></div>}
                      {r.disliked && <div style={{ marginBottom: '10px' }}><p style={{ margin: '0 0 4px', fontSize: '12px', color: '#71717a', textTransform: 'uppercase' }}>What They Didn't Like</p><p style={{ margin: 0, fontSize: '14px', color: '#52525b', fontStyle: 'italic' }}>{r.disliked}</p></div>}
                      {r.other_notes && <div style={{ marginBottom: '16px' }}><p style={{ margin: '0 0 4px', fontSize: '12px', color: '#71717a', textTransform: 'uppercase' }}>Other Notes</p><p style={{ margin: 0, fontSize: '14px', color: '#52525b', fontStyle: 'italic' }}>{r.other_notes}</p></div>}
                    </>
                  )}

                  {/* Review notes if already reviewed */}
                  {r.status !== 'pending' && r.review_notes && (
                    <div style={{ background: '#ffffff', borderRadius: '8px', padding: '10px 12px', marginBottom: '12px' }}>
                      <p style={{ margin: '0 0 4px', fontSize: '12px', color: '#71717a', textTransform: 'uppercase' }}>Review Notes</p>
                      <p style={{ margin: 0, fontSize: '14px', color: '#52525b', fontStyle: 'italic' }}>{r.review_notes}</p>
                    </div>
                  )}

                  {/* Approve/Deny actions */}
                  {canReview && r.status === 'pending' && (
                    reviewing?.id === r.id ? (
                      <div>
                        <p style={{ margin: '0 0 8px', fontSize: '14px', color: '#52525b' }}>
                          {reviewing.action === 'approved' ? '✓ Approving' : '✗ Denying'} — add a note (optional):
                        </p>
                        <textarea value={reviewNotes} onChange={e => setReviewNotes(e.target.value)}
                          rows={3} placeholder="Add a note to the resident..."
                          style={{ width: '100%', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '8px', color: '#18181b', fontSize: '14px', padding: '8px 10px', boxSizing: 'border-box', resize: 'none', marginBottom: '10px' }} />
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <button onClick={() => handleReview(r, reviewing.action)} disabled={saving}
                            style={{ flex: 1, padding: '9px', borderRadius: '8px', border: 'none', background: reviewing.action === 'approved' ? '#dcfce7' : '#fee2e2', color: reviewing.action === 'approved' ? '#16a34a' : '#dc2626', fontSize: '14px', fontWeight: '600', cursor: 'pointer', opacity: saving ? 0.6 : 1 }}>
                            {saving ? 'Saving...' : `Confirm ${reviewing.action === 'approved' ? 'Approval' : 'Denial'}`}
                          </button>
                          <button onClick={() => { setReviewing(null); setReviewNotes(''); }}
                            style={{ padding: '9px 16px', borderRadius: '8px', border: '1px solid #c9c9cf', background: 'transparent', color: '#6b7280', fontSize: '14px', cursor: 'pointer' }}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: '10px' }}>
                        <button onClick={() => setReviewing({ id: r.id, action: 'approved' })}
                          style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid #16a34a', background: '#dcfce7', color: '#16a34a', fontSize: '14px', fontWeight: '600', cursor: 'pointer' }}>
                          ✓ Approve
                        </button>
                        <button onClick={() => setReviewing({ id: r.id, action: 'denied' })}
                          style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid #fecaca', background: '#fee2e2', color: '#dc2626', fontSize: '14px', fontWeight: '600', cursor: 'pointer' }}>
                          ✗ Deny
                        </button>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function OvernightRequestsTab({ houseId, houseName, onReviewed }) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('pending');
  const [reviewing, setReviewing] = useState(null);
  const [reviewForm, setReviewForm] = useState({ decision: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const { user } = useUser();

  const fetchRequests = async () => {
    let q = supabase.from('overnight_requests').select('*').eq('house_id', houseId).order('created_at', { ascending: false });
    if (filter !== 'all') q = q.eq('status', filter);
    const { data } = await q;
    setRequests(data || []);
    setLoading(false);
  };

  useEffect(() => { fetchRequests(); }, [houseId, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const channel = supabase.channel(`overnight_requests_${houseId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'overnight_requests', filter: `house_id=eq.${houseId}` },
        () => { fetchRequests(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [houseId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleReview = async (decision) => {
    if (!reviewing) return;
    setSaving(true);
    await supabase.from('overnight_requests').update({
      status: decision,
      review_notes: reviewForm.notes || null,
      reviewed_by: user?.email || null,
      reviewed_at: new Date().toISOString(),
    }).eq('id', reviewing.id);

    // Notify client via in-app notification
    const { data: clientData } = await supabase.from('clients').select('auth_user_id').eq('id', reviewing.client_id).single();
    if (clientData?.auth_user_id) {
      await supabase.from('notifications').insert([{
        user_id: clientData.auth_user_id,
        type: 'overnight_request',
        message: `Your overnight pass request (${new Date(reviewing.departure_datetime).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}) has been ${decision}.${reviewForm.notes ? ` Note: ${reviewForm.notes}` : ''}`,
        read: false,
      }]);
    }

    // If approved, auto-add to the house calendar spanning the overnight dates
    if (decision === 'approved') {
      const startDate = new Date(reviewing.departure_datetime);
      const endDate = new Date(reviewing.return_datetime);
      const calendarEvents = [];
      for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
        calendarEvents.push({
          title: `🌙 ${reviewing.client_name} — Overnight`,
          description: reviewing.reason || null,
          event_date: toYMD(d),
          house_id: houseId,
          is_recurring: false,
          recurrence: 'none',
          created_by: user?.id || null,
        });
      }
      if (calendarEvents.length > 0) {
        await supabase.from('house_events').insert(calendarEvents);
      }
    }

    setReviewing(null);
    setReviewForm({ decision: '', notes: '' });
    setSaving(false);
    fetchRequests();
    if (onReviewed) onReviewed();
  };

  const fmt = (d) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
  const statusColor = (s) => s === 'approved' ? '#16a34a' : s === 'denied' ? '#dc2626' : '#c2410c';
  const statusBg = (s) => s === 'approved' ? '#dcfce7' : s === 'denied' ? '#fee2e2' : '#ffedd5';

  return (
    <div style={{ marginTop: '28px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
        <h4 style={{ color: '#18181b', margin: 0, fontSize: '15px' }}>🌙 Overnight Pass Requests</h4>
        <div style={{ display: 'flex', gap: '6px' }}>
          {['pending', 'approved', 'denied', 'all'].map(f => (
            <button key={f} onClick={() => setFilter(f)}
              style={{ padding: '4px 10px', borderRadius: '6px', fontSize: '12px', cursor: 'pointer', fontWeight: filter === f ? '600' : '400', background: filter === f ? '#fee2e2' : 'transparent', border: filter === f ? '1px solid #b22222' : '1px solid #c9c9cf', color: filter === f ? '#b22222' : '#6b7280', textTransform: 'capitalize' }}>
              {f}
            </button>
          ))}
        </div>
      </div>

      {loading ? <p style={{ color: '#6b7280', fontSize: '14px' }}>Loading...</p>
        : requests.length === 0 ? <p style={{ color: '#71717a', fontSize: '14px', fontStyle: 'italic' }}>No overnight requests found.</p>
        : requests.map(req => (
          <div key={req.id} style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '10px', padding: '14px', marginBottom: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
              <div>
                <p style={{ color: '#18181b', fontWeight: '600', fontSize: '14px', margin: '0 0 3px' }}>{req.client_name}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>
                  {fmt(req.departure_datetime)} → {fmt(req.return_datetime)}
                </p>
              </div>
              <span style={{ padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: '600', background: statusBg(req.status), color: statusColor(req.status), textTransform: 'capitalize' }}>
                {req.status}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
              <div>
                <p style={{ color: '#71717a', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 2px' }}>Reason</p>
                <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0 }}>{req.reason || '—'}</p>
              </div>
              <div>
                <p style={{ color: '#71717a', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 2px' }}>Location</p>
                <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0 }}>{req.location || '—'}</p>
              </div>
              <div>
                <p style={{ color: '#71717a', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 2px' }}>Who Seeing</p>
                <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0 }}>{req.who_seeing || '—'}</p>
              </div>
              <div>
                <p style={{ color: '#71717a', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 2px' }}>Signature</p>
                <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0, fontStyle: 'italic' }}>{req.signature || '—'}</p>
              </div>
            </div>
            {req.review_notes && (
              <p style={{ color: '#52525b', fontSize: '13px', margin: '0 0 10px', padding: '6px 10px', background: '#ffffff', borderRadius: '6px' }}>
                Review note: {req.review_notes}
              </p>
            )}
            {req.status === 'pending' && (
              reviewing?.id === req.id ? (
                <div>
                  <textarea value={reviewForm.notes} onChange={e => setReviewForm(p => ({ ...p, notes: e.target.value }))}
                    placeholder="Optional note to client..." rows={2}
                    style={{ width: '100%', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '6px', color: '#18181b', padding: '8px', fontSize: '14px', resize: 'vertical', marginBottom: '8px', boxSizing: 'border-box', fontFamily: 'inherit' }} />
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button onClick={() => handleReview('approved')} disabled={saving}
                      style={{ flex: 1, background: '#16a34a', border: 'none', color: '#18181b', padding: '8px', borderRadius: '6px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}>
                      ✓ Approve
                    </button>
                    <button onClick={() => handleReview('denied')} disabled={saving}
                      style={{ flex: 1, background: '#fee2e2', border: '1px solid #b22222', color: '#b22222', padding: '8px', borderRadius: '6px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}>
                      ✗ Deny
                    </button>
                    <button onClick={() => setReviewing(null)}
                      style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '8px 14px', borderRadius: '6px', fontSize: '14px', cursor: 'pointer' }}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button onClick={() => { setReviewing(req); setReviewForm({ decision: '', notes: '' }); }}
                  style={{ background: '#dbeafe', border: '1px solid #e7eff3', color: '#2563eb', padding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}>
                  Review Request
                </button>
              )
            )}
          </div>
        ))
      }
    </div>
  );
}

function HouseChatTab({ houseId, houseName, user }) {
  const [conv, setConv] = useState(null);
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [memberProfiles, setMemberProfiles] = useState({});
  const [chatMembers, setChatMembers] = useState([]);
  const [showMembers, setShowMembers] = useState(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const subscriptionRef = useRef(null);

  useEffect(() => {
    let active = true;
    const init = async () => {
      setLoading(true);
      const { data: staffData } = await supabase.from('user_profiles').select('id, full_name, email, role');
      const map = {};
      (staffData || []).forEach(st => { map[st.id] = st; });
      const { data: clientData } = await supabase.from('clients').select('full_name, email, auth_user_id').not('auth_user_id', 'is', null);
      (clientData || []).forEach(c => { if (c.auth_user_id) map[c.auth_user_id] = { full_name: c.full_name, email: c.email, role: 'resident' }; });
      if (active) setMemberProfiles(map);

      let { data: houseConv } = await supabase.from('conversations').select('*').eq('house_id', houseId).maybeSingle();
      if (!houseConv) {
        const { data: created } = await supabase.from('conversations').insert([{ name: houseName, type: 'group', house_id: houseId }]).select().single();
        houseConv = created;
      }
      if (!active || !houseConv) { setLoading(false); return; }
      setConv(houseConv);

      await supabase.from('conversation_members').upsert({
        conversation_id: houseConv.id, user_id: user.id, last_read_at: new Date().toISOString(),
      }, { onConflict: 'conversation_id,user_id' });

      const { data: memberRows } = await supabase.from('conversation_members').select('user_id').eq('conversation_id', houseConv.id);
      const memberList = (memberRows || []).map(m => ({ id: m.user_id, ...map[m.user_id] })).filter(m => m.full_name || m.email);
      if (active) setChatMembers(memberList);

      const { data: msgs } = await supabase.from('messages').select('*').eq('conversation_id', houseConv.id).order('created_at', { ascending: true });
      if (active) setMessages(msgs || []);
      setLoading(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    };
    init();
    return () => { active = false; if (subscriptionRef.current) supabase.removeChannel(subscriptionRef.current); };
  }, [houseId, houseName, user.id]);

  useEffect(() => { // eslint-disable-line react-hooks/exhaustive-deps
    if (!conv) return;
    if (subscriptionRef.current) supabase.removeChannel(subscriptionRef.current);
    const channel = supabase.channel(`house_chat_${conv.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `conversation_id=eq.${conv.id}` },
        (payload) => {
          setMessages(prev => [...prev, payload.new]);
          supabase.from('conversation_members').update({ last_read_at: new Date().toISOString() }).eq('conversation_id', conv.id).eq('user_id', user.id);
        })
      .subscribe();
    subscriptionRef.current = channel;
    return () => { supabase.removeChannel(channel); };
  }, [conv?.id, user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  const getSenderName = (senderId) => {
    if (senderId === user.id) return 'You';
    const profile = memberProfiles[senderId];
    if (profile?.full_name) return profile.full_name;
    if (profile?.email) return profile.email;
    return profile?.role === 'resident' ? 'Resident' : 'Staff';
  };

  const HC_ROLE_LABELS = {
    admin: 'Admin', upper_management: 'Upper Management', head_house_manager: 'Head House Manager',
    house_manager: 'House Manager', parole_officer: 'Parole Officer', kinship_director: 'Kinship Director', resident: 'Resident',
  };
  const roleLabel = (role) => HC_ROLE_LABELS[role] || 'Staff';

  const formatTime = (d) => {
    const date = new Date(d);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const sendMessage = async () => {
    if (!newMessage.trim() || !conv || sending) return;
    setSending(true);
    const body = newMessage.trim();
    setNewMessage('');
    const { error } = await supabase.from('messages').insert([{ conversation_id: conv.id, sender_id: user.id, body }]);
    if (error) { alert('Error sending: ' + error.message); setNewMessage(body); }
    setSending(false);
  };

  if (loading) return <p style={{ color: '#6b7280', fontSize: '14px' }}>Loading chat...</p>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '500px', background: '#ffffff', borderRadius: 10, overflow: 'hidden', border: '1px solid #c9c9cf' }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', padding: '10px 16px', borderBottom: '1px solid #c9c9cf', flexShrink: 0 }}>
        <button onClick={() => setShowMembers(s => !s)}
          style={{ background: showMembers ? '#dbeafe' : '#f7f7f9', border: '1px solid #c9c9cf', color: '#2563eb', borderRadius: '8px', padding: '5px 12px', fontSize: '13px', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' }}>
          👥 {chatMembers.length} member{chatMembers.length === 1 ? '' : 's'}
        </button>
        {showMembers && (
          <div style={{ position: 'absolute', top: '100%', right: '16px', marginTop: '6px', background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.25)', padding: '10px 0', minWidth: '240px', maxHeight: '320px', overflowY: 'auto', zIndex: 50 }}>
            <div style={{ padding: '2px 16px 8px', fontSize: '12px', fontWeight: '700', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #f0f0f0', marginBottom: '4px' }}>
              In {houseName}'s chat
            </div>
            {chatMembers.length === 0 ? (
              <p style={{ padding: '6px 16px', fontSize: '13px', color: '#71717a' }}>No members yet.</p>
            ) : chatMembers.map((m) => (
              <div key={m.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '6px 16px' }}>
                <span style={{ fontSize: '14px', color: '#18181b' }}>{m.id === user.id ? 'You' : (m.full_name || m.email || 'Member')}</span>
                <span style={{ fontSize: '12px', color: m.role === 'resident' ? '#9333ea' : '#2563eb', background: m.role === 'resident' ? '#f3e8ff' : '#dbeafe', borderRadius: '10px', padding: '2px 8px', whiteSpace: 'nowrap' }}>{roleLabel(m.role)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column' }}>
        {messages.length === 0 ? (
          <p style={{ color: '#6b7280', fontSize: '14px', textAlign: 'center', marginTop: '40px' }}>No messages yet. Say hello! 👋</p>
        ) : messages.map((msg, idx) => {
          const isMe = msg.sender_id === user.id;
          const prevMsg = messages[idx - 1];
          const showSender = !isMe && (!prevMsg || prevMsg.sender_id !== msg.sender_id);
          const isGrouped = prevMsg && prevMsg.sender_id === msg.sender_id && new Date(msg.created_at) - new Date(prevMsg.created_at) < 60000;
          return (
            <div key={msg.id} style={{ marginBottom: isGrouped ? '2px' : '12px', display: 'flex', flexDirection: 'column', alignItems: isMe ? 'flex-end' : 'flex-start' }}>
              {showSender && <p style={{ color: '#6b7280', fontSize: '13px', margin: '0 0 3px 8px' }}>{getSenderName(msg.sender_id)}</p>}
              <div style={{ maxWidth: '70%', background: isMe ? '#b22222' : '#c9c9cf', borderRadius: isMe ? '18px 18px 4px 18px' : '18px 18px 18px 4px', padding: '9px 14px' }}>
                <p style={{ color: '#18181b', fontSize: '14px', margin: 0, lineHeight: '1.4', wordBreak: 'break-word' }}>{msg.body}</p>
              </div>
              {!isGrouped && <p style={{ color: '#4b5563', fontSize: '12px', margin: '2px 4px 0 4px' }}>{formatTime(msg.created_at)}</p>}
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      <div style={{ display: 'flex', gap: '10px', padding: '12px 16px', borderTop: '1px solid #c9c9cf', background: '#ffffff', flexShrink: 0 }}>
        <input ref={inputRef} value={newMessage} onChange={e => setNewMessage(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
          placeholder={`Message ${houseName}...`}
          style={{ flex: 1, background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '10px', padding: '10px 14px', color: '#18181b', fontSize: '14px', outline: 'none', boxSizing: 'border-box' }} />
        <button onClick={sendMessage} disabled={!newMessage.trim() || sending}
          style={{ background: newMessage.trim() ? '#b22222' : '#c9c9cf', border: 'none', color: newMessage.trim() ? '#18181b' : '#52525b', padding: '10px 18px', borderRadius: '10px', fontSize: '14px', cursor: newMessage.trim() ? 'pointer' : 'default', fontWeight: '600' }}>
          Send
        </button>
      </div>
    </div>
  );
}

export default Houses;