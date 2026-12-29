import { useState, useEffect, useCallback, useRef } from 'react';
import { getCached, setCached, bustCache } from './dataCache';
import { supabase } from './supabaseClient';
import { useUser } from './UserContext';

const SUPABASE_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co';
const PAGE_SIZE = 25;
const PAUSE_EMAILS_KEY = 'kl_pause_application_emails';

// "Correspondence Contact" is a free-text field ("Name & Email") on the
// application, so applicants often type something like "Jane Doe
// jane@example.com" instead of a clean address. Resend rejects anything
// that isn't exactly "email@example.com" or "Name <email@example.com>", so
// pull just the email address out of whatever was typed. Returns null if no
// email-looking substring is found, so callers can fall back to app.email.
const extractEmail = (text) => {
  if (!text) return null;
  const match = String(text).match(/[^\s<>,;()]+@[^\s<>,;()]+\.[^\s<>,;()]+/);
  if (!match) return null;
  return match[0].replace(/[.,;:)\]]+$/, '');
};

// Applicants sometimes put their real email in the "Email" question but
// leave "Correspondence Contact" as just a name (or vice versa), or the two
// fields legitimately point at different people (e.g. the applicant's own
// email plus a case manager's). Send to every distinct valid address found
// across the candidates, rather than picking just one.
const recipientEmails = (...candidates) => {
  const seen = new Set();
  const result = [];
  for (const raw of candidates) {
    const addr = extractEmail(raw);
    if (!addr) continue;
    const key = addr.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(addr);
  }
  return result;
};

function Admissions({ onOpenClient }) {
  const { isAdmin, user, fullName } = useUser();
  const [applications, setApplications] = useState([]);
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  // Live, up-to-the-minute "owes a past balance" amount per matched client id,
  // recomputed from charges/payments whenever applications or clients reload —
  // the "past_balance" auto_flag text on the application itself is just a
  // one-time snapshot taken when the application was auto-processed, so it
  // goes stale the moment the client makes another payment.
  const [liveBalances, setLiveBalances] = useState({});

  // When on, "Accept"/"Deny" still updates records and creates client profiles
  // as normal — it just skips sending the applicant email. Useful for
  // bulk-accepting clients that were already accepted elsewhere. Remembered
  // in this browser so it stays off until you flip it back.
  const [emailsPaused, setEmailsPaused] = useState(() => localStorage.getItem(PAUSE_EMAILS_KEY) === 'true');
  const toggleEmailsPaused = () => {
    setEmailsPaused(prev => {
      const next = !prev;
      localStorage.setItem(PAUSE_EMAILS_KEY, next ? 'true' : 'false');
      return next;
    });
  };

  const [filter, setFilter] = useState('pending');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const [expanded, setExpanded] = useState(null);
  const [duplicateModal, setDuplicateModal] = useState(null);
  const [mergeReturningModal, setMergeReturningModal] = useState(null);
  const [mergeWizardOpen, setMergeWizardOpen] = useState(false);
  // Existing client's current balance, shown on the merge screens so staff can
  // see it before deciding where the merged profile should go.
  const [existingBalance, setExistingBalance] = useState(0);
  // Where to send the merged profile — asked on every merge (Quick Merge here,
  // the Merge Wizard asks its own copy of this at the bottom of its screen).
  const [quickMergeDestination, setQuickMergeDestination] = useState('');
  const [quickMergeSubType, setQuickMergeSubType] = useState('');
  // After a merge: { clientId, name, statusNote } — shows the "Merged" box with a View Client button
  const [mergedInfo, setMergedInfo] = useState(null);
  const [merging, setMerging] = useState(false);
  // Normal Accept/Deny flow: after clicking a sub-type, ask who the email is
  // addressed to ("you" for the applicant, or their name for a case manager / PO
  // / other third party) before actually sending. { app, emailType } while open.
  const [recipientPrompt, setRecipientPrompt] = useState(null);
  const [quickMergeRecipientType, setQuickMergeRecipientType] = useState('');
  const [acceptingId, setAcceptingId] = useState(null); // eslint-disable-line no-unused-vars
  const [sendingEmail, setSendingEmail] = useState(null);
  const [showEmailButtons, setShowEmailButtons] = useState(null);
  // Re-Review: a denied application staff want to reconsider — { app } while open,
  // plus the required note explaining why it's being brought back and reconsidered.
  const [reReviewModal, setReReviewModal] = useState(null);
  const [reReviewNote, setReReviewNote] = useState('');
  const [reReviewSaving, setReReviewSaving] = useState(false);

  const debounceTimer = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!e.target.closest('[data-email-dropdown]')) {
        setShowEmailButtons(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Whenever a new merge screen is opened, reset the destination choice and
  // look up the existing client's current balance (charges minus payments)
  // so it can be shown on both the Quick Merge screen and the Merge Wizard.
  useEffect(() => {
    setQuickMergeDestination('');
    setQuickMergeSubType('');
    setQuickMergeRecipientType('');
    const clientId = mergeReturningModal?.existingClient?.id;
    if (!clientId) { setExistingBalance(0); return; }
    (async () => {
      setExistingBalance(await computeClientBalance(clientId));
    })();
  }, [mergeReturningModal]);

  // Same calculation the client's own Payments tab uses (Clients.js's
  // fetchClientBalance): charges minus payments. This intentionally does NOT
  // fall back to the legacy clients.balance column the way process-application's
  // duplicate-flag check does — that column can hold stale Sobriety Hub/Airtable
  // data that no longer matches the client's real, actively-maintained ledger
  // (confirmed: a client flagged with a $275 "past balance" showed $0/$0 and
  // "Paid up" on their actual Payments tab). Showing charges-minus-payments here
  // keeps the merge screens consistent with what staff can verify on the profile.
  const computeClientBalance = async (clientId) => {
    const { data: charges } = await supabase.from('charges').select('amount').eq('client_id', clientId);
    const { data: payments } = await supabase.from('payments').select('amount').eq('client_id', clientId);
    const totalCharged = (charges || []).reduce((sum, c) => sum + (parseFloat(c.amount) || 0), 0);
    const totalPaid = (payments || []).reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
    // NOT clamped to 0 — a negative result is a real credit, and clamping it
    // away here was exactly why this used to show "$0.00" on a client who was
    // actually $180 ahead on their Payments tab, instead of matching what
    // their own profile shows.
    return totalCharged - totalPaid;
  };

  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);

    debounceTimer.current = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setCurrentPage(1);
    }, 300);

    return () => clearTimeout(debounceTimer.current);
  }, [search]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filter]);

  const applyApplicationFilters = useCallback(
    (query) => {
      if (filter !== 'all') {
        query = query.eq('status', filter);
      }

      if (debouncedSearch) {
        // first_name/last_name are separate columns, so a single-field match
        // against the whole typed string only ever catches a ONE-word
        // search. Typing a full name like "Torque Goodwin" needs the words
        // split and matched against first_name + last_name together too, or
        // it would always come back "no application found" even though the
        // applicant is right there in the table.
        const words = debouncedSearch.split(/\s+/).filter(Boolean);
        // Commas and parentheses are structural characters in PostgREST's
        // or()/and() filter syntax — strip them out of each piece so a
        // search term containing one can't break the query.
        const clean = (s) => s.replace(/[(),]/g, '');
        const term = clean(debouncedSearch);

        const orParts = [
          `first_name.ilike.%${term}%`,
          `last_name.ilike.%${term}%`,
          `email.ilike.%${term}%`,
          `phone.ilike.%${term}%`,
        ];

        if (words.length >= 2) {
          const first = clean(words[0]);
          const last = clean(words[words.length - 1]);
          const restAfterFirst = clean(words.slice(1).join(' '));
          const restBeforeLast = clean(words.slice(0, -1).join(' '));
          // "First Last" order
          orParts.push(`and(first_name.ilike.%${first}%,last_name.ilike.%${restAfterFirst}%)`);
          // "Last First" order, in case it was typed that way
          orParts.push(`and(first_name.ilike.%${restBeforeLast}%,last_name.ilike.%${last}%)`);
        }

        query = query.or(orParts.join(','));
      }

      return query;
    },
    [filter, debouncedSearch]
  );

  const fetchApplications = useCallback(async (force = false) => {
    const cacheKey = `admissions_${filter}_${debouncedSearch}_${currentPage}`;
    if (!force) {
      const cached = getCached(cacheKey);
      if (cached) { setApplications(cached.apps); setTotalCount(cached.total); setLoading(false); return; }
    }
    setLoading(true);

    try {
      const from = (currentPage - 1) * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;

      let countQuery = supabase
        .from('applications')
        .select('id', { count: 'exact', head: true });

      countQuery = applyApplicationFilters(countQuery);

      const { count, error: countError } = await countQuery;

      if (countError) {
        console.error('Error fetching application count:', countError);
        alert('There was a problem loading the admissions count.');
        setApplications([]);
        setTotalCount(0);
        return;
      }

      setTotalCount(count || 0);

      let dataQuery = supabase
        .from('applications')
        .select('*')
        .order('created_at', { ascending: false })
        .range(from, to);

      dataQuery = applyApplicationFilters(dataQuery);

      const { data, error: dataError } = await dataQuery;

      if (dataError) {
        console.error('Error fetching applications:', dataError);
        alert('There was a problem loading admissions.');
        setApplications([]);
        return;
      }

      setApplications(data || []);
      setCached(cacheKey, { apps: data || [], total: count || 0 });
    } catch (error) {
      console.error('Unexpected fetchApplications error:', error);
      alert('Something went wrong while loading admissions.');
      setApplications([]);
      setTotalCount(0);
    } finally {
      setLoading(false);
    }
  }, [currentPage, applyApplicationFilters, filter, debouncedSearch]);

  const fetchClients = useCallback(async () => {
    try {
      // Read every client a page at a time (the database sends at most 1,000 rows
      // per request) so the "Possible Duplicate" check sees all of them.
      const cls = [];
      for (let from = 0; from < 200000; from += 1000) {
        const { data: page, error: clientsError } = await supabase
          .from('clients')
          .select('id, first_name, last_name, date_of_birth, ssn, email, application_id, status, balance')
          .order('id')
          .range(from, from + 999);
        if (clientsError) { console.error('Error loading clients:', clientsError); break; }
        cls.push(...(page || []));
        if (!page || page.length < 1000) break;
      }
      setClients(cls);
    } catch (error) {
      console.error('Unexpected fetchClients error:', error);
    }
  }, []);

  useEffect(() => {
    fetchApplications();
  }, [fetchApplications]);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  const createClientFromApp = async (app) => {
    const { data: existingClient, error: existingError } = await supabase
      .from('clients')
      .select('id')
      .eq('application_id', app.id)
      .maybeSingle();

    if (existingError) return existingError;
    if (existingClient) return null;

    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();

    const uniqueId =
      (app.first_name || '').slice(0, 2).toLowerCase() +
      (app.last_name || '').slice(0, 2).toLowerCase() +
      (app.date_of_birth ? app.date_of_birth.replace(/-/g, '').slice(2) : '000000');

    const payload = {
      full_name: fullName,
      first_name: app.first_name || null,
      last_name: app.last_name || null,
      date_of_birth: app.date_of_birth || null,
      ssn: app.ssn || null,
      gender: app.assigned_sex || app.gender || null,
      ethnicity: app.ethnicity || null,
      marital_status: app.marital_status || null,
      unique_id: uniqueId,
      photo_url: app.photo_url || null,

      status: 'Accepted',
      level: 1,
      start_date: null,

      personal_status: app.current_situation || null,
      application_type: app.program || null,
      phone: app.phone || null,
      email: app.email || null,

      emergency_contact_name: app.emergency_contact_name || null,
      emergency_contact_phone: app.emergency_contact_phone || null,
      emergency_contact_relationship: app.emergency_contact_relationship || null,
      present_residence: app.present_residence || app.current_situation || null,

      po_name: app.po_name || null,
      po_phone: app.po_phone || null,
      po_email: app.po_email || null,
      on_probation: app.on_probation || null,
      on_parole: app.on_parole || null,
      sex_offender: app.sex_offender || null,
      criminal_history: app.criminal_history || null,

      substance_history: app.substance_history || null,
      treatment_history: app.attended_treatment || null,
      recovery_meetings: app.recovery_meetings || null,
      oud: app.oud_diagnosis || null,

      application_id: app.id,
      client_notes: app.client_notes || null,
      medication_details: app.medication_details || null,
      drug_of_choice: app.drug_of_choice || null,
    };

    const { data: existingForApp } = await supabase
      .from('clients')
      .select('id')
      .eq('application_id', app.id)
      .maybeSingle();

    // Also check by name for clients merged without application_id linkage
    const { data: existingByName } = !existingForApp ? await supabase
      .from('clients')
      .select('id')
      .eq('full_name', fullName)
      .not('status', 'in', '("Applied","Accepted","Waiting List","Pending","Active")')
      .maybeSingle() : { data: null };

    const matchedClient = existingForApp || existingByName;

    if (matchedClient) {
      // Already exists — update status to Accepted
      await supabase.from('clients').update({
        status: 'Accepted',
        house_id: null,
        start_date: null,
        discharge_date: null,
        application_id: app.id,
      }).eq('id', matchedClient.id);
      return null;
    }

    const { error } = await supabase.from('clients').insert([payload]);
    return error;
  };

  const sendTemplatedEmail = async (app, emailType, recipientType) => {
    setSendingEmail(emailType + app.id);
    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();

    // Determine status change
    const acceptTypes = ['accept_doc', 'accept_tx', 'accept_comm', 'accept_liveouts', 'accept_owes'];
    const denyTypes = ['deny_sex_offender', 'deny_disability', 'deny_general'];
    const newStatus = acceptTypes.includes(emailType) ? 'accepted' : denyTypes.includes(emailType) ? 'denied' : null;

        // If accepting, create or update client record
    if (newStatus === 'accepted') {
      setAcceptingId(app.id);
      const clientError = await createClientFromApp(app);
      if (clientError) {
        console.error('createClientFromApp error:', clientError);
        alert('Error creating client profile: ' + clientError.message);
        setSendingEmail(null);
        setAcceptingId(null);
        return;
      }

      // Also update any existing matching client to Accepted status
      const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
      const { data: existingClient } = await supabase
        .from('clients')
        .select('id, status')
        .or(`email.eq.${app.email},full_name.eq.${fullName}`)
        .maybeSingle();
      if (existingClient && existingClient.status !== 'Active') {
        await supabase.from('clients')
          .update({ status: 'Accepted', application_id: app.id })
          .eq('id', existingClient.id);
      }

      // "Accepted — Owes Balance": hold them off the waiting list until the past
      // balance is paid. Staff can still add them to the waiting list by hand
      // (the client profile warns first).
      if (emailType === 'accept_owes') {
        const { error: holdErr } = await supabase.from('clients')
          .update({ waitlist_hold: 'past_balance' })
          .eq('application_id', app.id);
        if (holdErr) console.error('waitlist hold error:', holdErr);
      }
    }

    // Update application status
    if (newStatus) {
      const { error } = await supabase.from('applications').update({ status: newStatus }).eq('id', app.id);
      if (error) {
        alert('Error updating status: ' + error.message);
        setSendingEmail(null);
        setAcceptingId(null);
        return;
      }
    }

    // Send email — to every distinct address found in Correspondence Contact
    // and the application's own Email field, since applicants sometimes fill
    // one but not the other.
    const emailRecipients = recipientEmails(app.correspondence_contact, app.email);
    // email send
    if (emailRecipients.length && !emailsPaused) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const authToken = session?.access_token || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';

        // Determine which disability questions were answered yes
        const disabilityWalking = app.disability_walking === 'Yes';
        const disabilityDressing = app.disability_dressing === 'Yes';

        // Fetch balance if needed
                let balance = 0;
        if (emailType === 'accept_owes') {
          // Try charges/payments calculation for most accurate balance
          const { data: existingClient } = await supabase.from('clients')
            .select('id')
            .or(`email.eq.${app.email},full_name.eq.${fullName}`)
            .maybeSingle();
          if (existingClient?.id) {
            // Clamp for the email only — a credit should never be quoted to
            // an applicant as a negative balance owed.
            balance = Math.max(0, await computeClientBalance(existingClient.id));
          }
        }

        await fetch(`${SUPABASE_URL}/functions/v1/send-application-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
          body: JSON.stringify({
            type: emailType,
            emails: emailRecipients,
            full_name: fullName,
            disability_walking: disabilityWalking,
            disability_dressing: disabilityDressing,
            balance,
            recipient_type: recipientType || 'client',
          }),
        });
      } catch (err) {
        console.error('send-application-email error:', err);
      }
    }

    setApplications(prev => prev.filter(a => !(a.id === app.id && newStatus)));
    setShowEmailButtons(null);
    bustCache();
    await fetchApplications(true);
    await fetchClients();
    setSendingEmail(null);
    setAcceptingId(null);
  };

  const deleteApplication = async (id) => {
    if (!window.confirm('Permanently delete this application? This cannot be undone.')) return;
    const { error } = await supabase.from('applications').delete().eq('id', id);
    if (error) { alert('Error deleting application: ' + error.message); return; }
    setApplications(prev => prev.filter(a => a.id !== id));
    bustCache();
    fetchApplications(true);
  };

  // Moves a misfiled application over to the Keys to Kinship pipeline
  // without ever marking it accepted or denied here — it lands as a new
  // pending Kinship application, and the original Admissions application
  // is removed so it doesn't sit around in both places. Only the fields
  // that have a real equivalent on the Kinship form carry over; family-
  // specific fields (children, co-applicant, employment, etc.) are left
  // for staff to fill in once they review it there.
  const moveToKinship = async (app) => {
    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
    if (!window.confirm(`Move ${fullName || 'this application'} to Keys to Kinship? It will be removed from Admissions.`)) return;

    const payload = {
      status: 'pending',
      primary_first_name: app.first_name || null,
      primary_last_name: app.last_name || null,
      primary_dob: app.date_of_birth || null,
      primary_phone: app.phone || null,
      primary_email: app.email || null,
      primary_address: app.present_residence || null,
      drug_of_choice: app.drug_of_choice || null,
      sober_date: app.sober_date || null,
      attended_treatment: app.attended_treatment || null,
      takes_medication: app.takes_medication || null,
      medication_details: app.medication_details || null,
      ec_first_name: app.emergency_contact_name || null,
      ec_relationship: app.emergency_contact_relationship || null,
      ec_phone: app.emergency_contact_phone || null,
      on_probation: app.on_probation || null,
      on_parole: app.on_parole || null,
      po_name: app.po_name || null,
      po_phone: app.po_phone || null,
      criminal_history: app.criminal_history || null,
      sex_offender: app.sex_offender || null,
      sex_offense_details: app.sex_offense_details || null,
      primary_signature: app.signature || null,
      staff_notes: `Moved from Admissions (originally submitted ${app.created_at ? new Date(app.created_at).toLocaleDateString('en-US') : 'unknown date'}). Family-specific fields (children, co-applicant, employment) were not on the original Admissions application — fill in as needed.`,
    };

    const { error: insertError } = await supabase.from('kinship_applications').insert([payload]);
    if (insertError) { alert('Error moving to Kinship: ' + insertError.message); return; }

    const { error: deleteError } = await supabase.from('applications').delete().eq('id', app.id);
    if (deleteError) {
      alert('Moved to Kinship, but could not remove the original Admissions application: ' + deleteError.message);
    }
    setApplications(prev => prev.filter(a => a.id !== app.id));
    bustCache();
    fetchApplications(true);
  };

  const updateStatus = async (id, status) => { // eslint-disable-line no-unused-vars
    const app = applications.find((a) => a.id === id);
    if (!app) { alert('Application not found.'); return; }
    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();

    try {
      if (status === 'accepted') {
        setAcceptingId(id);
        const clientError = await createClientFromApp(app);
        if (clientError) console.error('createClientFromApp error:', clientError);
      }

      const { error } = await supabase.from('applications').update({ status }).eq('id', id);
      if (error) { alert('Error updating application: ' + error.message); return; }

      // Send email via edge function for manual decisions
      if (app.email && !emailsPaused) {
        const { data: { session } } = await supabase.auth.getSession();
        const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';
        const authToken = session?.access_token || ANON_KEY;
        fetch(`${SUPABASE_URL}/functions/v1/send-application-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
          body: JSON.stringify({
            type: status === 'denied' ? 'denied_manual' : 'accepted_manual',
            email: app.email,
            correspondence_contact: app.correspondence_contact || null,
            full_name: fullName,
            current_situation: app.current_situation || null,
            flag: app.auto_flag,
            balance: app.auto_flag?.includes('past_balance') ? parseFloat((app.flag_reason || '').match(/\$([\d.]+)/)?.[1] || 0) : null,
          }),
        }).catch(err => console.error('send-application-email error:', err));
      }

      setApplications(prev => prev.map(a => a.id === id ? { ...a, status } : a));
      bustCache();
      fetchApplications(true);
      fetchClients();
    } catch (err) {
      console.error('updateStatus error:', err);
      alert('Something went wrong: ' + err.message);
    } finally {
      setAcceptingId(null);
    }
  };

  // Bring a denied application back for another look — requires a note explaining
  // why, which gets logged on the application (same append-only pattern as the
  // merge note below) so there's always a record of why a decision got revisited.
  const submitReReview = async () => {
    const app = reReviewModal;
    if (!app) return;
    if (!reReviewNote.trim()) { alert('Please explain why this application is being re-reviewed.'); return; }
    setReReviewSaving(true);
    try {
      const stamp = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      const who = fullName || user?.email || 'Staff';
      const logLine = `Re-reviewed on ${stamp} by ${who}: ${reReviewNote.trim()} (was Denied → back to Pending)`;
      const newNotes = [app.notes, logLine].filter(Boolean).join('\n');
      const { error } = await supabase.from('applications').update({ status: 'pending', notes: newNotes }).eq('id', app.id);
      if (error) { alert('Error re-opening application: ' + error.message); return; }
      setApplications(prev => prev.map(a => a.id === app.id ? { ...a, status: 'pending', notes: newNotes } : a));
      bustCache();
      fetchApplications(true);
      setReReviewModal(null);
      setReReviewNote('');
    } catch (err) {
      console.error('submitReReview error:', err);
      alert('Something went wrong: ' + err.message);
    } finally {
      setReReviewSaving(false);
    }
  };

  // An application that has already been merged into an existing client profile
  const MERGED_NOTE = 'Merged with existing client profile';
  const isMerged = (app) => (app.notes || '').includes(MERGED_NOTE);
  const mergedClientFor = (app) => clients.find(c => c.application_id === app.id) || null;

  // Destination labels shown on the merge screens and recorded in the application's notes.
  const DESTINATION_LABELS = { applied: 'Applied', accepted: 'Accepted', denied: 'Denied', archived: 'Archived', active: 'Active' };

  // Runs after BOTH Quick Merge and the Merge Wizard, once staff has chosen
  // where the merged client's profile should go:
  //  - Applied: client status -> Applied, application stays pending (same as before)
  //  - Accepted / Denied: client status -> Accepted/Denied, application -> accepted/denied,
  //    and the matching templated email is sent (same sub-types as the normal Accept/Deny flow)
  //  - Archived: client status -> Archived, application -> archived
  //  - Active: client status -> Active (unless already Active), application -> accepted
  //    so it drops out of the pending queue either way. This is a simple status flip —
  //    it does NOT run the full move-in flow from Clients.js (no house assignment,
  //    no $150 move-in fee, no confirmed-move-in-notify email). If a merged client needs
  //    the full move-in treatment, do that from their client profile after merging.
  // In every case: the returning_merge flag/reason is cleared and a note is added so the
  // "Merge with Existing" prompt goes away, and a "Merged" box with a View Client button shows.
  const finishMerge = async (app, existingClient, destination, subType, recipientType) => {
    const { data: cur } = await supabase.from('clients').select('id, status, full_name, email').eq('id', existingClient.id).maybeSingle();
    const curStatus = cur?.status || existingClient.status;
    const fullName = cur?.full_name || existingClient.full_name || `${app.first_name || ''} ${app.last_name || ''}`.trim();
    const emailRecipients = recipientEmails(app.correspondence_contact, app.email, cur?.email, existingClient.email);

    let statusNote = '';
    let newAppStatus = 'pending';

    if (destination === 'applied') {
      if (curStatus !== 'Applied') {
        const { error } = await supabase.from('clients').update({ status: 'Applied' }).eq('id', existingClient.id);
        if (!error) statusNote = `Status changed from ${curStatus} to Applied.`;
      }
      newAppStatus = 'pending';
    } else if (destination === 'archived') {
      if (curStatus !== 'Archived') {
        const { error } = await supabase.from('clients').update({ status: 'Archived' }).eq('id', existingClient.id);
        if (!error) statusNote = `Status changed from ${curStatus} to Archived.`;
      }
      newAppStatus = 'archived';
    } else if (destination === 'active') {
      if (curStatus !== 'Active') {
        const { error } = await supabase.from('clients').update({ status: 'Active' }).eq('id', existingClient.id);
        if (!error) statusNote = `Status changed from ${curStatus} to Active.`;
      }
      newAppStatus = 'accepted';
    } else if (destination === 'accepted' || destination === 'denied') {
      const newClientStatus = destination === 'accepted' ? 'Accepted' : 'Denied';
      const { error } = await supabase.from('clients').update({ status: newClientStatus }).eq('id', existingClient.id);
      if (!error) statusNote = `Status changed from ${curStatus} to ${newClientStatus}.`;
      if (subType === 'accept_owes') {
        await supabase.from('clients').update({ waitlist_hold: 'past_balance' }).eq('id', existingClient.id);
      }
      newAppStatus = destination;

      if (emailRecipients.length && !emailsPaused && subType) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          const authToken = session?.access_token || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';
          const disabilityWalking = app.disability_walking === 'Yes';
          const disabilityDressing = app.disability_dressing === 'Yes';
          let balance = 0;
          if (subType === 'accept_owes') {
            // Clamp for the email only — a credit should never be quoted to
            // an applicant as a negative balance owed.
            balance = Math.max(0, await computeClientBalance(existingClient.id));
          }
          await fetch(`${SUPABASE_URL}/functions/v1/send-application-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
            body: JSON.stringify({
              type: subType,
              emails: emailRecipients,
              full_name: fullName,
              disability_walking: disabilityWalking,
              disability_dressing: disabilityDressing,
              balance,
              recipient_type: recipientType || 'client',
            }),
          });
        } catch (err) {
          console.error('send-application-email error (merge):', err);
        }
      }
    }

    const remainingFlags = (app.auto_flag || '').split(',').map(f => f.trim()).filter(f => f && f !== 'returning_merge');
    const remainingReasons = (app.flag_reason || '').split(' | ').filter(r => r && !/^Returning client/i.test(r));
    const stamp = new Date().toLocaleDateString('en-US');
    await supabase.from('applications').update({
      status: newAppStatus,
      auto_flag: remainingFlags.length ? remainingFlags.join(',') : null,
      flag_reason: remainingReasons.length ? remainingReasons.join(' | ') : null,
      notes: [app.notes, `${MERGED_NOTE} (${fullName}) on ${stamp} → ${DESTINATION_LABELS[destination] || destination}.${statusNote ? ' ' + statusNote : ''}`].filter(Boolean).join('\n'),
    }).eq('id', app.id);

    setApplications(prev => newAppStatus === 'pending' ? prev : prev.filter(a => a.id !== app.id));
    setMergedInfo({ clientId: existingClient.id, name: fullName, statusNote });
    bustCache();
  };

  const findDuplicate = (app) => {
    if (app.status !== 'pending') return null;
    if (isMerged(app)) return null; // already merged — no more duplicate prompt

    const firstLower = app.first_name?.toLowerCase().trim();
    const lastLower = app.last_name?.toLowerCase().trim();
    const appEmail = app.email?.toLowerCase().trim();
    const appDob = app.date_of_birth;
    const appSsn = app.ssn?.replace(/\D/g, '');
    // Mirrors the server-side matching rule in process-application:
    // SSN match alone = duplicate, name + email = duplicate, name + DOB = duplicate.
    // (Previously this required a name match even for SSN, and never checked
    // email at all — so an SSN-only match the server flagged could be
    // invisible here, which is what caused the "unknown" client in the
    // Merge Wizard.)
    const clientMatch = clients.find((c) => {
      if (c.application_id === app.id) return false; // same app
      const nameMatch = c.first_name?.toLowerCase().trim() === firstLower &&
                        c.last_name?.toLowerCase().trim() === lastLower;
      const emailMatch = appEmail && c.email?.toLowerCase().trim() === appEmail;
      const dobMatch = appDob && c.date_of_birth && c.date_of_birth === appDob;
      const ssnMatch = appSsn && appSsn.length >= 4 && c.ssn?.replace(/\D/g, '') === appSsn;
      return ssnMatch || (nameMatch && emailMatch) || (nameMatch && dobMatch);
    });
    if (clientMatch) return clientMatch;

    // For other pending apps, name match alone is enough (same person applying twice)
    const appMatch = applications.find((a) =>
      a.id !== app.id &&
      a.status === 'pending' &&
      a.first_name?.toLowerCase().trim() === firstLower &&
      a.last_name?.toLowerCase().trim() === lastLower
    );
    if (appMatch) return { ...appMatch, isApplication: true };

    return null;
  };

  // Recompute live "past balance" amounts for every pending, past-balance-flagged
  // application — charges minus payments only, same as computeClientBalance
  // above and the client's own Payments tab. Deliberately does NOT fall back
  // to the legacy clients.balance column the way process-application's
  // original flag text did: that column can hold stale Sobriety Hub/Airtable
  // data (confirmed case: a client's clients.balance still said -$555 owed
  // from the old system, long after their real charges/payments ledger had
  // moved to a $180 credit). Falling back to it here would just reproduce
  // the exact staleness this live badge exists to fix.
  useEffect(() => {
    const flaggedApps = applications.filter(
      (a) => a.status === 'pending' && (a.auto_flag || '').includes('past_balance')
    );
    if (!flaggedApps.length || !clients.length) {
      setLiveBalances({});
      return;
    }

    const matchedClientIds = new Set();
    flaggedApps.forEach((app) => {
      const match = findDuplicate(app);
      if (match && !match.isApplication) matchedClientIds.add(match.id);
    });

    const clientIds = [...matchedClientIds];
    if (!clientIds.length) {
      setLiveBalances({});
      return;
    }

    let cancelled = false;
    (async () => {
      const [{ data: charges }, { data: payments }] = await Promise.all([
        supabase.from('charges').select('client_id, amount').in('client_id', clientIds),
        supabase.from('payments').select('client_id, amount').in('client_id', clientIds),
      ]);

      const chargeTotals = {};
      (charges || []).forEach((c) => {
        chargeTotals[c.client_id] = (chargeTotals[c.client_id] || 0) + (parseFloat(c.amount) || 0);
      });
      const paymentTotals = {};
      (payments || []).forEach((p) => {
        paymentTotals[p.client_id] = (paymentTotals[p.client_id] || 0) + (parseFloat(p.amount) || 0);
      });

      const balances = {};
      clientIds.forEach((id) => {
        balances[id] = Math.max(0, (chargeTotals[id] || 0) - (paymentTotals[id] || 0));
      });

      if (!cancelled) setLiveBalances(balances);
    })();

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applications, clients]);

  const handleIgnore = () => {
    if (!duplicateModal) return;
    setDuplicateModal(null);
  };

  const handleMergeReturning = async () => {
    if (!mergeReturningModal) return;
    const { app, existingClient } = mergeReturningModal;

    if (!existingClient || !existingClient.id) {
      alert('Could not merge: no existing client record was found to merge into. Try "Merge Wizard" instead, or double-check the matching client exists.');
      return;
    }
    if (!quickMergeDestination) {
      alert('Choose where this client\'s profile should go before merging.');
      return;
    }
    if ((quickMergeDestination === 'accepted' || quickMergeDestination === 'denied') && !quickMergeSubType) {
      alert(`Choose a ${quickMergeDestination === 'accepted' ? 'acceptance' : 'denial'} reason before merging.`);
      return;
    }
    if ((quickMergeDestination === 'accepted' || quickMergeDestination === 'denied') && !quickMergeRecipientType) {
      alert('Choose who the email is addressed to before merging.');
      return;
    }

    setMerging(true);
    try {
      const { data, error } = await supabase.from('clients').update({
        first_name: app.first_name || existingClient.first_name,
        last_name: app.last_name || existingClient.last_name,
        phone: app.phone || existingClient.phone,
        email: app.email || existingClient.email,
        date_of_birth: app.date_of_birth || existingClient.date_of_birth,
        ssn: app.ssn || existingClient.ssn,
        gender: app.assigned_sex || app.gender || existingClient.gender,
        po_name: app.po_name || existingClient.po_name,
        po_phone: app.po_phone || existingClient.po_phone,
        sponsor_name: app.sponsor_name || existingClient.sponsor_name,
        sponsor_phone: app.sponsor_phone || existingClient.sponsor_phone,
        application_id: app.id,
      }).eq('id', existingClient.id).select();

      if (error) throw error;

      if (!data || data.length === 0) {
        // No error, but no row was actually updated — usually a Supabase RLS
        // policy silently blocking the update rather than a real failure.
        alert('The merge did not go through: no matching client record could be updated (this usually means a permissions rule is blocking it). Nothing was changed — please tell Jaz/dev so the RLS policy on "clients" can be checked.');
        setMerging(false);
        return;
      }

      await finishMerge(app, existingClient, quickMergeDestination, quickMergeSubType, quickMergeRecipientType);
      setMergeReturningModal(null);
      await fetchApplications(true);
      await fetchClients();
    } catch (err) {
      console.error('Merge with Existing error:', err);
      alert('Error merging client: ' + (err.message || err));
    } finally {
      setMerging(false);
    }
  };

  const statusColor = (status) => {
    if (status === 'accepted') return '#16a34a';
    if (status === 'denied') return '#dc2626';
    return '#ca8a04';
  };

  const fmt = (val) => val || '—';

  const totalPages = Math.ceil(totalCount / PAGE_SIZE);
  const rangeStart = totalCount === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(currentPage * PAGE_SIZE, totalCount);

  const flagInfo = (flag, flagReason, liveBalance) => {
    if (flag === 'sex_offender') return { icon: '🚫', color: '#dc2626', label: 'Auto-denied: Registered sex offender' };
    if (flag === 'not_allowed_back') return { icon: '🚫', color: '#dc2626', label: 'Auto-denied: Client is flagged as not allowed back' };
    if (flag === 'disability_review') return { icon: '♿', color: '#c2410c', label: 'Needs review: Disability indicated' };
    if (flag === 'past_balance') {
      const staleMatch = (flagReason || '').match(/\$([\d.]+)/);
      const staleAmt = staleMatch ? parseFloat(staleMatch[1]) : null;
      // liveBalance is undefined when we couldn't re-match this application to
      // a client yet (still loading, or no match found) — fall back to the
      // stale snapshot text in that case rather than showing nothing.
      if (liveBalance === undefined) {
        const amt = staleAmt !== null ? ` of $${staleAmt.toFixed(2)}` : '';
        return { icon: '💰', color: '#c2410c', label: `Needs review: Returning client with outstanding balance${amt}` };
      }
      if (liveBalance > 0) {
        return { icon: '💰', color: '#c2410c', label: `Needs review: Returning client with outstanding balance of $${liveBalance.toFixed(2)}` };
      }
      const staleNote = staleAmt !== null ? ` (was $${staleAmt.toFixed(2)} when flagged)` : '';
      return { icon: '✅', color: '#2563eb', label: `Returning client — balance now settled${staleNote}` };
    }
    if (flag === 'returning_merge') return { icon: '🔄', color: '#2563eb', label: 'Returning client — merge with existing profile' };
    if (flag === 'needs_review_before_readmit') return { icon: '⚠️', color: '#c2410c', label: 'Needs review by upper management before re-admitting' };
    return { icon: '⚠', color: '#c2410c', label: flag };
  };

  const getFlags = (app, duplicate) => {
    if (!app.auto_flag) return [];
    const matchedClientId = duplicate && !duplicate.isApplication ? duplicate.id : null;
    const liveBalance = matchedClientId != null ? liveBalances[matchedClientId] : undefined;
    return app.auto_flag.split(',').map(f => flagInfo(f.trim(), app.flag_reason, liveBalance));
  };

  const renderCard = (app, duplicate, isReview) => {
    const flags = getFlags(app, duplicate);
    return (
      <div key={app.id} style={{ ...s.card, ...(isReview ? { borderColor: '#fb923c44', borderWidth: '1px', borderStyle: 'solid' } : {}) }}>
        <div style={s.cardHeader}>
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span style={s.name}>{fmt(app.first_name)} {fmt(app.last_name)}</span>
              {duplicate && app.status === 'pending' && (
                <span style={s.dupBadge}>
                  ⚠ Possible Duplicate
                </span>
              )}
            </div>
            <p style={s.meta}>{fmt(app.email)} · {fmt(app.phone)}</p>
            <p style={s.meta}>Applied: {app.created_at ? new Date(app.created_at).toLocaleDateString() : '—'}</p>
            {flags.length > 0 && (
              <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {flags.map((f, i) => (
                  <div key={i} style={{ padding: '8px 12px', background: '#ffffff', borderRadius: '8px', borderLeft: `3px solid ${f.color}`, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '14px' }}>{f.icon}</span>
                    <span style={{ fontSize: '14px', color: f.color, fontWeight: '500' }}>{f.label}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <span style={{ ...s.badge, backgroundColor: statusColor(app.status) }}>
            {app.status ? app.status.charAt(0).toUpperCase() + app.status.slice(1) : 'Pending'}
          </span>
        </div>

        <div style={s.snapshot}>
          {[
            ['Gender', app.gender || app.assigned_sex], ['Program', app.program],
            ['Lived Here Before?', app.lived_here_before], ['On Disability?', app.on_disability],
            ...(app.on_disability === 'Yes' ? [
              ['Difficulty Concentrating/Memory?', app.disability_concentrating],
              ['Difficulty Walking/Stairs?', app.disability_walking],
              ['Difficulty Dressing/Bathing?', app.disability_dressing],
              ['Able to Work?', app.able_to_work],
            ] : []),
            ['Substance History?', app.substance_history], ['Registered Sex Offender?', app.sex_offender],
            ['Correspondence Contact', app.correspondence_contact], ['Current Situation', app.current_situation],
          ].map(([label, val]) => (
            <div key={label} style={s.snapshotItem}>
              <span style={s.snapshotLabel}>{label}</span>
              <span style={s.snapshotVal}>{fmt(val)}</span>
            </div>
          ))}
        </div>

        <div style={s.cardActions}>
          <button style={s.viewBtn} onClick={() => setExpanded(expanded === app.id ? null : app.id)}>
            {expanded === app.id ? 'Hide Application' : 'View Full Application'}
          </button>
            {isMerged(app) && (() => {
              const mc = mergedClientFor(app);
              return (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '6px 12px', background: '#dcfce7', border: '1px solid #16a34a', borderRadius: '8px', color: '#16a34a', fontSize: '14px', fontWeight: '500' }}>
                  ✓ Merged{mc ? ` with ${mc.first_name || ''} ${mc.last_name || ''}`.trimEnd() : ''}
                  {mc && onOpenClient && (
                    <button onClick={() => onOpenClient(mc.id)}
                      style={{ background: '#16a34a', color: '#ffffff', border: 'none', borderRadius: '6px', padding: '3px 10px', fontSize: '13px', cursor: 'pointer', fontWeight: '600' }}>
                      View Client
                    </button>
                  )}
                </span>
              );
            })()}
            {!isMerged(app) && (app.auto_flag?.includes('returning_merge') || app.auto_flag?.includes('past_balance') || (duplicate && !duplicate.isApplication)) && app.status === 'pending' && (
            <button style={{ padding: '7px 14px', background: '#dbeafe', border: '1px solid #2563eb', borderRadius: '8px', color: '#2563eb', fontSize: '14px', cursor: 'pointer', fontWeight: '500' }}
              onClick={async () => {
                try {
                  let existing = duplicate && !duplicate.isApplication ? duplicate : null;
                  if (existing) {
                    const { data: fullClient, error } = await supabase.from('clients').select('*').eq('id', existing.id).maybeSingle();
                    if (error) throw error;
                    existing = fullClient || existing;
                  } else {
                    // Fall back to the exact same matching rule the server uses in
                    // process-application: SSN match alone = duplicate, name+email =
                    // duplicate, name+DOB = duplicate. The old version here only did an
                    // exact, case-sensitive email/full_name lookup, which could miss the
                    // very client the server had already matched (e.g. an SSN-only match)
                    // and silently fall through to a placeholder "unknown" client below.
                    // Read every client a page at a time — the database sends at most
                    // 1,000 rows per request, and there are more clients than that.
                    const allClients = [];
                    for (let from = 0; from < 200000; from += 1000) {
                      const { data: page, error } = await supabase.from('clients').select('*').order('id').range(from, from + 999);
                      if (error) throw error;
                      allClients.push(...(page || []));
                      if (!page || page.length < 1000) break;
                    }
                    const firstLower = (app.first_name || '').toLowerCase().trim();
                    const lastLower = (app.last_name || '').toLowerCase().trim();
                    const appEmail = (app.email || '').toLowerCase().trim();
                    const appDob = app.date_of_birth;
                    const appSsn = app.ssn?.replace(/\D/g, '');
                    existing = (allClients || []).find((c) => {
                      const nameMatch = c.first_name?.toLowerCase().trim() === firstLower &&
                                        c.last_name?.toLowerCase().trim() === lastLower;
                      const emailMatch = appEmail && c.email?.toLowerCase().trim() === appEmail;
                      const dobMatch = appDob && c.date_of_birth && c.date_of_birth === appDob;
                      const ssnMatch = appSsn && appSsn.length >= 4 && c.ssn?.replace(/\D/g, '') === appSsn;
                      return ssnMatch || (nameMatch && emailMatch) || (nameMatch && dobMatch);
                    }) || null;
                  }
                  setMergeReturningModal({ app, existingClient: existing || { id: null, full_name: 'unknown', email: '' } });
                  setMergeWizardOpen(false);
                } catch (err) {
                  console.error('Merge with Existing error:', err);
                  alert('Could not open the merge screen: ' + (err.message || err));
                }
              }}>
              🔄 Merge with Existing
            </button>
            )}          {app.status === 'pending' && (
            <div style={{ position: 'relative' }} data-email-dropdown>
              <button
                style={{ ...s.acceptBtn, background: '#dcfce7', border: '1px solid #16a34a', color: '#16a34a' }}
                onClick={() => setShowEmailButtons(showEmailButtons === app.id + '_accept' ? null : app.id + '_accept')}>
                ✓ Accept ▾
              </button>
              {showEmailButtons === app.id + '_accept' && (
                <div data-email-dropdown style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', zIndex: 50, minWidth: '220px', boxShadow: '0 8px 24px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
                  {[
                    { type: 'accept_doc', label: '📋 DOC Acceptance', desc: 'Waiting for parole confirmation' },
                    { type: 'accept_tx', label: '🏥 Treatment (TX) Acceptance', desc: 'Asks for move-in date' },
                    { type: 'accept_comm', label: '🏘 Community Acceptance', desc: 'Asks for move-in date' },
                    { type: 'accept_liveouts', label: '🏠 Live-Outs Acceptance', desc: 'Asks about starting this weekend' },
                    { type: 'accept_owes', label: '💰 Accepted — Owes Balance', desc: 'Payment instructions with balance' },
                  ].map(btn => (
                    <button key={btn.type}
                      disabled={sendingEmail === btn.type + app.id}
                      onClick={() => { setShowEmailButtons(null); setRecipientPrompt({ app, emailType: btn.type }); }}
                      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: 'transparent', border: 'none', borderBottom: '1px solid #c9c9cf', cursor: 'pointer', color: '#18181b' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#f7f7f9'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                      <div style={{ fontSize: '13px', fontWeight: '600' }}>{sendingEmail === btn.type + app.id ? 'Sending...' : btn.label}</div>
                      <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '2px' }}>{btn.desc}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {app.status === 'pending' && (
            <div style={{ position: 'relative' }} data-email-dropdown>
              <button
                style={s.denyBtn}
                onClick={() => setShowEmailButtons(showEmailButtons === app.id + '_deny' ? null : app.id + '_deny')}>
                ✕ Deny ▾
              </button>
              {showEmailButtons === app.id + '_deny' && (
                <div data-email-dropdown style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', zIndex: 50, minWidth: '220px', boxShadow: '0 8px 24px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
                  {[
                    { type: 'deny_sex_offender', label: '🚫 Sex Offender Denial' },
                    { type: 'deny_disability', label: '♿ Disability Denial' },
                    { type: 'deny_general', label: '📄 General Denial' },
                  ].map(btn => (
                    <button key={btn.type}
                      disabled={sendingEmail === btn.type + app.id}
                      onClick={() => { setShowEmailButtons(null); setRecipientPrompt({ app, emailType: btn.type }); }}
                      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: 'transparent', border: 'none', borderBottom: '1px solid #c9c9cf', cursor: 'pointer', color: '#18181b' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#f7f7f9'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                      <div style={{ fontSize: '13px', fontWeight: '600' }}>{sendingEmail === btn.type + app.id ? 'Sending...' : btn.label}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {app.status === 'pending' && (
            <button style={{ padding: '7px 14px', background: 'transparent', border: '1px solid #ffedd5', borderRadius: '8px', color: '#c2410c', fontSize: '14px', cursor: 'pointer', fontWeight: '500' }}
              onClick={() => moveToKinship(app)}>
              → Move to Kinship
            </button>
          )}
          {app.status === 'denied' && (
            <button style={{ padding: '7px 14px', background: '#fef3c7', border: '1px solid #d97706', borderRadius: '8px', color: '#92400e', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}
              onClick={() => { setReReviewModal(app); setReReviewNote(''); }}>
              🔄 Re-Review
            </button>
          )}
          {isAdmin && (
            <button style={{ padding: '7px 14px', background: 'transparent', border: '1px solid #fee2e2', borderRadius: '8px', color: '#dc2626', fontSize: '14px', cursor: 'pointer', fontWeight: '500' }}
              onClick={() => deleteApplication(app.id)}>
              🗑 Delete
            </button>
          )}
        </div>

        {expanded === app.id && (
          <div style={s.fullApp}>
            <p style={s.sectionDivider}>General Info</p>
            <div style={s.fullGrid}>
              {[
                ['First Name', app.first_name], ['Last Name', app.last_name],
                ['Email', app.email], ['Phone', app.phone],
                ['Date of Birth', app.date_of_birth], ['SSN', app.ssn],
                ['Gender', app.gender || app.assigned_sex], ['Ethnicity', app.ethnicity],
                ['Marital Status', app.marital_status], ['Present Residence', app.present_residence],
                ['Has ID?', app.has_id], ['Has SS Card?', app.has_ss_card],
                ['Employment Status', app.employment_status], ['Employer Name', app.employer_name],
                ['Program', app.program], ['Lived Here Before?', app.lived_here_before],
                ['Current Situation', app.current_situation], ['On Disability?', app.on_disability],
                ['Difficulty Concentrating?', app.disability_concentrating],
                ['Difficulty Walking?', app.disability_walking],
                ['Difficulty Dressing?', app.disability_dressing],
                ['Able to Work?', app.able_to_work], ['Agree to Volunteer?', app.agree_to_volunteer],
                ['Allergy Info', app.allergy_info], ['Doctor Info', app.doctor_info],
                ['Correspondence Contact', app.correspondence_contact],
              ].map(([label, val]) => val ? (
                <div key={label} style={s.fullItem}>
                  <span style={s.fullLabel}>{label}</span>
                  <span style={s.fullVal}>{val}</span>
                </div>
              ) : null)}
            </div>
            <p style={s.sectionDivider}>Recovery</p>
            <div style={s.fullGrid}>
              {[
                ['Substance History?', app.substance_history], ['Drug of Choice', app.drug_of_choice],
                ['Sober Date', app.sober_date], ['OUD Diagnosis', app.oud_diagnosis],
                ['Recovery Meetings', app.recovery_meetings], ['Attended Treatment?', app.attended_treatment],
                ['Takes Medication?', app.takes_medication],
              ].map(([label, val]) => val ? (
                <div key={label} style={s.fullItem}>
                  <span style={s.fullLabel}>{label}</span>
                  <span style={s.fullVal}>{val}</span>
                </div>
              ) : null)}
            </div>
            <p style={s.sectionDivider}>Emergency Contacts</p>
            <div style={s.fullGrid}>
              {[
                ['Emergency Contact Name', app.emergency_contact_name],
                ['Emergency Contact Phone', app.emergency_contact_phone],
                ['Emergency Contact Relationship', app.emergency_contact_relationship],
                ['Collateral Contacts', app.collateral_contacts],
              ].map(([label, val]) => val ? (
                <div key={label} style={s.fullItem}>
                  <span style={s.fullLabel}>{label}</span>
                  <span style={s.fullVal}>{val}</span>
                </div>
              ) : null)}
            </div>
            <p style={s.sectionDivider}>Legal</p>
            <div style={s.fullGrid}>
              {[
                ['On Probation?', app.on_probation], ['On Parole?', app.on_parole],
                ['Parole Officer', app.po_name], ['PO Phone', app.po_phone],
                ['PO Email', app.po_email],
                ['Criminal History', app.criminal_history], ['Sex Offender?', app.sex_offender],
                ['Sex Offense Details', app.sex_offense_details],
              ].map(([label, val]) => val ? (
                <div key={label} style={s.fullItem}>
                  <span style={s.fullLabel}>{label}</span>
                  <span style={s.fullVal}>{val}</span>
                </div>
              ) : null)}
            </div>
            {app.medication_details && (() => {
              let meds = [];
              try { meds = JSON.parse(app.medication_details); } catch { meds = []; }
              return meds.length > 0 ? (<>
                <p style={s.sectionDivider}>Medications</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
                  {meds.map((m, i) => (
                    <div key={i} style={s.fullItem}>
                      <span style={s.fullLabel}>Medication {i + 1}</span>
                      <span style={s.fullVal}>
                        {[m.name, m.dosage, m.intake && `${m.intake}x/day`, m.count && `qty ${m.count}`, m.notes].filter(Boolean).join(' · ') || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </>) : null;
            })()}
            {app.treatment_details && (() => {
              let treatments = [];
              try { treatments = JSON.parse(app.treatment_details); } catch { treatments = []; }
              return treatments.length > 0 ? (<>
                <p style={s.sectionDivider}>Treatment History</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
                  {treatments.map((t, i) => (
                    <div key={i} style={s.fullItem}>
                      <span style={s.fullLabel}>Treatment {i + 1}</span>
                      <span style={s.fullVal}>
                        {[t.name, t.level_of_care, t.contact_name, t.contact_phone, t.contact_email, t.was_referred && `Referred: ${t.was_referred}`, t.referral_date && `Referral: ${t.referral_date}`, t.discharge_date && `Discharge: ${t.discharge_date}`].filter(Boolean).join(' · ') || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </>) : null;
            })()}
            <p style={s.sectionDivider}>Information Accuracy</p>
            <div style={s.fullGrid}>
              {[
                ['Form Completed By', app.form_completed_by], ['Agreed to Rules?', app.agree_to_rules],
                ['Agreed to KL Levels?', app.agree_to_levels], ['Client Notes', app.client_notes],
                ['Signature', app.signature],
              ].map(([label, val]) => val ? (
                <div key={label} style={s.fullItem}>
                  <span style={s.fullLabel}>{label}</span>
                  <span style={s.fullVal}>{val}</span>
                </div>
              ) : null)}
            </div>
            {app.notes && (
              <>
                <p style={s.sectionDivider}>History</p>
                <p style={{ color: '#4b5563', fontSize: '13px', whiteSpace: 'pre-wrap', lineHeight: '1.6', margin: 0 }}>{app.notes}</p>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={s.page}>
      <div style={s.toolbar}>
        <input
          placeholder="Search by name, email, or phone..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={s.search}
        />

        <div style={s.tabs}>
          {['pending', 'all', 'accepted', 'denied'].map((tab) => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              style={{ ...s.tab, ...(filter === tab ? s.tabActive : {}) }}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>

        <button
          onClick={toggleEmailsPaused}
          title={emailsPaused ? 'Applicant emails are OFF — click to turn back on' : 'Applicant emails are ON — click to pause'}
          style={{
            display: 'flex', alignItems: 'center', gap: '10px', alignSelf: 'flex-start',
            padding: '8px 14px', borderRadius: '20px', cursor: 'pointer',
            border: `1px solid ${emailsPaused ? '#dc2626' : '#16a34a'}`,
            background: emailsPaused ? '#fee2e2' : '#dcfce7',
            color: emailsPaused ? '#dc2626' : '#16a34a',
            fontSize: '14px', fontWeight: '600', fontFamily: "'Inter', 'system-ui', sans-serif",
          }}
        >
          <span style={{
            display: 'inline-flex', alignItems: 'center', width: '34px', height: '18px', borderRadius: '10px',
            background: emailsPaused ? '#dc2626' : '#16a34a', padding: '2px', transition: 'background 0.15s',
          }}>
            <span style={{
              width: '14px', height: '14px', borderRadius: '50%', background: '#ffffff',
              transform: emailsPaused ? 'translateX(16px)' : 'translateX(0px)', transition: 'transform 0.15s',
            }} />
          </span>
          {emailsPaused ? '✉️ Applicant Emails: OFF' : '✉️ Applicant Emails: ON'}
        </button>

        <p style={s.sub}>
          {totalCount > 0
            ? `Showing ${rangeStart}–${rangeEnd} of ${totalCount} ${
                filter === 'all' ? 'applications' : filter
              }`
            : `0 ${filter === 'all' ? 'applications' : filter}`}
        </p>
      </div>

      {loading ? (
        <p style={s.empty}>Loading...</p>
      ) : applications.length === 0 ? (
        <p style={s.empty}>No applications found.</p>
      ) : (
        <>
          {/* Needs Review section — only show on pending/all tabs */}
          {(filter === 'pending' || filter === 'all') && (() => {
            const flagged = applications.filter(a => a.auto_flag && a.status === 'pending');
            if (!flagged.length) return null;
            return (
              <div style={{ marginBottom: '24px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                  <span style={{ fontSize: '16px', fontWeight: '700', color: '#c2410c' }}>⚠ Needs Review</span>
                  <span style={{ background: '#ffedd5', color: '#c2410c', fontSize: '13px', padding: '2px 8px', borderRadius: '20px', fontWeight: '600' }}>{flagged.length}</span>
                </div>
                <div style={s.list}>
                  {flagged.map(app => {
                    const duplicate = findDuplicate(app);
                    return renderCard(app, duplicate, true);
                  })}
                </div>
              </div>
            );
          })()}

          {/* Regular applications */}
          <div style={s.list}>
            {applications.filter(a => !a.auto_flag || a.status !== 'pending').map(app => {
              const duplicate = findDuplicate(app);
              return renderCard(app, duplicate, false);
            })}
          </div>

          {totalPages > 1 && (
            <div style={s.pagination}>
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                style={{ ...s.pageBtn, ...(currentPage === 1 ? s.pageBtnDisabled : {}) }}
              >
                ← Previous
              </button>

              <div style={s.pageNumbers}>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter((p) => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 2)
                  .reduce((acc, p, idx, arr) => {
                    if (idx > 0 && p - arr[idx - 1] > 1) acc.push('...');
                    acc.push(p);
                    return acc;
                  }, [])
                  .map((p, i) =>
                    p === '...' ? (
                      <span key={`ellipsis-${i}`} style={s.ellipsis}>
                        …
                      </span>
                    ) : (
                      <button
                        key={p}
                        onClick={() => setCurrentPage(p)}
                        style={{ ...s.pageBtn, ...(currentPage === p ? s.pageBtnActive : {}) }}
                      >
                        {p}
                      </button>
                    )
                  )}
              </div>

              <button
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                style={{ ...s.pageBtn, ...(currentPage === totalPages ? s.pageBtnDisabled : {}) }}
              >
                Next →
              </button>
            </div>
          )}
        </>
      )}

      {duplicateModal && (
        <div style={s.overlay}>
          <div style={s.modal}>
            <div style={s.modalHeader}>
              <h2 style={s.modalTitle}>Possible Duplicate Detected</h2>
              <p style={s.modalSub}>
                {duplicateModal.client.isApplication
                  ? 'Another application with this name already exists. Review and choose an action.'
                  : 'A client with this name already exists. Review and choose an action.'}
              </p>
            </div>

            <div style={s.compareGrid}>
              <div style={s.compareCol}>
                <div style={s.compareColHeader}>New Application</div>
                {[
                  ['Name', `${duplicateModal.app.first_name} ${duplicateModal.app.last_name}`],
                  ['DOB', duplicateModal.app.date_of_birth],
                  ['SSN', duplicateModal.app.ssn],
                  ['Email', duplicateModal.app.email],
                  ['Phone', duplicateModal.app.phone],
                  [
                    'Gender',
                    duplicateModal.app.assigned_sex || duplicateModal.app.gender,
                  ],
                  ['Program', duplicateModal.app.program],
                ].map(([label, val]) => (
                  <div key={label} style={s.compareRow}>
                    <span style={s.compareLabel}>{label}</span>
                    <span style={s.compareVal}>{fmt(val)}</span>
                  </div>
                ))}
              </div>

              <div style={s.compareCol}>
                <div style={s.compareColHeader}>
                  {duplicateModal.client.isApplication
                    ? 'Existing Application'
                    : 'Existing Client'}
                </div>
                {[
                  [
                    'Name',
                    `${duplicateModal.client.first_name} ${duplicateModal.client.last_name}`,
                  ],
                  ['DOB', duplicateModal.client.date_of_birth],
                  ['SSN', duplicateModal.client.ssn],
                  ['Status', duplicateModal.client.status],
                ].map(([label, val]) => (
                  <div key={label} style={s.compareRow}>
                    <span style={s.compareLabel}>{label}</span>
                    <span style={s.compareVal}>{fmt(val)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div style={s.modalActions}>
              {!duplicateModal.client.isApplication && (
                <button style={s.mergeBtn} onClick={async () => {
                  // Fetch full client data then open wizard
                  const { data: fullClient } = await supabase.from('clients').select('*').eq('id', duplicateModal.client.id).single();
                  setMergeReturningModal({ app: duplicateModal.app, existingClient: fullClient || duplicateModal.client });
                  setDuplicateModal(null);
                }}>
                  🧙 Open Merge Wizard
                </button>
              )}
              <button style={s.ignoreBtn} onClick={handleIgnore}>
                Treat as New Person
              </button>
              <button style={s.cancelBtn} onClick={() => setDuplicateModal(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Re-Review a denied application */}
      {reReviewModal && (
        <div style={s.overlay} onClick={() => { if (!reReviewSaving) { setReReviewModal(null); setReReviewNote(''); } }}>
          <div style={{ ...s.modal, maxWidth: '480px' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ color: '#18181b', margin: '0 0 8px 0', fontSize: '16px' }}>🔄 Re-Review Application</h3>
            <p style={{ color: '#4b5563', fontSize: '14px', margin: '0 0 16px 0' }}>
              {`${reReviewModal.first_name || ''} ${reReviewModal.last_name || ''}`.trim() || 'This applicant'} will move from Denied back to Pending so you can reconsider it. Explain why — this gets logged on the application for the record.
            </p>
            <textarea
              autoFocus
              value={reReviewNote}
              onChange={e => setReReviewNote(e.target.value)}
              rows={4}
              placeholder="e.g. Spoke with the client's PO, circumstances have changed since the original denial..."
              style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #c9c9cf', borderRadius: '8px', padding: '10px 12px', fontSize: '14px', color: '#18181b', resize: 'vertical', marginBottom: '16px', fontFamily: 'inherit' }}
            />
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => { setReReviewModal(null); setReReviewNote(''); }} disabled={reReviewSaving}
                style={{ padding: '8px 16px', background: 'transparent', border: '1px solid #b8b8bf', borderRadius: '8px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={submitReReview} disabled={reReviewSaving || !reReviewNote.trim()}
                style={{ padding: '8px 16px', background: '#d97706', border: 'none', borderRadius: '8px', color: '#ffffff', fontSize: '14px', cursor: 'pointer', fontWeight: '600', opacity: (reReviewSaving || !reReviewNote.trim()) ? 0.6 : 1 }}>
                {reReviewSaving ? 'Moving back to Pending...' : 'Move to Pending'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Merged — success box with View Client */}
      {mergedInfo && (
        <div style={s.overlay} onClick={() => setMergedInfo(null)}>
          <div style={{ ...s.modal, maxWidth: '440px' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ color: '#16a34a', margin: '0 0 8px 0', fontSize: '17px' }}>✓ Merged</h3>
            <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 6px' }}>
              The new application was merged into <strong>{mergedInfo.name}</strong>'s profile.
            </p>
            {mergedInfo.statusNote && <p style={{ color: '#2563eb', fontSize: '14px', margin: '0 0 6px' }}>{mergedInfo.statusNote}</p>}
            <p style={{ color: '#6b7280', fontSize: '13px', margin: '0 0 18px' }}>The application stays here in Admissions for you to accept or deny.</p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button onClick={() => setMergedInfo(null)}
                style={{ padding: '8px 16px', background: 'transparent', border: '1px solid #b8b8bf', borderRadius: '8px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                Close
              </button>
              {onOpenClient && (
                <button onClick={() => { const id = mergedInfo.clientId; setMergedInfo(null); onOpenClient(id); }}
                  style={{ padding: '8px 16px', background: '#16a34a', border: 'none', borderRadius: '8px', color: '#ffffff', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}>
                  View Client Profile →
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Who is this accept/deny email addressed to? */}
      {recipientPrompt && (() => {
        const { app } = recipientPrompt;
        const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
        return (
          <div style={s.overlay} onClick={() => setRecipientPrompt(null)}>
            <div style={{ ...s.modal, maxWidth: '440px' }} onClick={e => e.stopPropagation()}>
              <h3 style={{ color: '#18181b', margin: '0 0 8px 0', fontSize: '16px' }}>Who is this email addressed to?</h3>
              <p style={{ color: '#4b5563', fontSize: '14px', margin: '0 0 6px' }}>
                This changes the wording of the email — "you" if it's going straight to {fullName || 'the applicant'}, or their name if it's going to someone writing on their behalf.
              </p>
              {(() => {
                const recipients = recipientEmails(app.correspondence_contact, app.email);
                if (!recipients.length) return null;
                return (
                  <p style={{ color: '#6b7280', fontSize: '12px', margin: '0 0 18px' }}>
                    Sending to: {recipients.join(', ')}
                    {app.correspondence_contact && !extractEmail(app.correspondence_contact) && (
                      <span style={{ color: '#dc2626', fontWeight: 600 }}>
                        {' '}— ⚠️ could not find a valid email in "Correspondence Contact" ({app.correspondence_contact}); using the application email instead.
                      </span>
                    )}
                  </p>
                );
              })()}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <button onClick={() => { setRecipientPrompt(null); sendTemplatedEmail(app, recipientPrompt.emailType, 'client'); }}
                  style={{ padding: '12px 14px', background: '#dbeafe', border: '1px solid #2563eb', borderRadius: '8px', color: '#2563eb', fontSize: '14px', cursor: 'pointer', fontWeight: '600', textAlign: 'left' }}>
                  👤 The client — email uses "you"
                </button>
                <button onClick={() => { setRecipientPrompt(null); sendTemplatedEmail(app, recipientPrompt.emailType, 'third_party'); }}
                  style={{ padding: '12px 14px', background: '#fef3c7', border: '1px solid #d97706', borderRadius: '8px', color: '#92400e', fontSize: '14px', cursor: 'pointer', fontWeight: '600', textAlign: 'left' }}>
                  📋 A case manager, PO, or other third party — email uses {fullName ? `"${fullName}"` : 'the client\'s name'}
                </button>
              </div>
              <button onClick={() => setRecipientPrompt(null)}
                style={{ marginTop: '14px', width: '100%', background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '8px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer' }}>
                Cancel
              </button>
            </div>
          </div>
        );
      })()}

      {/* Merge Returning Client Modal */}
      {mergeReturningModal && !mergeWizardOpen && (
        <div style={s.overlay} onClick={() => setMergeReturningModal(null)}>
          <div style={{ ...s.modal, maxWidth: '520px' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ color: '#18181b', margin: '0 0 8px 0', fontSize: '16px' }}>Merge with Existing Profile</h3>
            <p style={{ color: '#4b5563', fontSize: '14px', margin: '0 0 20px 0' }}>
              Choose how to handle the merge — quick auto-merge or review each field with the wizard.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '20px' }}>
              <div style={{ background: '#dcfce7', border: '1px solid #e7f3eb', borderRadius: '10px', padding: '14px' }}>
                <p style={{ color: '#16a34a', fontWeight: '600', fontSize: '14px', margin: '0 0 4px' }}>Existing Client</p>
                <p style={{ color: '#18181b', fontWeight: '700', fontSize: '15px', margin: '0 0 6px' }}>{mergeReturningModal.existingClient?.full_name}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: '0 0 2px' }}>{mergeReturningModal.existingClient?.email}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: '0 0 2px' }}>Status: {mergeReturningModal.existingClient?.status}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>
                  Balance: <strong style={{ color: existingBalance > 0 ? '#c2410c' : existingBalance < 0 ? '#16a34a' : '#6b7280' }}>
                    {existingBalance > 0 ? `$${existingBalance.toFixed(2)} owed` : existingBalance < 0 ? `$${Math.abs(existingBalance).toFixed(2)} credit` : '$0.00'}
                  </strong>
                </p>
              </div>
              <div style={{ background: '#dbeafe', border: '1px solid #e7eff3', borderRadius: '10px', padding: '14px' }}>
                <p style={{ color: '#2563eb', fontWeight: '600', fontSize: '14px', margin: '0 0 4px' }}>New Application</p>
                <p style={{ color: '#18181b', fontWeight: '700', fontSize: '15px', margin: '0 0 6px' }}>{mergeReturningModal.app.first_name} {mergeReturningModal.app.last_name}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: '0 0 2px' }}>{mergeReturningModal.app.email}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>Applied: {mergeReturningModal.app.created_at ? new Date(mergeReturningModal.app.created_at).toLocaleDateString() : '—'}</p>
              </div>
            </div>
            <div style={{ background: '#ffffff', borderRadius: '8px', padding: '12px 14px', marginBottom: '20px' }}>
              <p style={{ color: '#52525b', fontSize: '14px', margin: 0 }}>
                ℹ️ The existing client's ID and history (payments, timeline, UAs, stays) will be fully preserved. Only profile fields will be updated.
              </p>
            </div>

            {/* Only needed for Quick Merge — the Merge Wizard asks its own copy of this at the bottom of its screen. */}
            <p style={{ color: '#18181b', fontWeight: '600', fontSize: '13px', margin: '0 0 8px' }}>Where should this client's profile go? <span style={{ color: '#6b7280', fontWeight: '400' }}>(for Quick Merge)</span></p>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
              {['applied', 'accepted', 'denied', 'archived', 'active'].map(dest => (
                <button key={dest} type="button"
                  onClick={() => { setQuickMergeDestination(dest); setQuickMergeSubType(''); }}
                  style={{
                    padding: '7px 14px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer', fontWeight: '600',
                    border: quickMergeDestination === dest ? '2px solid #2563eb' : '1px solid #c9c9cf',
                    background: quickMergeDestination === dest ? '#dbeafe' : '#ffffff',
                    color: quickMergeDestination === dest ? '#2563eb' : '#52525b',
                  }}>
                  {DESTINATION_LABELS[dest]}
                </button>
              ))}
            </div>
            {quickMergeDestination === 'accepted' && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' }}>
                {[
                  { type: 'accept_doc', label: '📋 DOC Acceptance' },
                  { type: 'accept_tx', label: '🏥 Treatment (TX) Acceptance' },
                  { type: 'accept_comm', label: '🏘 Community Acceptance' },
                  { type: 'accept_liveouts', label: '🏠 Live-Outs Acceptance' },
                  { type: 'accept_owes', label: '💰 Accepted — Owes Balance' },
                ].map(btn => (
                  <button key={btn.type} type="button" onClick={() => setQuickMergeSubType(btn.type)}
                    style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                      border: quickMergeSubType === btn.type ? '2px solid #16a34a' : '1px solid #c9c9cf',
                      background: quickMergeSubType === btn.type ? '#dcfce7' : '#ffffff', color: '#18181b' }}>
                    {btn.label}
                  </button>
                ))}
              </div>
            )}
            {quickMergeDestination === 'denied' && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' }}>
                {[
                  { type: 'deny_sex_offender', label: '🚫 Sex Offender Denial' },
                  { type: 'deny_disability', label: '♿ Disability Denial' },
                  { type: 'deny_general', label: '📄 General Denial' },
                ].map(btn => (
                  <button key={btn.type} type="button" onClick={() => setQuickMergeSubType(btn.type)}
                    style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                      border: quickMergeSubType === btn.type ? '2px solid #dc2626' : '1px solid #c9c9cf',
                      background: quickMergeSubType === btn.type ? '#fee2e2' : '#ffffff', color: '#18181b' }}>
                    {btn.label}
                  </button>
                ))}
              </div>
            )}
            {(quickMergeDestination === 'accepted' || quickMergeDestination === 'denied') && (
              <div style={{ marginBottom: '16px' }}>
                <p style={{ color: '#18181b', fontWeight: '600', fontSize: '12px', margin: '0 0 6px' }}>Who is this email addressed to?</p>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setQuickMergeRecipientType('client')}
                    style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                      border: quickMergeRecipientType === 'client' ? '2px solid #2563eb' : '1px solid #c9c9cf',
                      background: quickMergeRecipientType === 'client' ? '#dbeafe' : '#ffffff', color: '#18181b' }}>
                    👤 The client
                  </button>
                  <button type="button" onClick={() => setQuickMergeRecipientType('third_party')}
                    style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                      border: quickMergeRecipientType === 'third_party' ? '2px solid #d97706' : '1px solid #c9c9cf',
                      background: quickMergeRecipientType === 'third_party' ? '#fef3c7' : '#ffffff', color: '#18181b' }}>
                    📋 Case manager / PO / other
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px' }}>
              <button onClick={handleMergeReturning}
                disabled={merging || !quickMergeDestination || (['accepted', 'denied'].includes(quickMergeDestination) && (!quickMergeSubType || !quickMergeRecipientType))}
                style={{ flex: 1, background: '#16a34a', border: 'none', color: '#18181b', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600',
                  opacity: (!quickMergeDestination || (['accepted', 'denied'].includes(quickMergeDestination) && (!quickMergeSubType || !quickMergeRecipientType))) ? 0.5 : 1 }}>
                {merging ? 'Merging...' : '⚡ Quick Merge'}
              </button>
              <button onClick={() => setMergeWizardOpen(true)}
                style={{ flex: 1, background: '#dbeafe', border: '1px solid #e7eff3', color: '#2563eb', padding: '10px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' }}>
                🧙 Merge Wizard
              </button>
              <button onClick={() => setMergeReturningModal(null)}
                style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '10px 16px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Merge Wizard */}
      {mergeReturningModal && mergeWizardOpen && (
        <MergeWizard
          app={mergeReturningModal.app}
          existingClient={mergeReturningModal.existingClient}
          onClose={() => { setMergeReturningModal(null); setMergeWizardOpen(false); }}
          existingBalance={existingBalance}
          onMerge={async (mergedFields, destination, subType, recipientType) => {
            setMerging(true);
            // Convert empty strings to null to avoid Postgres type errors (e.g. date fields)
            const sanitized = Object.fromEntries(
              Object.entries(mergedFields).map(([k, v]) => [k, v === '' ? null : v])
            );
            const { error } = await supabase.from('clients').update({
              ...sanitized,
              application_id: mergeReturningModal.app.id,
            }).eq('id', mergeReturningModal.existingClient.id);
            if (error) { alert('Error merging: ' + error.message); setMerging(false); return; }
            await finishMerge(mergeReturningModal.app, mergeReturningModal.existingClient, destination, subType, recipientType);
            setMergeReturningModal(null);
            setMergeWizardOpen(false);
            await fetchApplications(true);
            await fetchClients();
            setMerging(false);
          }}
        />
      )}
    </div>
  );
}

const s = {
  page: {
    padding: '32px',
    backgroundColor: '#ffffff',
    minHeight: '100vh',
    color: '#18181b',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  title: { fontSize: '24px', fontWeight: '600', margin: '0 0 24px 0' },
  toolbar: { display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '24px' },
  sub: { color: '#4b5563', fontSize: '14px', margin: 0 },
  search: {
    width: '100%',
    maxWidth: '360px',
    backgroundColor: '#ffffff',
    border: '1px solid #b8b8bf',
    borderRadius: '8px',
    padding: '10px 14px',
    color: '#18181b',
    fontSize: '14px',
  },
  tabs: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  tab: {
    padding: '8px 18px',
    borderRadius: '20px',
    border: '1px solid #b8b8bf',
    background: 'transparent',
    color: '#52525b',
    cursor: 'pointer',
    fontSize: '14px',
  },
  tabActive: { background: '#fee2e2', color: '#b22222', borderColor: '#b22222' },
  empty: { color: '#4b5563', fontSize: '14px' },
  list: { display: 'flex', flexDirection: 'column', gap: '16px' },
  card: {
    background: '#f7f7f9',
    borderRadius: '12px',
    padding: '20px',
    border: '1px solid #c9c9cf',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: '16px',
  },
  name: { fontSize: '18px', fontWeight: '600', color: '#18181b' },
  meta: { fontSize: '14px', color: '#52525b', margin: '2px 0 0 0' },
  badge: {
    fontSize: '13px',
    padding: '4px 12px',
    borderRadius: '20px',
    color: '#18181b',
    fontWeight: '500',
    flexShrink: 0,
  },
  dupBadge: {
    fontSize: '12px',
    padding: '3px 10px',
    borderRadius: '20px',
    background: '#78350f',
    color: '#ca8a04',
    border: '1px solid #92400e',
    cursor: 'pointer',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  snapshot: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: '12px',
    background: '#f7f7f9',
    borderRadius: '8px',
    padding: '14px',
    marginBottom: '16px',
  },
  snapshotItem: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
  snapshotLabel: {
    fontSize: '10px',
    color: '#4b5563',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
  },
  snapshotVal: { fontSize: '14px', color: '#18181b', overflowWrap: 'anywhere' },
  cardActions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  viewBtn: {
    padding: '7px 14px',
    borderRadius: '8px',
    border: '1px solid #b8b8bf',
    background: 'transparent',
    color: '#52525b',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  acceptBtn: {
    padding: '7px 14px',
    borderRadius: '8px',
    border: 'none',
    background: '#16a34a',
    color: '#18181b',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  denyBtn: {
    padding: '7px 14px',
    borderRadius: '8px',
    border: '1px solid #dc2626',
    background: '#fee2e2',
    color: '#dc2626',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  fullApp: { marginTop: '16px', borderTop: '1px solid #c9c9cf', paddingTop: '16px' },
  sectionDivider: {
    fontSize: '12px',
    fontWeight: '600',
    color: '#4b5563',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    margin: '16px 0 10px 0',
    paddingBottom: '6px',
    borderBottom: '1px solid #c9c9cf',
  },
  fullGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: '12px',
  },
  fullItem: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
  fullLabel: {
    fontSize: '10px',
    color: '#4b5563',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
  },
  fullVal: { fontSize: '14px', color: '#3f3f46', lineHeight: '1.4', overflowWrap: 'anywhere' },
  subCard: {
    background: '#ffffff',
    borderRadius: '8px',
    padding: '12px 14px',
    border: '1px solid #c9c9cf',
  },
  overlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0,0,0,0.8)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
    padding: '20px',
  },
  modal: {
    background: '#f7f7f9',
    borderRadius: '16px',
    padding: '28px',
    maxWidth: '700px',
    width: '100%',
    maxHeight: '90vh',
    overflowY: 'auto',
    border: '1px solid #b8b8bf',
  },
  modalHeader: { marginBottom: '20px' },
  modalTitle: { fontSize: '18px', fontWeight: '600', margin: '0 0 6px 0', color: '#18181b' },
  modalSub: { fontSize: '14px', color: '#52525b', margin: 0 },
  compareGrid: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '16px',
    marginBottom: '24px',
  },
  compareCol: { background: '#ffffff', borderRadius: '10px', padding: '14px' },
  compareColHeader: {
    fontSize: '12px',
    fontWeight: '600',
    color: '#52525b',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    marginBottom: '12px',
  },
  compareRow: { display: 'flex', flexDirection: 'column', gap: '2px', marginBottom: '10px' },
  compareLabel: {
    fontSize: '10px',
    color: '#4b5563',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
  },
  compareVal: { fontSize: '14px', color: '#18181b' },
  modalActions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  mergeBtn: {
    padding: '10px 18px',
    borderRadius: '8px',
    border: 'none',
    background: '#b22222',
    color: '#18181b',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '600',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  ignoreBtn: {
    padding: '10px 18px',
    borderRadius: '8px',
    border: '1px solid #b8b8bf',
    background: 'transparent',
    color: '#52525b',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  cancelBtn: {
    padding: '10px 18px',
    borderRadius: '8px',
    border: '1px solid #b8b8bf',
    background: 'transparent',
    color: '#4b5563',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: "'Inter', 'system-ui', sans-serif",
  },
  pagination: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    marginTop: '20px',
    flexWrap: 'wrap',
  },
  pageBtn: {
    padding: '6px 12px',
    borderRadius: '8px',
    border: '1px solid #b8b8bf',
    background: 'transparent',
    color: '#52525b',
    fontSize: '14px',
    cursor: 'pointer',
    transition: 'all 0.15s',
  },
  pageBtnActive: {
    background: '#b22222',
    borderColor: '#b22222',
    color: '#18181b',
    fontWeight: '600',
  },
  pageBtnDisabled: { opacity: 0.3, cursor: 'not-allowed' },
  ellipsis: { color: '#52525b', fontSize: '14px', padding: '0 4px' },
  pageNumbers: { display: 'flex', alignItems: 'center', gap: '6px' },
};

// ── Merge Wizard ──────────────────────────────────────────────────────────────
const MERGE_DESTINATION_LABELS = { applied: 'Applied', accepted: 'Accepted', denied: 'Denied', archived: 'Archived', active: 'Active' };

function MergeWizard({ app, existingClient, existingBalance, onClose, onMerge }) {
  const FIELDS = [
    { key: 'first_name', label: 'First Name', appKey: 'first_name' },
    { key: 'last_name', label: 'Last Name', appKey: 'last_name' },
    { key: 'date_of_birth', label: 'Date of Birth', appKey: 'date_of_birth' },
    { key: 'ssn', label: 'SSN', appKey: 'ssn' },
    { key: 'email', label: 'Email', appKey: 'email' },
    { key: 'phone', label: 'Phone', appKey: 'phone' },
    { key: 'gender', label: 'Gender', appKey: 'assigned_sex' },
    { key: 'ethnicity', label: 'Ethnicity', appKey: 'ethnicity' },
    { key: 'marital_status', label: 'Marital Status', appKey: 'marital_status' },
    { key: 'present_residence', label: 'Present Residence', appKey: 'present_residence' },
    { key: 'application_type', label: 'Program', appKey: 'program' },
    { key: 'personal_status', label: 'Current Situation', appKey: 'current_situation' },
    { key: 'emergency_contact_name', label: 'Emergency Contact Name', appKey: 'emergency_contact_name' },
    { key: 'emergency_contact_phone', label: 'Emergency Contact Phone', appKey: 'emergency_contact_phone' },
    { key: 'emergency_contact_relationship', label: 'Emergency Contact Relationship', appKey: 'emergency_contact_relationship' },
    { key: 'po_name', label: 'PO Name', appKey: 'po_name' },
    { key: 'po_phone', label: 'PO Phone', appKey: 'po_phone' },
    { key: 'po_email', label: 'PO Email', appKey: 'po_email' },
    { key: 'on_probation', label: 'On Probation', appKey: 'on_probation' },
    { key: 'on_parole', label: 'On Parole', appKey: 'on_parole' },
    { key: 'sex_offender', label: 'Sex Offender', appKey: 'sex_offender' },
    { key: 'criminal_history', label: 'Criminal History', appKey: 'criminal_history' },
    { key: 'substance_history', label: 'Substance History', appKey: 'substance_history' },
    { key: 'drug_of_choice', label: 'Drug of Choice', appKey: 'drug_of_choice' },
    { key: 'sober_date', label: 'Sober Date', appKey: 'sober_date' },
    { key: 'oud', label: 'OUD Diagnosis', appKey: 'oud_diagnosis' },
    { key: 'recovery_meetings', label: 'Recovery Meetings', appKey: 'recovery_meetings' },
    { key: 'treatment_history', label: 'Attended Treatment', appKey: 'attended_treatment' },
    { key: 'client_notes', label: 'Applicant Notes', appKey: 'client_notes' },
  ];

  // Questions asked on the application that don't have a dedicated column on
  // the client record (one-time intake details, not ongoing client fields).
  // Shown read-only for reference during merge — not written back to `clients`.
  const READ_ONLY_APP_FIELDS = [
    { label: 'Correspondence Contact', appKey: 'correspondence_contact' },
    { label: 'Has Social Security Card?', appKey: 'has_ss_card' },
    { label: 'Lived Here Before?', appKey: 'lived_here_before' },
    { label: 'Has ID?', appKey: 'has_id' },
    { label: 'On Disability?', appKey: 'on_disability' },
    { label: 'Difficulty Concentrating/Memory?', appKey: 'disability_concentrating' },
    { label: 'Difficulty Walking/Stairs?', appKey: 'disability_walking' },
    { label: 'Difficulty Dressing/Bathing?', appKey: 'disability_dressing' },
    { label: 'Able to Work?', appKey: 'able_to_work' },
    { label: 'Agrees to Volunteer?', appKey: 'agree_to_volunteer' },
    { label: 'Allergy Info', appKey: 'allergy_info' },
    { label: 'Doctor Info', appKey: 'doctor_info' },
    { label: 'Employment Status', appKey: 'employment_status' },
    { label: 'Employer Name', appKey: 'employer_name' },
    { label: 'Collateral Contacts', appKey: 'collateral_contacts' },
    { label: 'Sex Offense Details', appKey: 'sex_offense_details' },
    { label: 'Form Completed By', appKey: 'form_completed_by' },
    { label: 'Agrees to Rules?', appKey: 'agree_to_rules' },
    { label: 'Agrees to KL Levels?', appKey: 'agree_to_levels' },
    { label: 'Signature', appKey: 'signature' },
  ];

  // Initialize merged values — prefer existing client, fill gaps with app
  const init = {};
  FIELDS.forEach(f => {
    const clientVal = existingClient[f.key];
    const appVal = app[f.appKey];
    init[f.key] = clientVal || appVal || '';
  });

  const [merged, setMerged] = useState(init);
  const [editing, setEditing] = useState({});
  const [saving, setSaving] = useState(false);
  const [destination, setDestination] = useState('');
  const [subType, setSubType] = useState('');
  const [recipientType, setRecipientType] = useState('');

  const getAppVal = (f) => app[f.appKey] ?? '';
  const getClientVal = (f) => existingClient[f.key] ?? '';
  const fmt = (v) => v === null || v === undefined || v === '' ? '—' : String(v);

  const needsSubType = destination === 'accepted' || destination === 'denied';
  const canMerge = destination && (!needsSubType || (subType && recipientType));

  const handleMerge = async () => {
    if (!destination) { alert('Choose where this client\'s profile should go before confirming.'); return; }
    if (needsSubType && !subType) { alert(`Choose a ${destination === 'accepted' ? 'acceptance' : 'denial'} reason before confirming.`); return; }
    if (needsSubType && !recipientType) { alert('Choose who the email is addressed to before confirming.'); return; }
    setSaving(true);
    await onMerge(merged, destination, subType, recipientType);
    setSaving(false);
  };

  const ws = {
    overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 3000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '20px', overflowY: 'auto' },
    box: { background: '#ffffff', borderRadius: '16px', border: '1px solid #c9c9cf', width: '100%', maxWidth: '820px', marginTop: '20px', marginBottom: '40px', overflow: 'hidden' },
    header: { padding: '20px 24px', borderBottom: '1px solid #c9c9cf', display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
    colHeader: { padding: '10px 14px', fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '1px', textAlign: 'center' },
    row: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', borderBottom: '1px solid #ffffff' },
    cell: { padding: '10px 14px', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' },
    label: { padding: '6px 14px 2px', fontSize: '10px', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.7px', gridColumn: 'span 3', background: '#f7f7f9' },
    arrow: { background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '16px', padding: '2px 6px', borderRadius: '4px', color: '#2563eb' },
    input: { background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '6px', color: '#18181b', padding: '5px 8px', fontSize: '14px', width: '100%', boxSizing: 'border-box' },
  };

  return (
    <div style={ws.overlay} onClick={onClose}>
      <div style={ws.box} onClick={e => e.stopPropagation()}>
        <div style={ws.header}>
          <div>
            <p style={{ color: '#18181b', fontWeight: '700', fontSize: '16px', margin: 0 }}>Merge Wizard</p>
            <p style={{ color: '#6b7280', fontSize: '13px', margin: '3px 0 0' }}>
              Choose which value to keep for each field. The existing client's history is always preserved.
            </p>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: '#6b7280', fontSize: '20px', cursor: 'pointer' }}>×</button>
        </div>

        {/* Column headers */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', background: '#f7f7f9', borderBottom: '1px solid #c9c9cf' }}>
          <div style={{ ...ws.colHeader, color: '#16a34a' }}>← Existing Client</div>
          <div style={{ ...ws.colHeader, color: '#52525b' }}>Will Be Saved</div>
          <div style={{ ...ws.colHeader, color: '#2563eb' }}>New Application →</div>
        </div>

        {/* Client summary row */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', background: '#dcfce7', borderBottom: '1px solid #c9c9cf' }}>
          <div style={{ ...ws.cell, flexDirection: 'column', alignItems: 'flex-start' }}>
            <p style={{ color: '#16a34a', fontWeight: '600', fontSize: '14px', margin: 0 }}>{existingClient.full_name}</p>
            <p style={{ color: '#6b7280', fontSize: '12px', margin: '0 0 2px' }}>Status: {existingClient.status}</p>
            <p style={{ color: '#6b7280', fontSize: '12px', margin: 0 }}>
              Balance: <strong style={{ color: (existingBalance || 0) > 0 ? '#c2410c' : (existingBalance || 0) < 0 ? '#16a34a' : '#6b7280' }}>
                {(existingBalance || 0) > 0 ? `$${existingBalance.toFixed(2)} owed` : (existingBalance || 0) < 0 ? `$${Math.abs(existingBalance).toFixed(2)} credit` : '$0.00'}
              </strong>
            </p>
          </div>
          <div style={{ ...ws.cell, justifyContent: 'center' }}>
            <span style={{ color: '#71717a', fontSize: '13px' }}>Merged result will update existing</span>
          </div>
          <div style={{ ...ws.cell, flexDirection: 'column', alignItems: 'flex-end' }}>
            <p style={{ color: '#2563eb', fontWeight: '600', fontSize: '14px', margin: 0 }}>{app.first_name} {app.last_name}</p>
            <p style={{ color: '#6b7280', fontSize: '12px', margin: 0 }}>Applied: {app.created_at ? new Date(app.created_at).toLocaleDateString() : '—'}</p>
          </div>
        </div>

        {/* Fields */}
        <div style={{ maxHeight: '55vh', overflowY: 'auto' }}>
          {FIELDS.map(f => {
            const clientVal = getClientVal(f);
            const appVal = getAppVal(f);
            const isEditing = editing[f.key];
            const same = fmt(clientVal) === fmt(appVal);

            return (
              <div key={f.key}>
                <div style={{ ...ws.row, background: '#ffffff' }}>
                  <div style={{ ...ws.cell, fontSize: '10px', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.7px', gridColumn: 'span 3', padding: '5px 14px 2px', background: '#f7f7f9' }}>
                    {f.label}
                  </div>
                </div>
                <div style={{ ...ws.row, background: same ? '#f7f7f9' : '#ffffff' }}>
                  {/* Existing client value */}
                  <div style={{ ...ws.cell, background: merged[f.key] === clientVal && !isEditing && clientVal ? '#dcfce7' : 'transparent' }}>
                    <button onClick={() => { setMerged(p => ({ ...p, [f.key]: clientVal })); setEditing(p => ({ ...p, [f.key]: false })); }}
                      style={{ ...ws.arrow, color: '#16a34a' }} title="Use this value">→</button>
                    <span style={{ color: clientVal ? '#3f3f46' : '#b0b0b7' }}>{fmt(clientVal)}</span>
                  </div>

                  {/* Merged value (center) */}
                  <div style={{ ...ws.cell, background: '#ffffff', justifyContent: 'center', flexDirection: 'column', gap: '4px' }}>
                    {isEditing ? (
                      <input value={merged[f.key]} onChange={e => setMerged(p => ({ ...p, [f.key]: e.target.value }))}
                        style={ws.input} autoFocus onBlur={() => setEditing(p => ({ ...p, [f.key]: false }))} />
                    ) : (
                      <span style={{ color: '#18181b', fontWeight: '500', fontSize: '14px', textAlign: 'center' }}>
                        {fmt(merged[f.key])}
                      </span>
                    )}
                    <button onClick={() => setEditing(p => ({ ...p, [f.key]: true }))}
                      style={{ background: 'transparent', border: 'none', color: '#71717a', fontSize: '12px', cursor: 'pointer', padding: '0' }}>
                      ✏️ edit
                    </button>
                  </div>

                  {/* App value */}
                  <div style={{ ...ws.cell, justifyContent: 'flex-end', background: merged[f.key] === appVal && !isEditing && appVal ? '#dbeafe' : 'transparent' }}>
                    <span style={{ color: appVal ? '#3f3f46' : '#b0b0b7' }}>{fmt(appVal)}</span>
                    <button onClick={() => { setMerged(p => ({ ...p, [f.key]: appVal })); setEditing(p => ({ ...p, [f.key]: false })); }}
                      style={{ ...ws.arrow, color: '#2563eb' }} title="Use this value">←</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Other application answers — reference only, not stored on the client record */}
        <div style={{ borderTop: '1px solid #c9c9cf', background: '#fafafa' }}>
          <p style={{ color: '#71717a', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.7px', margin: 0, padding: '10px 24px 6px' }}>
            Other application answers (reference only — not saved to the client profile)
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 24px', padding: '0 24px 14px' }}>
            {READ_ONLY_APP_FIELDS.map(f => {
              const val = app[f.appKey];
              if (!val) return null;
              return (
                <div key={f.appKey} style={{ padding: '6px 0', borderBottom: '1px solid #e4e4e8' }}>
                  <p style={{ color: '#71717a', fontSize: '11px', margin: '0 0 2px' }}>{f.label}</p>
                  <p style={{ color: '#3f3f46', fontSize: '13px', margin: 0, whiteSpace: 'pre-wrap' }}>{val}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Where should this client's profile go? */}
        <div style={{ padding: '16px 24px', borderTop: '1px solid #c9c9cf', background: '#ffffff' }}>
          <p style={{ color: '#18181b', fontWeight: '600', fontSize: '13px', margin: '0 0 8px' }}>Where should this client's profile go?</p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: needsSubType ? '12px' : 0 }}>
            {['applied', 'accepted', 'denied', 'archived', 'active'].map(dest => (
              <button key={dest} type="button"
                onClick={() => { setDestination(dest); setSubType(''); }}
                style={{
                  padding: '7px 14px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer', fontWeight: '600',
                  border: destination === dest ? '2px solid #2563eb' : '1px solid #c9c9cf',
                  background: destination === dest ? '#dbeafe' : '#ffffff',
                  color: destination === dest ? '#2563eb' : '#52525b',
                }}>
                {MERGE_DESTINATION_LABELS[dest]}
              </button>
            ))}
          </div>
          {destination === 'accepted' && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {[
                { type: 'accept_doc', label: '📋 DOC Acceptance' },
                { type: 'accept_tx', label: '🏥 Treatment (TX) Acceptance' },
                { type: 'accept_comm', label: '🏘 Community Acceptance' },
                { type: 'accept_liveouts', label: '🏠 Live-Outs Acceptance' },
                { type: 'accept_owes', label: '💰 Accepted — Owes Balance' },
              ].map(btn => (
                <button key={btn.type} type="button" onClick={() => setSubType(btn.type)}
                  style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                    border: subType === btn.type ? '2px solid #16a34a' : '1px solid #c9c9cf',
                    background: subType === btn.type ? '#dcfce7' : '#ffffff', color: '#18181b' }}>
                  {btn.label}
                </button>
              ))}
            </div>
          )}
          {destination === 'denied' && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {[
                { type: 'deny_sex_offender', label: '🚫 Sex Offender Denial' },
                { type: 'deny_disability', label: '♿ Disability Denial' },
                { type: 'deny_general', label: '📄 General Denial' },
              ].map(btn => (
                <button key={btn.type} type="button" onClick={() => setSubType(btn.type)}
                  style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                    border: subType === btn.type ? '2px solid #dc2626' : '1px solid #c9c9cf',
                    background: subType === btn.type ? '#fee2e2' : '#ffffff', color: '#18181b' }}>
                  {btn.label}
                </button>
              ))}
            </div>
          )}
          {needsSubType && (
            <div style={{ marginTop: '14px' }}>
              <p style={{ color: '#18181b', fontWeight: '600', fontSize: '12px', margin: '0 0 6px' }}>Who is this email addressed to?</p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button type="button" onClick={() => setRecipientType('client')}
                  style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                    border: recipientType === 'client' ? '2px solid #2563eb' : '1px solid #c9c9cf',
                    background: recipientType === 'client' ? '#dbeafe' : '#ffffff', color: '#18181b' }}>
                  👤 The client
                </button>
                <button type="button" onClick={() => setRecipientType('third_party')}
                  style={{ padding: '6px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer', fontWeight: '600',
                    border: recipientType === 'third_party' ? '2px solid #d97706' : '1px solid #c9c9cf',
                    background: recipientType === 'third_party' ? '#fef3c7' : '#ffffff', color: '#18181b' }}>
                  📋 Case manager / PO / other
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: '16px 24px', borderTop: '1px solid #c9c9cf', display: 'flex', justifyContent: 'flex-end', gap: '10px', background: '#f7f7f9' }}>
          <button onClick={onClose}
            style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '10px 20px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}>
            Cancel
          </button>
          <button onClick={handleMerge} disabled={saving || !canMerge}
            style={{ background: '#16a34a', border: 'none', color: '#18181b', padding: '10px 24px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600', opacity: (saving || !canMerge) ? 0.5 : 1 }}>
            {saving ? 'Merging...' : '✓ Confirm Merge'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default Admissions;