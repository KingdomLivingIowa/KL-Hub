import { useState, useEffect, useCallback } from 'react';
import { supabase } from './supabaseClient';
import { getCached, setCached } from './dataCache';
import { UserProvider, useUser } from './UserContext';
import Admissions from './Admissions';
import Kinship from './Kinship';
import WaitingList from './WaitingList';
import Clients from './Clients';
import Houses from './Houses';
import UserManagement from './UserManagement';
import Payments from './Payments';
import Messaging from './Messaging';
import Reports from './Reports';
import Calendars from './Calendars';
import Resources from './Resources';
import EmailSettings from './EmailSettings';
import PODashboard from './PODashboard';
import Maintenance from './Maintenance';
import Timesheets from './Timesheets';
import Vouchers from './Vouchers';
import SorGrant from './SorGrant';
import { TimeClockWidget } from './TimeClock';
import klLogo from './kingdom-living-logo.jpg';

const DEFAULT_NOTIF_PREFS = {
  client_status_change: true,
  client_positive_ua: true,
  client_crisis: true,
  client_level_change: true,
  client_weekly_checkin: true,
  vacation_request: true,
  new_application: true,
  weekly_charges: true,
};

const NOTIF_LABELS_MAP = {
  client_status_change: 'Client status changes',
  client_positive_ua: 'Positive UA logged',
  client_crisis: 'Crisis entry logged',
  client_level_change: 'Client level changes',
  client_weekly_checkin: 'Weekly check-in submitted (portal)',
  vacation_request: 'Staff vacation request submitted',
  new_application: 'New application submitted',
  weekly_charges: 'Weekly fees auto-charged',
};

const WAITING_LISTS = [
  'DOC Men', 'Community Men', 'Treatment Men',
  'DOC Women', 'Community Women', 'Treatment Women',
];

// The whole app is styled with inline style objects (no CSS file / media
// queries), so "responsive" here means tracking the window width in state
// and picking different inline styles — same pattern as everything else in
// this codebase, just driven by JS instead of CSS breakpoints.
const MOBILE_BREAKPOINT = 768;
function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= MOBILE_BREAKPOINT);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= MOBILE_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return isMobile;
}

function DashboardHome({ counts, currentUser }) {
  const { isHouseManagerRole, assignedHouseIds } = useUser();
  const isMobile = useIsMobile();

  const [houses, setHouses] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [readAlertKeys, setReadAlertKeys] = useState(new Set());
  const [showReadNotifications, setShowReadNotifications] = useState(false);
  const [waitingListCounts, setWaitingListCounts] = useState({});
  const [openCharges, setOpenCharges] = useState([]);
  const [totalOutstanding, setTotalOutstanding] = useState(0);
  const [loadingDashboard, setLoadingDashboard] = useState(true);

  const fetchDashboardData = useCallback(async (force = false) => {
    // Use cached data for instant render, then refresh in background after 60s
    const cached = getCached('dashboard_main');
    if (cached && !force) {
      setHouses(cached.houses);
      setOpenCharges(cached.charges);
      setTotalOutstanding(cached.outstanding);
      setWaitingListCounts(cached.waitlistCounts);
      setLoadingDashboard(false);
      // Always fetch user-specific data even from cache
      const cachedReadKeys = await fetchReadAlerts();
      fetchAlerts(cachedReadKeys);
      fetchNotifications();
      return;
    }
    setLoadingDashboard(true);
    try {
      const [freshReadKeys] = await Promise.all([
        fetchReadAlerts(),
        fetchHouses(),
        fetchNotifications(),
        fetchWaitingListCounts(),
        fetchOpenCharges(),
      ]);
      fetchAlerts(freshReadKeys);
    } finally {
      setLoadingDashboard(false);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-fetch notifications whenever currentUser becomes available
  useEffect(() => {
    if (currentUser?.id) {
      fetchNotifications();
      fetchReadAlerts();
    }
  }, [currentUser?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Realtime: update notifications instantly when a new one arrives
  useEffect(() => {
    if (!currentUser?.id) return;
    const channel = supabase.channel(`dashboard_notifications_${currentUser.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${currentUser.id}` },
        () => { fetchNotifications(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [currentUser?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchReadAlerts = async () => {
    if (!currentUser?.id) return new Set();
    const { data } = await supabase.from('alert_reads').select('alert_key').eq('user_id', currentUser.id);
    const keys = new Set((data || []).map(r => r.alert_key));
    setReadAlertKeys(keys);
    return keys;
  };

  const markAlertRead = async (alertKey) => {
    if (!currentUser?.id) return;
    await supabase.from('alert_reads').upsert([{ user_id: currentUser.id, alert_key: alertKey }], { onConflict: 'user_id,alert_key' });
    setReadAlertKeys(prev => new Set([...prev, alertKey]));
    setAlerts(prev => prev.filter(a => a.id !== alertKey));
  };

  const fetchNotifications = async () => {
    if (!currentUser?.id) return;
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const { data } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', currentUser.id)
      .gte('created_at', sevenDaysAgo.toISOString())
      .order('created_at', { ascending: false });
    setNotifications(data || []);
  };

  const markNotificationRead = async (id) => {
    await supabase.from('notifications').update({ read: true }).eq('id', id);
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  };

  const markAllNotificationsRead = async () => {
    const unreadIds = notifications.filter(n => !n.read).map(n => n.id);
    if (!unreadIds.length) return;
    await supabase.from('notifications').update({ read: true }).in('id', unreadIds);
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  };

  const fetchWaitingListCounts = async () => {
    const { data } = await supabase.from('waiting_list').select('list_type').eq('status', 'waiting');
    const counts = {};
    WAITING_LISTS.forEach(l => { counts[l] = 0; });
    (data || []).forEach(row => { if (counts[row.list_type] !== undefined) counts[row.list_type]++; });
    setWaitingListCounts(counts);
  };

  const fetchHouses = async () => {
    let query = supabase.from('houses').select('*').order('name');
    if (isHouseManagerRole && assignedHouseIds.length > 0) query = query.in('id', assignedHouseIds);
    const { data: housesData } = await query;
    const { data: clientsData } = await supabase.from('clients').select('house_id, status').in('status', ['Active', 'Pending']);
    const enriched = (housesData || []).map(h => ({
      ...h,
      activeCount: (clientsData || []).filter(c => c.house_id === h.id && c.status === 'Active').length,
      pendingCount: (clientsData || []).filter(c => c.house_id === h.id && c.status === 'Pending').length,
    }));
    setHouses(enriched);
  };

  const fetchAlerts = async (readKeys = readAlertKeys) => {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const iso = sevenDaysAgo.toISOString();

    const { data: crises } = await supabase.from('client_timeline').select('id, severity, created_at, notes, clients(full_name, house_id)').eq('entry_type', 'Crisis').gte('created_at', iso).order('created_at', { ascending: false });
    const filteredCrises = isHouseManagerRole && assignedHouseIds.length > 0
      ? (crises || []).filter(c => assignedHouseIds.includes(c.clients?.house_id))
      : (crises || []);

    const { data: discharges } = await supabase.from('client_timeline').select('id, created_at, notes, clients(full_name, house_id)').eq('entry_type', 'Discharge').gte('created_at', iso).order('created_at', { ascending: false });
    const filteredDischarges = isHouseManagerRole && assignedHouseIds.length > 0
      ? (discharges || []).filter(c => assignedHouseIds.includes(c.clients?.house_id))
      : (discharges || []);

    const now = new Date();
    const dayOfWeek = now.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() + diffToMonday);
    weekStart.setHours(0, 0, 0, 0);

    let clientQuery = supabase.from('clients').select('id, full_name, house_id').eq('status', 'Active');
    if (isHouseManagerRole && assignedHouseIds.length > 0) clientQuery = clientQuery.in('house_id', assignedHouseIds);
    const { data: activeClients } = await clientQuery;

    const { data: checkIns } = await supabase.from('client_timeline').select('client_id').in('entry_type', ['Check-In', 'House Check-In']).gte('created_at', weekStart.toISOString());
    const checkedInIds = new Set((checkIns || []).map(c => c.client_id));
    const noCheckIn = (activeClients || []).filter(c => !checkedInIds.has(c.id));

    const alertList = [
      ...filteredCrises
        .filter(c => !readKeys.has(`alert-crisis-${c.id}`))
        .map(c => ({
          id: `alert-crisis-${c.id}`, type: 'crisis',
          level: c.severity === 'High' ? 'high' : c.severity === 'Medium' ? 'medium' : 'low',
          label: `Crisis — ${c.clients?.full_name || 'Unknown'}`,
          sublabel: c.severity ? `${c.severity} severity` : null,
          time: c.created_at,
        })),
      ...filteredDischarges
        .filter(c => !readKeys.has(`alert-discharge-${c.id}`))
        .map(c => ({
          id: `alert-discharge-${c.id}`, type: 'discharge',
          level: 'high',
          label: `Discharge — ${c.clients?.full_name || 'Unknown'}`,
          sublabel: c.notes ? c.notes.slice(0, 120) : null,
          time: c.created_at,
        })),
      ...(noCheckIn.length > 0 && !readKeys.has('alert-no-checkin') ? [{
        id: 'alert-no-checkin', type: 'no_checkin', level: 'medium',
        label: `${noCheckIn.length} active client${noCheckIn.length !== 1 ? 's' : ''} with no check-in this week`,
        sublabel: noCheckIn.slice(0, 3).map(c => c.full_name).join(', ') + (noCheckIn.length > 3 ? ` +${noCheckIn.length - 3} more` : ''),
        time: null,
      }] : []),
    ];

    setAlerts(alertList);
  };

  const fetchOpenCharges = async () => {
    // Read open charges a page at a time (the database sends at most 1,000 rows per request)
    const data = [];
    for (let from = 0; from < 100000; from += 1000) {
      const { data: page } = await supabase.from('charges').select('id, client_id, amount, amount_paid, due_date, clients(id, full_name, house_id, status, houses(id, name))').in('status', ['unpaid', 'partial']).order('due_date', { ascending: true }).order('id').range(from, from + 999);
      data.push(...(page || []));
      if (!page || page.length < 1000) break;
    }
    let charges = data.filter(c => c.clients?.status === 'Active');
    if (isHouseManagerRole && assignedHouseIds.length > 0) {
      charges = charges.filter(c => assignedHouseIds.includes(c.clients?.house_id));
    }
    const total = charges.reduce((sum, c) => sum + (parseFloat(c.amount) - parseFloat(c.amount_paid || 0)), 0);
    setOpenCharges(charges);
    setTotalOutstanding(total);
  };

  useEffect(() => { fetchDashboardData(); }, [fetchDashboardData]);

  // Write to cache after data settles so next visit is instant
  useEffect(() => {
    if (!loadingDashboard && houses.length > 0) {
      setCached('dashboard_main', {
        houses,
        charges: openCharges,
        outstanding: totalOutstanding,
        waitlistCounts: waitingListCounts,
      });
    }
  }, [loadingDashboard, houses, openCharges, totalOutstanding, waitingListCounts]);

  const formatTimeAgo = (dateStr) => {
    if (!dateStr) return '';
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);
    if (mins < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    return `${days}d ago`;
  };

  const alertColor = (level) => {
    if (level === 'high') return { bg: '#fee2e2', border: '#fecaca', color: '#dc2626', dot: '#dc2626' };
    if (level === 'medium') return { bg: '#ffedd5', border: '#fed7aa', color: '#c2410c', dot: '#c2410c' };
    return { bg: '#dbeafe', border: '#bfdbfe', color: '#2563eb', dot: '#2563eb' };
  };

  const availableBeds = (h) => Math.max((h.total_beds || 0) - (h.activeCount || 0) - (h.pendingCount || 0), 0);
  const occupancyPct = (h) => Math.min(((h.activeCount || 0) + (h.pendingCount || 0)) / Math.max(h.total_beds || 1, 1) * 100, 100);

  const chargesByHouse = openCharges.reduce((acc, charge) => {
    const houseName = charge.clients?.houses?.name || 'No House Assigned';
    const houseId = charge.clients?.houses?.id || 'none';
    if (!acc[houseId]) acc[houseId] = { name: houseName, charges: [] };
    acc[houseId].charges.push(charge);
    return acc;
  }, {});

  const unreadAlerts = alerts.filter(a => !readAlertKeys.has(a.id));
  const unreadNotifications = notifications.filter(n => !n.read);
  const readNotifications = notifications.filter(n => n.read);
  const totalUnread = unreadAlerts.length + unreadNotifications.length;
  const totalWaiting = Object.values(waitingListCounts).reduce((sum, n) => sum + n, 0);

  // House-manager-scoped stat card numbers — derived from `houses`, which
  // fetchHouses already restricts to assignedHouseIds for this role, so no
  // extra query is needed.
  const myActiveClients = houses.reduce((sum, h) => sum + (h.activeCount || 0), 0);
  const myBedsAvailable = houses.reduce((sum, h) => sum + availableBeds(h), 0);

  const notifIcon = (type) => {
    if (type === 'client_status_change') return '🔄';
    if (type === 'client_positive_ua') return '🚨';
    if (type === 'client_crisis') return '⚠️';
    if (type === 'client_level_change') return '⬆️';
    if (type === 'client_weekly_checkin') return '📋';
    if (type === 'vacation_request') return '🏖️';
    if (type === 'new_application') return '📝';
    if (type === 'weekly_charges') return '💵';
    if (type === 'voucher_upload') return '📎';
    if (type === 'voucher_update') return '🧾';
    if (type === 'sor_submitted') return '📝';
    if (type === 'sor_upload') return '📎';
    if (type === 'sor_suprt') return '📋';
    return '•';
  };

  const notifLevel = (type) => {
    if (type === 'client_positive_ua' || type === 'client_crisis') return 'high';
    if (type === 'client_status_change' || type === 'vacation_request' || type === 'new_application') return 'medium';
    return 'low';
  };

  return (
    <div>
      {/* Stat cards */}
      <div style={ds.statGrid}>
        {isHouseManagerRole ? (
          <>
            <div style={ds.statCard}>
              <p style={ds.statLabel}>My Active Clients</p>
              <p style={ds.statValue}>{myActiveClients}</p>
            </div>
            <div style={ds.statCard}>
              <p style={ds.statLabel}>Beds Available</p>
              <p style={ds.statValue}>{myBedsAvailable}</p>
            </div>
            <div style={ds.statCard}>
              <p style={ds.statLabel}>My House{houses.length !== 1 ? 's' : ''}</p>
              <p style={ds.statValue}>{houses.length}</p>
            </div>
          </>
        ) : (
          <>
            <div style={ds.statCard}>
              <p style={ds.statLabel}>New Applications</p>
              <p style={ds.statValue}>{counts.pending}</p>
            </div>
            <div style={ds.statCard}>
              <p style={ds.statLabel}>Active Clients</p>
              <p style={ds.statValue}>{counts.active}</p>
            </div>
            <div style={ds.statCard}>
              <p style={ds.statLabel}>Total Houses</p>
              <p style={ds.statValue}>{counts.houses}</p>
            </div>
          </>
        )}
      </div>

      {loadingDashboard ? (
        <p style={{ color: '#52525b', fontSize: '14px', marginTop: '32px' }}>Loading dashboard...</p>
      ) : (
        <div style={{ ...ds.contentGrid, gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr' }}>

          {/* Left column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

            {/* Waiting List Breakdown — admin/upper management only */}
            {!isHouseManagerRole && (
            <Section title="Waiting Lists" count={totalWaiting} countColor="#c2410c">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <p style={{ fontSize: '10px', color: '#52525b', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px 0', fontWeight: '600' }}>Men's</p>
                {['DOC Men', 'Community Men', 'Treatment Men'].map(list => (
                  <div key={list} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: '#ffffff', borderRadius: '8px', border: '1px solid #d4d4da' }}>
                    <span style={{ fontSize: '13px', color: '#52525b' }}>{list}</span>
                    <span style={{ fontSize: '15px', fontWeight: '700', color: waitingListCounts[list] > 0 ? '#2563eb' : '#4b5563' }}>{waitingListCounts[list] || 0}</span>
                  </div>
                ))}
                <p style={{ fontSize: '10px', color: '#52525b', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '10px 0 4px 0', fontWeight: '600' }}>Women's</p>
                {['DOC Women', 'Community Women', 'Treatment Women'].map(list => (
                  <div key={list} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: '#ffffff', borderRadius: '8px', border: '1px solid #d4d4da' }}>
                    <span style={{ fontSize: '13px', color: '#52525b' }}>{list}</span>
                    <span style={{ fontSize: '15px', fontWeight: '700', color: waitingListCounts[list] > 0 ? '#db2777' : '#4b5563' }}>{waitingListCounts[list] || 0}</span>
                  </div>
                ))}
              </div>
            </Section>
            )}

            {/* Alerts & Notifications */}
            {(alerts.length > 0 || notifications.length > 0 || isHouseManagerRole) && (
              <Section title="Alerts" count={totalUnread > 0 ? totalUnread : undefined} countColor="#dc2626">
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {/* Unread notifications */}
                  {unreadNotifications.map(notif => {
                    const col = alertColor(notifLevel(notif.type));
                    return (
                      <div key={notif.id} style={{ background: col.bg, border: `1px solid ${col.border}`, borderRadius: '10px', padding: '12px 14px', display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                        <span style={{ fontSize: '14px', flexShrink: 0, marginTop: '1px' }}>{notifIcon(notif.type)}</span>
                        <div style={{ flex: 1 }}>
                          <p style={{ color: col.color, fontSize: '13px', fontWeight: '500', margin: 0 }}>{notif.message}</p>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                          <span style={{ color: col.color, fontSize: '11px', opacity: 0.6 }}>{formatTimeAgo(notif.created_at)}</span>
                          <button onClick={() => markNotificationRead(notif.id)}
                            style={{ background: 'transparent', border: `1px solid ${col.border}`, color: col.color, fontSize: '10px', padding: '2px 8px', borderRadius: '6px', cursor: 'pointer', opacity: 0.7, whiteSpace: 'nowrap' }}>
                            Mark read
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {/* Unread computed alerts */}
                  {unreadAlerts.map(alert => {
                    const col = alertColor(alert.level);
                    return (
                      <div key={alert.id} style={{ background: col.bg, border: `1px solid ${col.border}`, borderRadius: '10px', padding: '12px 14px', display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                        <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: col.dot, flexShrink: 0, marginTop: '5px' }} />
                        <div style={{ flex: 1 }}>
                          <p style={{ color: col.color, fontSize: '13px', fontWeight: '500', margin: 0 }}>{alert.label}</p>
                          {alert.sublabel && <p style={{ color: col.color, fontSize: '11px', opacity: 0.7, margin: '3px 0 0 0' }}>{alert.sublabel}</p>}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                          {alert.time && <span style={{ color: col.color, fontSize: '11px', opacity: 0.6 }}>{formatTimeAgo(alert.time)}</span>}
                          <button onClick={() => markAlertRead(alert.id)}
                            style={{ background: 'transparent', border: `1px solid ${col.border}`, color: col.color, fontSize: '10px', padding: '2px 8px', borderRadius: '6px', cursor: 'pointer', opacity: 0.7, whiteSpace: 'nowrap' }}>
                            Mark read
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {/* Read section — hidden by default with toggle */}
                  {readNotifications.length > 0 && (
                    <div style={{ marginTop: '4px' }}>
                      <button onClick={() => setShowReadNotifications(p => !p)}
                        style={{ background: 'transparent', border: 'none', color: '#71717a', fontSize: '11px', padding: '4px 0', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <span>{showReadNotifications ? '▲' : '▼'}</span>
                        {showReadNotifications ? 'Hide' : `Show ${readNotifications.length} read`}
                      </button>
                      {showReadNotifications && readNotifications.map(notif => (
                        <div key={notif.id} style={{ background: '#f7f7f9', border: '1px solid #c9c9cf', borderRadius: '10px', padding: '10px 14px', display: 'flex', gap: '10px', alignItems: 'center', marginBottom: '6px', opacity: 0.5 }}>
                          <span style={{ fontSize: '13px', flexShrink: 0 }}>{notifIcon(notif.type)}</span>
                          <p style={{ color: '#4b5563', fontSize: '12px', margin: 0, flex: 1 }}>{notif.message}</p>
                          <span style={{ color: '#4b5563', fontSize: '11px', flexShrink: 0 }}>{formatTimeAgo(notif.created_at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Mark all read if there are unread notifications */}
                  {unreadNotifications.length > 1 && (
                    <button onClick={markAllNotificationsRead}
                      style={{ alignSelf: 'flex-end', background: 'transparent', border: '1px solid #b0b0b7', color: '#52525b', fontSize: '11px', padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', marginTop: '4px' }}>
                      Mark all read
                    </button>
                  )}
                  {/* Empty state for house managers */}
                  {alerts.length === 0 && notifications.length === 0 && (
                    <p style={{ color: '#71717a', fontSize: '13px', textAlign: 'center', padding: '12px 0', margin: 0 }}>No new notifications</p>
                  )}
                </div>
              </Section>
            )}

            {/* Bed availability */}
            <Section title="Bed Availability">
              {houses.length === 0 ? (
                <p style={{ color: '#52525b', fontSize: '14px' }}>No houses found.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {houses.map(h => {
                    const available = availableBeds(h);
                    const pct = occupancyPct(h);
                    const isAlmostFull = available <= 1;
                    return (
                      <div key={h.id} style={{ background: '#f7f7f9', borderRadius: '10px', padding: '12px 14px', border: '1px solid #c9c9cf' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ color: '#18181b', fontSize: '14px', fontWeight: '500' }}>{h.name}</span>
                            <span style={{ fontSize: '10px', padding: '2px 6px', borderRadius: '10px', background: h.type === 'Women' ? '#fce7f3' : '#dbeafe', color: h.type === 'Women' ? '#db2777' : '#2563eb' }}>{h.type}</span>
                          </div>
                          <span style={{ fontSize: '13px', fontWeight: '700', color: isAlmostFull ? '#52525b' : '#b22222' }}>{available} available</span>
                        </div>
                        <div style={{ height: '4px', background: '#e4e4e8', borderRadius: '2px', marginBottom: '8px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${pct}%`, background: isAlmostFull ? '#52525b' : '#b22222', borderRadius: '2px', transition: 'width 0.3s' }} />
                        </div>
                        <div style={{ display: 'flex', gap: '14px' }}>
                          <BedStat label="Total" value={h.total_beds || 0} color="#52525b" />
                          <BedStat label="Active" value={h.activeCount} color="#52525b" />
                          <BedStat label="Pending" value={h.pendingCount} color="#52525b" />
                          <BedStat label="Available" value={available} color={isAlmostFull ? '#52525b' : '#b22222'} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Section>
          </div>

          {/* Right column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

            {/* Open Charges */}
            {openCharges.length > 0 && (
              <Section title="Open Charges">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', background: '#fee2e2', borderRadius: '10px', border: '1px solid #fecaca', marginBottom: '14px' }}>
                  <div>
                    <p style={{ color: '#dc2626', fontSize: '12px', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Total Outstanding</p>
                    <p style={{ color: '#18181b', fontSize: '24px', fontWeight: '700', margin: 0 }}>${totalOutstanding.toFixed(2)}</p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <p style={{ color: '#dc2626', fontSize: '20px', fontWeight: '700', margin: 0 }}>{new Set(openCharges.map(c => c.client_id)).size}</p>
                    <p style={{ color: '#52525b', fontSize: '11px', margin: '2px 0 0 0' }}>client{new Set(openCharges.map(c => c.client_id)).size !== 1 ? 's' : ''} with balance</p>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {Object.entries(chargesByHouse).map(([houseId, group]) => {
                    const houseTotal = group.charges.reduce((sum, c) => sum + (parseFloat(c.amount) - parseFloat(c.amount_paid || 0)), 0);
                    const clientMap = {};
                    group.charges.forEach(c => {
                      const cid = c.clients?.id;
                      if (!cid) return;
                      if (!clientMap[cid]) clientMap[cid] = { name: c.clients?.full_name || '—', total: 0 };
                      clientMap[cid].total += parseFloat(c.amount) - parseFloat(c.amount_paid || 0);
                    });
                    return (
                      <div key={houseId}>
                        {!isHouseManagerRole && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                            <p style={{ fontSize: '11px', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0, fontWeight: '600' }}>{group.name}</p>
                            <span style={{ fontSize: '12px', color: '#dc2626', fontWeight: '600' }}>${houseTotal.toFixed(2)}</span>
                          </div>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          {Object.values(clientMap).map((client, i) => (
                            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', background: '#ffffff', borderRadius: '7px', border: '1px solid #c9c9cf' }}>
                              <span style={{ fontSize: '13px', color: '#3f3f46' }}>{client.name}</span>
                              <span style={{ fontSize: '13px', color: '#dc2626', fontWeight: '600' }}>${client.total.toFixed(2)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Section>
            )}

          </div>
        </div>
      )}
    </div>
  );
}

function Section({ title, children, count, countColor }) {
  const storageKey = 'dashboard_collapsed_' + title.replace(/\s+/g, '_');
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(storageKey) === 'true'; } catch { return false; }
  });
  const toggle = () => {
    setCollapsed(prev => {
      const next = !prev;
      try { localStorage.setItem(storageKey, String(next)); } catch {}
      return next;
    });
  };
  return (
    <div style={{ background: '#f7f7f9', borderRadius: '12px', border: '1px solid #c9c9cf', overflow: 'hidden' }}>
      <div onClick={toggle} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', cursor: 'pointer', userSelect: 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: 0 }}>{title}</p>
          {count !== undefined && (
            <span style={{ fontSize: '11px', padding: '2px 7px', borderRadius: '10px', background: '#fee2e2', color: countColor || '#dc2626', fontWeight: '600' }}>{count}</span>
          )}
        </div>
        <span style={{ color: '#71717a', fontSize: '13px', display: 'inline-block', transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}>▾</span>
      </div>
      {!collapsed && (
        <div style={{ padding: '0 20px 18px 20px' }}>
          {children}
        </div>
      )}
    </div>
  );
}

function BedStat({ label, value, color }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
      <span style={{ fontSize: '15px', fontWeight: '700', color }}>{value}</span>
      <span style={{ fontSize: '10px', color: '#52525b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>
    </div>
  );
}

function DashboardInner({ user }) {
  const [activePage, setActivePage] = useState('home');
  const [counts, setCounts] = useState({ pending: 0, waitingList: 0, active: 0, houses: 0, maintenanceOpen: 0, vacationPending: 0 });
  const isMobile = useIsMobile();
  // On mobile the sidebar becomes a slide-in drawer instead of a permanent
  // 230px column, opened with a hamburger button in the header.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // Picking a page should always close the drawer on mobile, or the new
  // page is left hidden behind it.
  const goToPage = (id) => { setActivePage(id); setMobileNavOpen(false); };

  // Real-time: update pending badge instantly when applications change
  useEffect(() => {
    const channel = supabase.channel('dashboard_apps_badge')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'applications' },
        async () => {
          const { count } = await supabase.from('applications').select('*', { count: 'exact', head: true }).eq('status', 'pending');
          setCounts(prev => ({ ...prev, pending: count || 0 }));
        })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time: update vacation badge instantly when requests change
  useEffect(() => {
    const channel = supabase.channel('dashboard_vacation_badge')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vacation_requests' },
        async () => {
          const { count } = await supabase.from('vacation_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending');
          setCounts(prev => ({ ...prev, vacationPending: count || 0 }));
        })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time: update maintenance badge instantly when requests change
  useEffect(() => {
    const channel = supabase.channel('dashboard_maintenance_badge')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'maintenance_requests' },
        async () => {
          const { count } = await supabase.from('maintenance_requests').select('*', { count: 'exact', head: true }).eq('status', 'Open');
          setCounts(prev => ({ ...prev, maintenanceOpen: count || 0 }));
        })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [unreadMessages, setUnreadMessages] = useState(0); // eslint-disable-line no-unused-vars
  useEffect(() => {
  const fetchUnreadMessages = async () => {
    if (!user?.id) return;
    const { data: allMemberships } = await supabase
  .from('conversation_members')
  .select('conversation_id, last_read_at')
  .eq('user_id', user.id);
if (!allMemberships?.length) return;
// Exclude house chats — those live in the Houses tab now
const { data: houseConvs } = await supabase
  .from('conversations')
  .select('id')
  .not('house_id', 'is', null);
const houseConvIds = new Set((houseConvs || []).map(c => c.id));
const memberships = allMemberships.filter(m => !houseConvIds.has(m.conversation_id));
    if (!memberships?.length) return;
    let total = 0;
    for (const m of memberships) {
      const { count } = await supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .eq('conversation_id', m.conversation_id)
        .neq('sender_id', user.id)
        .gt('created_at', m.last_read_at || '1970-01-01');
      total += count || 0;
    }
    setUnreadMessages(total);
  };
  fetchUnreadMessages();
  const interval = setInterval(fetchUnreadMessages, 30000);
  const channel = supabase.channel('dashboard_unread_messages')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' },
      () => { setTimeout(fetchUnreadMessages, 800); })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversation_members' },
      () => { setTimeout(fetchUnreadMessages, 400); })
    .subscribe();
  return () => { clearInterval(interval); supabase.removeChannel(channel); };
}, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pendingClientId, setPendingClientId] = useState(null);
  const [cameFromHouses, setCameFromHouses] = useState(false);
  const [cameFromAdmissions, setCameFromAdmissions] = useState(false);
  const [reopenHouseId, setReopenHouseId] = useState(null);

  const {
    role,
    loadingRole,
    hasFullAccess,
    canSeeAdmissions,
    canSeeKinship,
    canSeeWaitingList,
    canSeeReports,
    canSeeUserManagement,
    isParoleOfficer,
    canSeeMaintenancePage,
    isHeadHouseManager,
  } = useUser();

  // Staff vacation requests are only for management to review/approve — regular
  // house managers shouldn't see the pending count or the Staff Vacation tab.
  const canSeeVacationRequests = hasFullAccess || isHeadHouseManager;

  useEffect(() => {
    fetchCounts();
    const interval = setInterval(fetchCounts, 30000);
    return () => clearInterval(interval);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchCounts = async () => {
    const { count: pendingCount } = await supabase.from('applications').select('*', { count: 'exact', head: true }).eq('status', 'pending');
    const { count: kinshipPendingCount } = await supabase.from('kinship_applications').select('*', { count: 'exact', head: true }).eq('status', 'pending');
    const { count: housesCount } = await supabase.from('houses').select('*', { count: 'exact', head: true });
    const { count: activeClientsCount } = await supabase.from('clients').select('*', { count: 'exact', head: true }).eq('status', 'Active');
    const { count: waitingListCount } = await supabase.from('waiting_list').select('*', { count: 'exact', head: true }).eq('status', 'waiting');
    const { count: maintenanceOpenCount } = await supabase.from('maintenance_requests').select('*', { count: 'exact', head: true }).eq('status', 'Open');
    const { count: vacationPendingCount } = await supabase.from('vacation_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending');
    setCounts({ pending: pendingCount || 0, kinshipPending: kinshipPendingCount || 0, active: activeClientsCount || 0, houses: housesCount || 0, waitingList: waitingListCount || 0, maintenanceOpen: maintenanceOpenCount || 0, vacationPending: vacationPendingCount || 0 });
  };

  const handleSignOut = async () => { await supabase.auth.signOut(); };

  const navItems = [
    { id: 'home', label: 'Dashboard', show: true, group: null },
    { id: 'admissions', label: 'Admissions', show: canSeeAdmissions, group: 'Residents' },
    { id: 'kinship', label: 'Keys to Kinship', show: canSeeKinship, group: 'Residents' },
    { id: 'waitinglist', label: 'Waiting Lists', show: canSeeWaitingList, group: 'Residents' },
    { id: 'clients', label: 'Clients', show: true, group: 'Residents' },
    { id: 'houses', label: 'Houses', show: true, group: 'Houses' },
    { id: 'maintenance', label: 'Maintenance', show: canSeeMaintenancePage, group: 'Houses' },
    { id: 'payments', label: 'Payments', show: hasFullAccess, group: 'Money' },
    { id: 'vouchers', label: 'Vouchers', show: hasFullAccess, group: 'Money' },
    { id: 'sor', label: 'SOR Grant', show: hasFullAccess, group: 'Money' },
    { id: 'reports', label: 'Reports', show: canSeeReports, group: 'Money' },
    { id: 'messages', label: 'Messages', show: true, group: 'Team' },
    { id: 'calendars', label: 'Calendars', show: true, group: 'Team' },
    { id: 'resources', label: 'Resources', show: true, group: 'Team' },
    { id: 'timesheets', label: hasFullAccess ? 'Timesheets' : 'My Timesheet', show: true, group: 'Team' },
  ].filter(item => item.show);

  // Sidebar sections, in order. A section only shows if it has at least one page this person can see.
  const NAV_GROUPS = ['Residents', 'Houses', 'Money', 'Team'];

  const settingsItems = [
    { id: 'users', label: 'User Management', show: canSeeUserManagement },
    { id: 'email_settings', label: 'Email Settings', show: true },
    { id: 'profile', label: 'My Profile', show: true },
  ].filter(item => item.show);

  const getPageTitle = () => {
    const all = [...navItems, ...settingsItems];
    return all.find(i => i.id === activePage)?.label || 'Dashboard';
  };

  const roleDisplayName = (r) => {
    if (!r) return '';
    return r.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  };

  if (loadingRole) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', backgroundColor: '#ffffff' }}>
        <p style={{ color: '#4b5563', fontSize: '14px' }}>Loading...</p>
      </div>
    );
  }

  // Parole Officer gets their own restricted view
  if (isParoleOfficer) {
    return (
      <div style={{ minHeight: '100vh', background: '#ffffff', padding: '32px 24px', maxWidth: '900px', margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '28px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <img src={klLogo} alt="KL" style={{ width: '36px', height: '36px', borderRadius: '6px', objectFit: 'cover' }} />
            <div>
              <p style={{ color: '#18181b', fontWeight: '700', fontSize: '16px', margin: 0 }}>KL Hub</p>
              <p style={{ color: '#71717a', fontSize: '11px', margin: 0 }}>Parole Officer Portal</p>
            </div>
          </div>
          <button onClick={() => supabase.auth.signOut()} style={{ background: 'transparent', border: '1px solid #c9c9cf', color: '#6b7280', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer' }}>
            Sign Out
          </button>
        </div>
        <PODashboard />
      </div>
    );
  }

  return (
    <div style={styles.container}>
      {/* Dark backdrop behind the drawer on mobile — tapping it closes the menu */}
      {isMobile && mobileNavOpen && (
        <div style={styles.backdrop} onClick={() => setMobileNavOpen(false)} />
      )}

      <div style={styles.sidebar(isMobile, mobileNavOpen)}>
        <div style={styles.sidebarLogo}>
          <img src={klLogo} alt="Kingdom Living Iowa" style={{ width: '100%', maxWidth: '160px', borderRadius: '8px', objectFit: 'cover', display: 'block' }} />
          {isMobile && (
            <button onClick={() => setMobileNavOpen(false)} aria-label="Close menu" style={styles.closeDrawerBtn}>✕</button>
          )}
        </div>
        <nav style={styles.nav}>
          {[null, ...NAV_GROUPS].map(group => {
            const items = navItems.filter(item => item.group === group);
            if (items.length === 0) return null;
            return (
              <div key={group || 'top'} style={group ? styles.navGroup : undefined}>
                {group && <p style={styles.navGroupLabel}>{group}</p>}
                {items.map(item => (
                  <button key={item.id} onClick={() => goToPage(item.id)}
                    style={{ ...styles.navItem, ...(activePage === item.id ? styles.navItemActive : {}) }}>
                    {item.label}
                    {item.id === 'admissions' && counts.pending > 0 && (
                      <span style={styles.badge}>{counts.pending}</span>
                    )}
                    {item.id === 'kinship' && counts.kinshipPending > 0 && (
                      <span style={styles.badge}>{counts.kinshipPending}</span>
                    )}
                    {item.id === 'messages' && unreadMessages > 0 && (
                      <span style={styles.badge}>{unreadMessages}</span>
                    )}
                    {item.id === 'maintenance' && counts.maintenanceOpen > 0 && (
                      <span style={styles.badge}>{counts.maintenanceOpen}</span>
                    )}
                    {item.id === 'calendars' && canSeeVacationRequests && counts.vacationPending > 0 && (
                      <span style={styles.badge}>{counts.vacationPending}</span>
                    )}
                  </button>
                ))}
              </div>
            );
          })}
          {settingsItems.length > 0 && (
            <div style={styles.settingsSection}>
              <p style={styles.settingsSectionLabel}>Settings</p>
              {settingsItems.map(item => (
                <button key={item.id} onClick={() => goToPage(item.id)}
                  style={{ ...styles.navItem, ...(activePage === item.id ? styles.navItemActive : {}) }}>
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </nav>
        <TimeClockWidget currentUser={user} />
        <div style={styles.sidebarBottom}>
          {role && <p style={styles.userRole}>{roleDisplayName(role)}</p>}
          <p style={styles.userEmail}>{user?.email}</p>
          <button onClick={handleSignOut} style={styles.signOutBtn}>Sign Out</button>
        </div>
      </div>

      <div style={styles.main(isMobile)}>
        <div style={styles.header(isMobile)}>
          {isMobile && (
            <button onClick={() => setMobileNavOpen(true)} aria-label="Open menu" style={styles.hamburgerBtn}>☰</button>
          )}
          <h1 style={styles.pageTitle(isMobile)}>{getPageTitle()}</h1>
        </div>
        <div style={styles.content(isMobile)}>
          {activePage === 'home' && <DashboardHome counts={counts} currentUser={user} />}
          {activePage === 'admissions' && canSeeAdmissions && (
            <Admissions
              onOpenClient={(clientId) => {
                setPendingClientId(clientId);
                setCameFromHouses(false);
                setCameFromAdmissions(true);
                setActivePage('clients');
              }}
            />
          )}
          {activePage === 'kinship' && canSeeKinship && <Kinship />}
          {activePage === 'waitinglist' && canSeeWaitingList && <WaitingList onOpenClient={(id) => setPendingClientId(id)} setActivePage={setActivePage} />}
          {activePage === 'clients' && (
            <Clients
              pendingClientId={pendingClientId}
              onClientOpened={() => setPendingClientId(null)}
              onBackToHouses={cameFromHouses ? () => { setActivePage('houses'); setCameFromHouses(false); } : null}
              onBackToAdmissions={cameFromAdmissions ? () => { setActivePage('admissions'); setCameFromAdmissions(false); } : null}
            />
          )}
          {activePage === 'houses' && (
            <Houses
              reopenHouseId={reopenHouseId}
              onHouseReopened={() => setReopenHouseId(null)}
              onOpenClient={(clientId, houseId) => {
                setPendingClientId(clientId);
                setCameFromHouses(true);
                setCameFromAdmissions(false);
                setReopenHouseId(houseId || null);
                setActivePage('clients');
              }}
            />
          )}
          {activePage === 'payments' && hasFullAccess && <Payments />}
          {activePage === 'vouchers' && hasFullAccess && <Vouchers />}
          {activePage === 'sor' && hasFullAccess && <SorGrant />}
          {activePage === 'messages' && <Messaging />}
          {activePage === 'reports' && canSeeReports && <Reports />}
          {activePage === 'maintenance' && canSeeMaintenancePage && <Maintenance />}
          {activePage === 'calendars' && <Calendars />}
          {activePage === 'resources' && <Resources />}
          {activePage === 'timesheets' && <Timesheets currentUser={user} hasFullAccess={hasFullAccess} />}
          {activePage === 'users' && canSeeUserManagement && <UserManagement currentUser={user} />}
          {activePage === 'email_settings' && <EmailSettings />}
          {activePage === 'profile' && <NotificationSettingsPage currentUser={user} />}
        </div>
      </div>
    </div>
  );
}

function Dashboard({ user }) {
  return (
    <UserProvider user={user}>
      <DashboardInner user={user} />
    </UserProvider>
  );
}

const ds = {
  statGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '16px', marginBottom: '28px' },
  statCard: { backgroundColor: '#f7f7f9', borderRadius: '12px', padding: '20px 24px', borderTop: '3px solid #b22222', border: '1px solid #c9c9cf' },
  statLabel: { color: '#18181b', fontSize: '13px', margin: '0 0 8px 0' },
  statValue: { color: '#18181b', fontSize: '32px', fontWeight: '700', margin: '0' },
  contentGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', alignItems: 'start' },
};

const styles = {
  container: { display: 'flex', minHeight: '100vh', backgroundColor: '#ffffff', fontFamily: "'Inter', 'system-ui', -apple-system, sans-serif", fontSize: '15px', color: '#18181b' },
  // On mobile the sidebar becomes a fixed-position drawer that slides in
  // from the left over the content (instead of always taking up a 230px
  // column), toggled by the hamburger button in the header.
  sidebar: (isMobile, open) => ({
    width: isMobile ? 'min(80vw, 270px)' : '230px',
    backgroundColor: '#f7f7f9',
    borderRight: '1px solid #e4e4e8',
    display: 'flex',
    flexDirection: 'column',
    position: 'fixed',
    height: '100vh',
    zIndex: 1000,
    boxShadow: isMobile && open ? '2px 0 16px rgba(0,0,0,0.25)' : 'none',
    transform: isMobile ? (open ? 'translateX(0)' : 'translateX(-100%)') : 'none',
    transition: isMobile ? 'transform 0.2s ease' : 'none',
  }),
  sidebarLogo: { padding: '20px 20px', borderBottom: '1px solid #e4e4e8', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
  logoText: { color: '#18181b', fontSize: '22px', fontWeight: '700', margin: '0' },
  logoSub: { color: '#52525b', fontSize: '13px', margin: '3px 0 0 0' },
  nav: { display: 'flex', flexDirection: 'column', padding: '12px 0', flex: 1, overflowY: 'auto', scrollbarWidth: 'none', msOverflowStyle: 'none' },
  navItem: { backgroundColor: 'transparent', border: 'none', color: '#52525b', padding: '9px 20px', width: '100%', textAlign: 'left', fontSize: '15px', cursor: 'pointer', borderLeft: '3px solid transparent', display: 'flex', justifyContent: 'space-between', alignItems: 'center', letterSpacing: '0.01em' },
  navGroup: { marginTop: '10px' },
  navGroupLabel: { color: '#b22222', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.08em', padding: '6px 20px 4px 20px', margin: 0 },
  navItemActive: { backgroundColor: '#ffffff', color: '#18181b', borderLeft: '3px solid #b22222', fontWeight: '600' },
  badge: { backgroundColor: '#fee2e2', color: '#b22222', border: '1px solid #b22222', borderRadius: '10px', padding: '2px 7px', fontSize: '11px', fontWeight: '700' },
  settingsSection: { marginTop: 'auto', borderTop: '1px solid #c9c9cf', paddingTop: '8px' },
  settingsSectionLabel: { color: '#b22222', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.08em', padding: '8px 20px 4px 20px', margin: 0 },
  sidebarBottom: { padding: '16px 20px', borderTop: '1px solid #e4e4e8' },
  userRole: { color: '#b22222', fontSize: '12px', fontWeight: '600', margin: '0 0 4px 0', textTransform: 'uppercase', letterSpacing: '0.05em' },
  userEmail: { color: '#52525b', fontSize: '12px', margin: '0 0 10px 0', wordBreak: 'break-all' },
  signOutBtn: { backgroundColor: 'transparent', border: '1px solid #71717a', color: '#52525b', padding: '8px 14px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer', width: '100%' },
  // On mobile the drawer floats over the content instead of pushing it
  // over, so main content always starts at the left edge.
  main: (isMobile) => ({ marginLeft: isMobile ? 0 : '230px', flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }),
  header: (isMobile) => ({ backgroundColor: '#f7f7f9', borderBottom: '2px solid #8b1c1c', padding: isMobile ? '14px 16px' : '22px 36px', display: 'flex', alignItems: 'center', gap: '12px' }),
  pageTitle: (isMobile) => ({ color: '#18181b', fontSize: isMobile ? '19px' : '26px', fontWeight: '700', margin: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  content: (isMobile) => ({ padding: isMobile ? '16px' : '36px', overflowX: 'hidden' }),
  // Semi-transparent layer behind the open mobile drawer — tapping it closes the menu
  backdrop: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 999 },
  hamburgerBtn: { background: 'transparent', border: '1px solid #c9c9cf', color: '#18181b', borderRadius: '8px', width: '38px', height: '38px', fontSize: '18px', cursor: 'pointer', flexShrink: 0 },
  closeDrawerBtn: { background: 'transparent', border: 'none', color: '#52525b', fontSize: '20px', cursor: 'pointer', padding: '4px 8px', flexShrink: 0 },
};

function NotificationSettingsPage({ currentUser }) {
  const [prefs, setPrefs] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // Password reset state
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg, setPwMsg] = useState(null);

  // Collapsible section state
  const [openPassword, setOpenPassword] = useState(false);
  const [openNotif, setOpenNotif] = useState(false);

  useEffect(() => {
    if (!currentUser?.id) return;
    supabase.from('user_profiles').select('notification_preferences').eq('id', currentUser.id).single()
      .then(({ data }) => {
        setPrefs(data?.notification_preferences || { ...DEFAULT_NOTIF_PREFS });
      });
  }, [currentUser?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (key) => {
    setPrefs(prev => ({ ...prev, [key]: !prev[key] }));
    setSaved(false);
  };

  const savePrefs = async () => {
    setSaving(true);
    const { error } = await supabase.from('user_profiles').update({ notification_preferences: prefs }).eq('id', currentUser.id);
    if (error) {
      console.error('Save prefs error:', error);
      alert('Error saving preferences: ' + error.message);
      setSaving(false);
      return;
    }
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  if (!prefs) return <p style={{ color: '#52525b', padding: '20px' }}>Loading...</p>;

  const sectionHeaderBtn = { width: '100%', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' };
  const chevron = (open) => <span style={{ color: '#71717a', fontSize: '13px', flexShrink: 0, marginLeft: '10px' }}>{open ? '▲' : '▼'}</span>;
  const actionBtnStyle = (disabled) => disabled
    ? { padding: '9px 20px', background: '#e4e4e8', border: '1px solid #c9c9cf', borderRadius: '8px', color: '#a1a1aa', fontSize: '14px', fontWeight: '600', cursor: 'not-allowed' }
    : { padding: '9px 20px', background: '#fee2e2', border: '1px solid #b22222', borderRadius: '8px', color: '#b22222', fontSize: '14px', fontWeight: '600', cursor: 'pointer' };

  return (
    <div style={{ maxWidth: '540px' }}>
      <p style={{ color: '#4b5563', fontSize: '14px', margin: '0 0 28px 0' }}>Manage your notification preferences. Changes apply to your account only.</p>

      <div style={{ background: '#f7f7f9', border: '1px solid #c9c9cf', borderRadius: '12px', padding: '14px 20px', marginBottom: '12px' }}>
        <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>Logged in as</p>
        <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: '2px 0 0 0', wordBreak: 'break-all' }}>{currentUser?.email}</p>
        <p style={{ color: '#71717a', fontSize: '12px', margin: '6px 0 0 0' }}>Need this changed? Ask an admin to update it.</p>
      </div>

      <div style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '12px', overflow: 'hidden', marginBottom: '12px' }}>
        <button onClick={() => setOpenPassword(o => !o)} style={sectionHeaderBtn}>
          <div>
            <p style={{ color: '#18181b', fontSize: '15px', fontWeight: '600', margin: 0 }}>Change Password</p>
            <p style={{ color: '#6b7280', fontSize: '13px', margin: '4px 0 0 0' }}>We'll send a password reset link to your current email.</p>
          </div>
          {chevron(openPassword)}
        </button>
        {openPassword && (
          <div style={{ padding: '0 20px 16px 20px', borderTop: '1px solid #c9c9cf', paddingTop: '16px' }}>
            {pwMsg && <p style={{ fontSize: '13px', color: pwMsg.ok ? '#16a34a' : '#dc2626', margin: '0 0 10px 0' }}>{pwMsg.text}</p>}
            <button
              onClick={async () => {
                setPwSaving(true);
                setPwMsg(null);
                const { error } = await supabase.auth.resetPasswordForEmail(currentUser.email, {
                  redirectTo: window.location.origin,
                });
                if (error) {
                  setPwMsg({ ok: false, text: 'Error: ' + error.message });
                } else {
                  setPwMsg({ ok: true, text: 'Password reset link sent to ' + currentUser.email + '. Check your inbox.' });
                }
                setPwSaving(false);
              }}
              disabled={pwSaving}
              style={actionBtnStyle(pwSaving)}>
              {pwSaving ? 'Sending...' : 'Send Reset Link'}
            </button>
          </div>
        )}
      </div>

      <div style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '12px', overflow: 'hidden', marginBottom: '12px' }}>
        <button onClick={() => setOpenNotif(o => !o)} style={sectionHeaderBtn}>
          <div>
            <p style={{ color: '#18181b', fontSize: '15px', fontWeight: '600', margin: 0 }}>Notification Preferences</p>
            <p style={{ color: '#6b7280', fontSize: '13px', margin: '4px 0 0 0' }}>Notifications appear in the Alerts section of your dashboard, scoped to your assigned house(s).</p>
          </div>
          {chevron(openNotif)}
        </button>
        {openNotif && (
          <div style={{ borderTop: '1px solid #c9c9cf' }}>
            {Object.entries(NOTIF_LABELS_MAP).map(([key, label]) => (
              <div key={key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 20px', borderBottom: '1px solid #c9c9cf' }}>
                <span style={{ fontSize: '14px', color: '#3f3f46' }}>{label}</span>
                <button onClick={() => toggle(key)}
                  style={{
                    width: '44px', height: '24px', borderRadius: '12px', cursor: 'pointer',
                    background: prefs[key] !== false ? '#dcfce7' : '#e4e4e8',
                    border: `1px solid ${prefs[key] !== false ? '#16a34a' : '#b0b0b7'}`,
                    position: 'relative', transition: 'background 0.2s', flexShrink: 0,
                  }}>
                  <span style={{
                    position: 'absolute', top: '2px', width: '18px', height: '18px', borderRadius: '50%',
                    background: prefs[key] !== false ? '#16a34a' : '#71717a', transition: 'left 0.2s',
                    left: prefs[key] !== false ? '22px' : '2px',
                  }} />
                </button>
              </div>
            ))}
            <div style={{ padding: '16px 20px' }}>
              <button onClick={savePrefs} disabled={saving} style={actionBtnStyle(saving)}>
                {saving ? 'Saving...' : saved ? '✓ Saved' : 'Save Preferences'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default Dashboard;