import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './supabaseClient';
import { useUser } from './UserContext';

function WaitingList({ onOpenClient, setActivePage }) {
  const { hasFullAccess, user, fullName } = useUser();
  const [waitingClients, setWaitingClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeList, setActiveList] = useState('DOC Men');
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ full_name: '', email: '', phone: '', notes: '', ready_date: '', application_id: null });
  const [editingId, setEditingId] = useState(null);
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  // Remove → asks why, archives the client and logs it on their timeline
  const [removeModal, setRemoveModal] = useState(null); // the waiting_list row being removed
  const [removeReason, setRemoveReason] = useState('');
  const [removing, setRemoving] = useState(false);
  const firstMatchRef = useRef(null);

  // "Add to List" can either add a brand-new name, or search for and attach
  // an existing client (e.g. someone currently living in a Live-Outs or
  // Level 4 house who wants a regular bed) WITHOUT touching their status or
  // house — they stay shown as a current resident there.
  const [clientSearch, setClientSearch] = useState('');
  const [clientResults, setClientResults] = useState([]);
  const [searchingClient, setSearchingClient] = useState(false);
  const [pickedClient, setPickedClient] = useState(null);

  // client_id -> short tag text, for anyone on a waiting list who is ALSO
  // currently living in a Live-Outs house or at Level 4 — computed live from
  // their client + house record, never stored, so it can't go stale.
  const [liveOutTags, setLiveOutTags] = useState({});

  const LIST_TYPES = ['DOC Men', 'Community Men', 'Treatment Men', 'DOC Women', 'Community Women', 'Treatment Women'];
  const MEN_LISTS = ['DOC Men', 'Community Men', 'Treatment Men'];
  const WOMEN_LISTS = ['DOC Women', 'Community Women', 'Treatment Women'];

  const fetchWaitingList = useCallback(async () => {
    const { data } = await supabase
      .from('waiting_list')
      .select('*')
      .eq('status', 'waiting')
      // No ready date yet goes to the TOP, then earliest ready date first.
      // Ties (and everyone with no date) stay in the order they were added.
      .order('ready_date', { ascending: true, nullsFirst: true })
      .order('created_at', { ascending: true });
    setWaitingClients(data || []);
    setLoading(false);

    // For everyone linked to an existing client record, check live whether
    // they're currently living in a Live-Outs house or at Level 4 — if so,
    // they're doing that while they wait for a regular bed.
    const clientIds = [...new Set((data || []).map(c => c.client_id).filter(Boolean))];
    if (!clientIds.length) { setLiveOutTags({}); return; }
    const { data: clientRows } = await supabase.from('clients')
      .select('id, status, level, house_id, houses(name, program)')
      .in('id', clientIds);
    const tags = {};
    (clientRows || []).forEach(c => {
      // Pending counts too — that's assigned to a house (often Live-Outs)
      // but not yet confirmed moved in, which is exactly when staff want
      // this tag the most.
      if ((c.status !== 'Active' && c.status !== 'Pending') || !c.house_id) return;
      const isLiveOutHouse = (c.houses?.program || '').toLowerCase() === 'live-outs';
      const isLevel4 = c.level === 4;
      if (!isLiveOutHouse && !isLevel4) return;
      const houseName = c.houses?.name || 'their house';
      tags[c.id] = isLiveOutHouse
        ? `🏠 Doing Live-Outs at ${houseName} while waiting for a bed`
        : `🏠 Level 4 at ${houseName} — waiting for a bed`;
    });
    setLiveOutTags(tags);
  }, []);

  useEffect(() => { fetchWaitingList(); }, [fetchWaitingList]);

  // Search existing clients for the "Add to List" form (debounced).
  useEffect(() => {
    if (!showAdd || pickedClient) { setClientResults([]); return; }
    const term = clientSearch.trim();
    if (term.length < 2) { setClientResults([]); return; }
    let cancelled = false;
    setSearchingClient(true);
    const t = setTimeout(async () => {
      const { data } = await supabase.from('clients')
        .select('id, full_name, email, phone, status, level, house_id, houses(name, program)')
        .ilike('full_name', `%${term}%`)
        .order('full_name')
        .limit(8);
      if (!cancelled) { setClientResults(data || []); setSearchingClient(false); }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [clientSearch, showAdd, pickedClient]);

  const pickClient = (c) => {
    setPickedClient(c);
    setAddForm(p => ({ ...p, full_name: c.full_name, email: c.email || '', phone: c.phone || '' }));
    setClientSearch('');
    setClientResults([]);
  };

  const clearPickedClient = () => {
    setPickedClient(null);
    setAddForm(p => ({ ...p, full_name: '', email: '', phone: '' }));
  };


  const clients = waitingClients.filter(c => c.list_type === activeList);
  const menCount = waitingClients.filter(c => MEN_LISTS.includes(c.list_type)).length;
  const womenCount = waitingClients.filter(c => WOMEN_LISTS.includes(c.list_type)).length;
  const totalCount = waitingClients.length;

  // ── Estimated wait time ──
  // Takes the FIRST person on the list (top row): from their Ready Date
  // (or the day they were added, if no ready date) to today, in weeks,
  // then adds 2 weeks for a range.  Ex: ready 11/9 → today 11/24 = 2 weeks → "2–4 weeks".
  const firstOnList = clients[0] || null;
  const waitFrom = firstOnList ? (firstOnList.ready_date || (firstOnList.created_at || '').slice(0, 10)) : null;
  let waitRange = null;
  if (waitFrom) {
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const days = Math.round((today - new Date(waitFrom + 'T12:00:00')) / 86400000);
    const weeks = Math.max(0, Math.floor(days / 7));
    waitRange = weeks === 0 ? 'Up to 2 weeks' : `${weeks}–${weeks + 2} weeks`;
  }
  const fmtShort = (d) => { const [y, m, dd] = d.split('-'); return `${parseInt(m, 10)}/${parseInt(dd, 10)}/${y}`; };

  // Search only HIGHLIGHTS — nobody is hidden. Matches name, email, phone or notes.
  const term = search.trim().toLowerCase();
  const isMatch = (c) => !!term && [c.full_name, c.email, c.phone, c.notes]
    .some(v => (v || '').toLowerCase().includes(term));
  const matchCountFor = (list) => waitingClients.filter(c => c.list_type === list && isMatch(c)).length;
  const matchesHere = clients.filter(isMatch).length;
  const totalMatches = term ? waitingClients.filter(isMatch).length : 0;
  const firstMatchId = clients.find(isMatch)?.id;

  // Bring the first highlighted person into view when the search or list changes
  useEffect(() => {
    if (term && firstMatchRef.current) {
      firstMatchRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [term, activeList, firstMatchId]);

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

  const addToList = async () => {
    if (!addForm.full_name.trim()) return alert('Name is required.');
    setSaving(true);
    await supabase.from('waiting_list').insert([{
      full_name: addForm.full_name,
      email: addForm.email || null,
      phone: addForm.phone || null,
      notes: addForm.notes || null,
      ready_date: addForm.ready_date || null,
      list_type: activeList,
      status: 'waiting',
      // Linking an existing client here does NOT touch their status or
      // house — someone currently living in Live-Outs or at Level 4 stays
      // shown as a resident there while also appearing on this list.
      client_id: pickedClient?.id || null,
    }]);
    setAddForm({ full_name: '', email: '', phone: '', notes: '', ready_date: '', application_id: null });
    setShowAdd(false);
    setSaving(false);
    clearPickedClient();
    setClientSearch('');
    fetchWaitingList();
  };

  const openRemove = (row) => { setRemoveModal(row); setRemoveReason(''); };

  // Taking someone off the list ALWAYS: (1) asks why, (2) marks the list spot removed,
  // (3) sets the client to Archived, (4) writes the reason on the client's timeline.
  // That keeps the Clients page and the Waiting Lists page in agreement.
  const confirmRemove = async () => {
    const row = removeModal;
    const reason = removeReason.trim();
    if (!row) return;
    if (!reason) return alert('Please enter why they are being removed from the waiting list.');
    setRemoving(true);
    const today = new Date().toLocaleDateString('en-US');
    const who = fullName || user?.email || 'Staff';

    const { error: wlError } = await supabase.from('waiting_list')
      .update({ status: 'removed', notes: [row.notes, `Removed ${today} by ${who}: ${reason}`].filter(Boolean).join(' | ') })
      .eq('id', row.id);
    if (wlError) { alert('Error removing from the waiting list: ' + wlError.message); setRemoving(false); return; }

    if (row.client_id) {
      const { error: cError } = await supabase.from('clients')
        .update({ status: 'Archived', expected_move_in_date: null })
        .eq('id', row.client_id);
      if (cError) { alert('Removed from the list, but the client could not be archived: ' + cError.message); }

      const { error: tError } = await supabase.from('client_timeline').insert([{
        client_id: row.client_id,
        entry_type: 'General Note',
        author: who,
        notes: `Removed from the ${row.list_type} waiting list and archived. Reason: ${reason}`,
        source: 'staff',
      }]);
      if (tError) { alert('Archived, but the timeline note could not be saved: ' + tError.message); }
    }

    setRemoving(false);
    setRemoveModal(null);
    setRemoveReason('');
    fetchWaitingList();
  };

  const updateField = async (id, field, value) => {
    await supabase.from('waiting_list').update({ [field]: value || null }).eq('id', id);
    fetchWaitingList();
  };

  const formatDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null;

  const readyBadge = (date) => {
    if (!date) return null;
    const now = new Date(); now.setHours(12,0,0,0);
    const days = Math.floor((new Date(date + 'T12:00:00') - now) / (1000 * 60 * 60 * 24));
    if (days < 0) return { label: 'Ready now', color: '#16a34a' };
    if (days <= 7) return { label: `${days}d`, color: '#b45309' };
    if (days <= 30) return { label: `${Math.ceil(days / 7)}w`, color: '#2563eb' };
    return { label: `${Math.ceil(days / 30)}mo`, color: '#52525b' };
  };

  return (
    <div>
      {/* Totals */}
      <div style={styles.totals}>
        <div style={styles.totalCard}>
          <span style={styles.totalNum}>{totalCount}</span>
          <span style={styles.totalLabel}>Total Waiting</span>
        </div>
        <div style={styles.totalCard}>
          <span style={styles.totalNum}>{menCount}</span>
          <span style={styles.totalLabel}>Men</span>
        </div>
        <div style={styles.totalCard}>
          <span style={styles.totalNum}>{womenCount}</span>
          <span style={styles.totalLabel}>Women</span>
        </div>
      </div>

      {/* Search (highlights only) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setSearch(''); }}
          placeholder="Search waiting lists by name, email, phone or notes..."
          style={{ ...styles.input, maxWidth: 420 }}
        />
        {term && (
          <>
            <span style={{ fontSize: 13, color: totalMatches ? '#18181b' : '#b22222' }}>
              {totalMatches === 0 ? 'No matches' : `${totalMatches} match${totalMatches === 1 ? '' : 'es'}${matchesHere !== totalMatches ? ` (${matchesHere} on this list)` : ''}`}
            </span>
            <button onClick={() => setSearch('')} style={styles.clearBtn}>Clear</button>
          </>
        )}
      </div>

      {/* List tabs */}
      <div style={styles.tabs}>
        {LIST_TYPES.map(list => {
          const n = term ? matchCountFor(list) : 0;
          return (
            <button key={list} onClick={() => setActiveList(list)}
              style={{ ...styles.tab, ...(activeList === list ? styles.tabActive : {}), ...(n > 0 ? { boxShadow: '0 0 0 2px #fde047' } : {}) }}>
              {list}
              {n > 0 && <span style={styles.matchBadge}>{n}</span>}
            </button>
          );
        })}
      </div>

      {/* Header */}
      <div style={styles.listHeader}>
        <div>
          <p style={styles.listCount}>{clients.length} on {activeList} list</p>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 6 }}>
            <span style={styles.waitStat} title="From the first person on this list's ready date (or the day they were added) to today, plus 2 weeks">
              ⏱ Estimated wait time: <strong style={{ color: '#18181b' }}>{waitRange || '—'}</strong>
              {firstOnList && waitFrom && (
                <span style={{ color: '#71717a' }}> (first on list: {firstOnList.full_name}, {firstOnList.ready_date ? 'ready' : 'added'} {fmtShort(waitFrom)})</span>
              )}
            </span>
          </div>
        </div>
        {hasFullAccess && (
          <button style={styles.addBtn} onClick={() => {
            if (showAdd) { clearPickedClient(); setClientSearch(''); }
            setShowAdd(!showAdd);
          }}>
            {showAdd ? 'Cancel' : '+ Add to List'}
          </button>
        )}
      </div>

      {/* Add form */}
      {showAdd && hasFullAccess && (
        <div style={styles.addForm}>
          <div style={{ marginBottom: 14 }}>
            <label style={styles.formLabel}>Search Existing Clients (optional)</label>
            {pickedClient ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: '#dcfce7', border: '1px solid #16a34a', borderRadius: 8, padding: '8px 12px' }}>
                <span style={{ fontSize: 14, color: '#18181b', fontWeight: 600 }}>{pickedClient.full_name}</span>
                <span style={{ fontSize: 12, color: '#52525b' }}>({pickedClient.status})</span>
                {((pickedClient.houses?.program || '').toLowerCase() === 'live-outs' || pickedClient.level === 4) && (
                  <span style={{ fontSize: 12, color: '#0f766e' }}>
                    — currently {pickedClient.level === 4 ? 'Level 4' : 'Live-Outs'} at {pickedClient.houses?.name || 'their house'}
                  </span>
                )}
                <button onClick={clearPickedClient} style={{ ...styles.clearBtn, marginLeft: 'auto' }}>Change</button>
              </div>
            ) : (
              <>
                <input value={clientSearch} onChange={e => setClientSearch(e.target.value)}
                  style={styles.input} placeholder="Type a client's name to link an existing client (e.g. someone doing Live-Outs who now wants a regular bed)..." />
                {searchingClient && <p style={{ fontSize: 12, color: '#71717a', margin: '6px 0 0' }}>Searching...</p>}
                {clientResults.length > 0 && (
                  <div style={{ marginTop: 8, border: '1px solid #c9c9cf', borderRadius: 8, overflow: 'hidden' }}>
                    {clientResults.map(c => (
                      <div key={c.id} onClick={() => pickClient(c)}
                        style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #e4e4e8', background: '#ffffff' }}>
                        <span style={{ fontSize: 14, color: '#18181b' }}>{c.full_name}</span>
                        <span style={{ fontSize: 12, color: '#71717a', marginLeft: 8 }}>{c.status}</span>
                        {((c.houses?.program || '').toLowerCase() === 'live-outs' || c.level === 4) && (
                          <span style={{ fontSize: 12, color: '#0f766e', marginLeft: 8 }}>
                            {c.level === 4 ? 'Level 4' : 'Live-Outs'} at {c.houses?.name || 'their house'}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={styles.formLabel}>Full Name *</label>
              <input value={addForm.full_name} onChange={e => setAddForm(p => ({ ...p, full_name: e.target.value }))}
                style={styles.input} placeholder="Full name" disabled={!!pickedClient} />
            </div>
            <div>
              <label style={styles.formLabel}>Ready Date</label>
              <input type="date" value={addForm.ready_date} onChange={e => setAddForm(p => ({ ...p, ready_date: e.target.value }))}
                style={styles.input} />
            </div>
            <div>
              <label style={styles.formLabel}>Email</label>
              <input value={addForm.email} onChange={e => setAddForm(p => ({ ...p, email: e.target.value }))}
                style={styles.input} placeholder="Email" />
            </div>
            <div>
              <label style={styles.formLabel}>Phone</label>
              <input value={addForm.phone} onChange={e => setAddForm(p => ({ ...p, phone: e.target.value }))}
                style={styles.input} placeholder="Phone" />
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={styles.formLabel}>Notes</label>
            <input value={addForm.notes} onChange={e => setAddForm(p => ({ ...p, notes: e.target.value }))}
              style={styles.input} placeholder="Any notes..." />
          </div>
          <button onClick={addToList} disabled={saving} style={styles.addBtn}>{saving ? 'Adding...' : 'Add to List'}</button>
        </div>
      )}

      {/* Table */}
      {loading ? (
        <p style={styles.empty}>Loading...</p>
      ) : clients.length === 0 ? (
        <p style={styles.empty}>No one on the {activeList} list yet.</p>
      ) : (
        <div style={{ background: '#f7f7f9', borderRadius: 10, border: '1px solid #c9c9cf', overflow: 'hidden' }}>
          {/* Scrolls sideways on narrow screens instead of squeezing Notes
              and the Remove button down to nothing — each row below has a
              minWidth matching this header so they all scroll together. */}
          <div style={{ overflowX: 'auto' }}>
          {/* Header row */}
          <div style={{ display: 'grid', gridTemplateColumns: '28px 2fr 180px 2fr 90px', gap: 8, padding: '10px 14px', background: '#ffffff', borderBottom: '1px solid #b0b0b7', minWidth: 720 }}>
            {['#', 'Name', 'Ready Date', 'Notes', ''].map((h, i) => (
              <span key={i} style={{ fontSize: 11, color: '#b22222', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{h}</span>
            ))}
          </div>

          {clients.map((client, idx) => {
            const badge = readyBadge(client.ready_date);
            const matched = isMatch(client);
            return (
              <div key={client.id} ref={client.id === firstMatchId ? firstMatchRef : null}
                style={{ display: 'grid', gridTemplateColumns: '28px 2fr 180px 2fr 90px', gap: 8, padding: '10px 14px', alignItems: 'center', background: matched ? '#fef9c3' : (idx % 2 === 0 ? 'transparent' : '#f7f7f9'), borderBottom: '1px solid #c9c9cf', borderLeft: matched ? '4px solid #eab308' : '4px solid transparent', minWidth: 720 }}>
                <span style={{ fontSize: 13, color: '#71717a', fontWeight: 600 }}>{idx + 1}</span>

                {/* Name */}
                <div>
                  <div
                    style={{ fontSize: 14, color: client.client_id ? '#dc2626' : '#18181b', fontWeight: 500, cursor: client.client_id ? 'pointer' : 'default', textDecoration: client.client_id ? 'underline' : 'none' }}
                    onClick={() => {
                      if (client.client_id && onOpenClient && setActivePage) {
                        onOpenClient(client.client_id);
                        setActivePage('clients');
                      }
                    }}
                  >
                    {highlight(client.full_name)}
                  </div>
                  {client.email && <div style={{ fontSize: 12, color: '#71717a' }}>{highlight(client.email)}</div>}
                  {term && client.phone && (client.phone || '').toLowerCase().includes(term) && <div style={{ fontSize: 12, color: '#71717a' }}>{highlight(client.phone)}</div>}
                  {client.client_id && liveOutTags[client.client_id] && (
                    <div style={{ fontSize: 12, color: '#0f766e', fontWeight: 600, marginTop: 2 }}>
                      {liveOutTags[client.client_id]}
                    </div>
                  )}
                </div>

                {/* Ready Date - inline editable */}
                <div>
                  {editingId === client.id ? (
                    <input type="date" defaultValue={client.ready_date || ''} autoFocus
                      onBlur={e => { updateField(client.id, 'ready_date', e.target.value); setEditingId(null); }}
                      onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setEditingId(null); }}
                      style={{ ...styles.input, padding: '4px 8px', fontSize: 13 }} />
                  ) : (
                    <div onClick={() => hasFullAccess && setEditingId(client.id)}
                      style={{ cursor: hasFullAccess ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 13, color: client.ready_date ? '#2563eb' : '#b0b0b7' }}>
                        {client.ready_date ? formatDate(client.ready_date) : '+ Add date'}
                      </span>
                      {badge && <span style={{ fontSize: 11, color: badge.color, border: `1px solid ${badge.color}`, borderRadius: 10, padding: '1px 6px' }}>{badge.label}</span>}
                    </div>
                  )}
                </div>

                {/* Notes - inline editable */}
                <div>
                  {editingNoteId === client.id ? (
                    <input defaultValue={client.notes || ''} autoFocus
                      onBlur={e => { updateField(client.id, 'notes', e.target.value); setEditingNoteId(null); }}
                      onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setEditingNoteId(null); }}
                      style={{ ...styles.input, padding: '4px 8px', fontSize: 13, width: '100%' }} />
                  ) : (
                    <span onClick={() => hasFullAccess && setEditingNoteId(client.id)}
                      style={{ fontSize: 13, color: client.notes ? '#52525b' : '#b0b0b7', cursor: hasFullAccess ? 'pointer' : 'default' }}>
                      {client.notes ? highlight(client.notes) : (hasFullAccess ? '+ Add note' : '—')}
                    </span>
                  )}
                </div>

                {/* Remove */}
                {hasFullAccess && (
                  <button onClick={() => openRemove(client)} style={styles.removeBtn}>Remove</button>
                )}
              </div>
            );
          })}
          </div>
        </div>
      )}

      {/* Remove — asks why, then archives + logs to the timeline */}
      {removeModal && (
        <div style={styles.overlay} onClick={() => !removing && setRemoveModal(null)}>
          <div style={styles.modal} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 6px', fontSize: 18, color: '#18181b' }}>Remove from waiting list</h3>
            <p style={{ margin: '0 0 14px', fontSize: 14, color: '#52525b' }}>
              <strong style={{ color: '#18181b' }}>{removeModal.full_name}</strong> will be taken off the <strong style={{ color: '#18181b' }}>{removeModal.list_type}</strong> list
              {removeModal.client_id ? <> and their status will change to <strong style={{ color: '#b22222' }}>Archived</strong>. The reason is saved on their timeline.</> : '.'}
            </p>
            <label style={styles.formLabel}>Why are they being removed? *</label>
            <textarea value={removeReason} onChange={e => setRemoveReason(e.target.value)} autoFocus rows={3}
              placeholder="e.g. Found other housing, no response after 3 calls, went back to treatment..."
              style={{ ...styles.input, resize: 'vertical', fontFamily: 'inherit' }} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <button onClick={() => setRemoveModal(null)} disabled={removing} style={styles.clearBtn}>Cancel</button>
              <button onClick={confirmRemove} disabled={removing || !removeReason.trim()}
                style={{ ...styles.removeBtn, padding: '8px 16px', fontSize: 14, fontWeight: 600, opacity: removing || !removeReason.trim() ? 0.5 : 1 }}>
                {removing ? 'Removing...' : (removeModal.client_id ? 'Remove & Archive' : 'Remove')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const styles = {
  tabs: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '24px' },
  tab: { backgroundColor: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '8px 16px', borderRadius: '20px', fontSize: '14px', cursor: 'pointer' },
  tabActive: { backgroundColor: '#fee2e2', border: '1px solid #b22222', color: '#b22222' },
  listHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' },
  listCount: { color: '#52525b', fontSize: '14px', margin: 0 },
  addBtn: { backgroundColor: '#fee2e2', border: '1px solid #b22222', color: '#b22222', padding: '8px 16px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: 600 },
  totals: { display: 'flex', gap: '12px', marginBottom: '20px', flexWrap: 'wrap' },
  totalCard: { background: '#f7f7f9', border: '1px solid #c9c9cf', borderRadius: '10px', padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '120px' },
  totalNum: { fontSize: '24px', fontWeight: 700, color: '#18181b' },
  totalLabel: { fontSize: '12px', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em' },
  addForm: { background: '#f7f7f9', borderRadius: 10, border: '1px solid #c9c9cf', padding: '16px', marginBottom: 20 },
  formLabel: { fontSize: 12, color: '#4b5563', display: 'block', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' },
  input: { backgroundColor: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '6px', padding: '8px 12px', color: '#18181b', fontSize: '14px', width: '100%', boxSizing: 'border-box' },
  removeBtn: { backgroundColor: 'transparent', border: '1px solid #dc2626', color: '#dc2626', padding: '4px 10px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer', whiteSpace: 'nowrap' },
  empty: { color: '#71717a', fontSize: '14px', padding: '32px 0', textAlign: 'center' },
  waitStat: { fontSize: '13px', color: '#52525b' },
  clearBtn: { backgroundColor: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '6px 12px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer' },
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 },
  modal: { background: '#ffffff', borderRadius: 12, padding: 24, width: '100%', maxWidth: 480, boxShadow: '0 10px 30px rgba(0,0,0,0.25)' },
  matchBadge: { marginLeft: 6, background: '#fde047', color: '#18181b', borderRadius: 10, padding: '0 7px', fontSize: 12, fontWeight: 700 },
};

export default WaitingList;