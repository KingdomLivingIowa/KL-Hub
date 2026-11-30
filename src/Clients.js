import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './supabaseClient';
import { getCached, setCached } from './dataCache';
import { useUser } from './UserContext';
import { ClientLevelProgress } from './LevelRequirements';
import klLogo from './kingdom-living-logo.jpg';
import ClientPayments from './ClientPayments';
import { sendHouseNotification, NOTIF_TYPES } from './notifications';

const PAGE_SIZE = 25;
const TIMELINE_PAGE_SIZE = 50;
const SUPABASE_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co';

// Timeline backdating — only admin and upper management see the date picker.
// Returns the value for a <input type="datetime-local"> set to right now (local time).
const nowLocalInput = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function calculateAge(dob) {
  if (!dob) return null;
  const birth = new Date(dob + 'T00:00:00');
  if (isNaN(birth.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) age--;
  return age;
}

function sanitizeText(str) {
  if (typeof str !== 'string') return str;
  return str
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function EditableField({ label, field, value, alert: isAlert, options, type, editingField, setEditingField, saveField, startEdit, formatDisplay }) {
  const isEditing = editingField?.field === field;
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0', borderBottom: '1px solid #c9c9cf', gap: '12px' }}>
      <span style={{ fontSize: '14px', color: '#4b5563', flexShrink: 0 }}>{label}</span>
      {isEditing ? (
        options ? (
          <select autoFocus value={editingField.value} onChange={e => setEditingField(p => ({ ...p, value: e.target.value }))} onBlur={saveField}
            style={{ background: '#ffffff', border: '1px solid #71717a', borderRadius: '4px', color: '#18181b', fontSize: '14px', padding: '1px 6px', outline: 'none', maxWidth: '200px' }}>
            <option value="">—</option>
            {options.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (
          <input autoFocus type={type || 'text'} value={editingField.value} onChange={e => setEditingField(p => ({ ...p, value: e.target.value }))} onBlur={saveField}
            onKeyDown={e => { if (e.key === 'Enter') saveField(); if (e.key === 'Escape') setEditingField(null); }}
            style={{ background: '#ffffff', border: '1px solid #71717a', borderRadius: '4px', color: '#18181b', fontSize: '14px', padding: '1px 6px', outline: 'none', width: '100%', maxWidth: '200px', textAlign: 'right' }} />
        )
      ) : (
        <span onClick={() => startEdit(field, value)} title="Click to edit"
          style={{ fontSize: '14px', color: isAlert ? '#dc2626' : value ? '#3f3f46' : '#4b5563', textAlign: 'right', wordBreak: 'break-word', cursor: 'text', padding: '1px 4px', borderRadius: '4px', border: '1px solid transparent', transition: 'border-color 0.15s' }}
          onMouseEnter={e => e.currentTarget.style.borderColor = '#4b5563'}
          onMouseLeave={e => e.currentTarget.style.borderColor = 'transparent'}>
          {value ? (formatDisplay ? formatDisplay(value) : value) : '—'}
        </span>
      )}
    </div>
  );
}
// Shrinks a photo down to a small, bounded-size JPEG before it gets embedded in a
// generated PDF (discharge sheet, etc). Phone photos can be several MB each at full
// resolution, and the browser's "Save as PDF" embeds that full file for every photo
// on the page — that's what was causing saved discharge sheets to balloon to an
// unreasonable size. Capping each photo at ~1000px on its longest side and JPEG
// quality 0.72 keeps each photo well under ~200KB while still looking sharp printed.
function compressPhotoForPDF(url, maxDim = 1000, quality = 0.72) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (err) {
        console.error('compressPhotoForPDF error:', err);
        resolve(url); // fall back to the original URL if compression fails
      }
    };
    img.onerror = () => resolve(url); // fall back to the original URL if it can't load
    img.src = url;
  });
}
function generateDischargePDF(stay, client, logoSrc, photoUrls = []) {
  const name = `${client.first_name || ''} ${client.last_name || ''}`.trim();
  const location = stay.house_name || '—';
  const startDate = stay.start_date ? new Date(stay.start_date + 'T12:00:00').toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit' }) : '—';
  const dischargeDate = stay.discharge_date ? new Date(stay.discharge_date + 'T12:00:00').toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit' }) : '—';
  const completionDate = new Date().toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' });
  const balance = parseFloat(stay.balance_at_discharge) || 0;
  const balanceStr = balance > 0 ? `$${balance.toFixed(2)} owed` : balance < 0 ? `$${Math.abs(balance).toFixed(2)} credit` : '$0.00';
  const dischargeType = stay.discharge_type || '';
  const uaResult = stay.ua_at_discharge || '';
  const twoWeek = stay.two_week_notice || '';
  const reason = stay.discharge_reason || '—';
  const notes = stay.discharge_notes || '';
  const completedBy = stay.discharged_by || '—';
  const notAllowedBack = stay.not_allowed_back || false;
  const needsReview = stay.needs_review_before_readmit || false;

  const row = (label, value, highlight = '') => `
    <tr>
      <td style="font-weight:bold;padding:10px 14px;border:1px solid #52525b;width:160px;vertical-align:top;">${label}</td>
      <td style="padding:10px 14px;border:1px solid #52525b;${highlight}">${value}</td>
    </tr>`;

  const choiceRow = (label, options, selected) => {
    const opts = options.map(o => `<span style="margin-right:24px;">${o === selected ? `<span style="background:rgba(250,204,21,0.45);color:#000;padding:1px 6px;border-radius:3px;">${o}</span>` : `<span style="color:#4b5563;">${o}</span>`}</span>`).join('');
    return row(label, `<span style="font-size:13px;">${opts}</span>`);
  };

  const logoHtml = logoSrc
    ? `<img src="${logoSrc}" style="width:70px;height:70px;object-fit:contain;" />`
    : `<div style="width:70px;height:70px;border:2px solid #8b1c1c;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:bold;color:#8b1c1c;">KL</div>`;

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <title>Discharge Sheet – ${name}</title>
  <style>
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; color-adjust: exact; }
    @media print { body { margin: 0; } .no-print { display: none; } img, div { break-inside: avoid; page-break-inside: avoid; } }
    body { font-family: Arial, sans-serif; margin: 40px; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; color-adjust: exact; }
    .header { display: flex; align-items: center; gap: 20px; margin-bottom: 8px; }
    .org-name { font-size: 22px; font-weight: bold; }
    .org-sub { font-size: 13px; color: #71717a; }
    hr { border: none; border-top: 1px solid #4b5563; margin: 14px 0 20px 0; }
    h2 { text-align: center; font-size: 18px; margin: 0 0 20px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    img { max-width: 100%; }
    .print-btn { position: fixed; top: 16px; right: 16px; padding: 10px 20px; background: #8b1c1c; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
  </style></head><body>
  <button class="no-print print-btn" onclick="window.print()">⬇ Print / Save PDF</button>
  <div class="header">
    ${logoHtml}
    <div>
      <div class="org-name">KINGDOM LIVING IOWA</div>
      <div class="org-sub">Non-Profit Recovery Community</div>
    </div>
  </div>
  <hr/>
  <h2>Discharge Sheet</h2>
  <table>
    ${row('Name:', name)}
    ${row('Location:', location)}
    ${row('Start Date:', startDate)}
    ${row('Date of Discharge:', dischargeDate)}
    ${choiceRow('Type of Discharge:', ['Complete', 'Incomplete'], dischargeType)}
    ${row('Reason for Discharge:', reason, 'line-height:1.6;')}
    ${notes ? row('Notes:', notes, 'line-height:1.6;color:#18181b;') : ''}
    ${choiceRow('UA:', ['Positive', 'Negative', 'N/A'], uaResult)}
    ${choiceRow('Did client give two-week notice?', ['Yes', 'No'], twoWeek)}
    ${row('Completed by:', completedBy)}
    ${row('Date of Completion:', completionDate)}
    ${row('Final Balance:', balanceStr, balance > 0 ? 'color:#b22222;font-weight:bold;' : '')}
    ${notAllowedBack ? row('🚫 Not Allowed Back:', 'Yes', 'color:#b22222;font-weight:bold;') : ''}
    ${needsReview ? row('⚠️ Needs Review Before Re-admitting:', 'Yes', 'color:#d97706;font-weight:bold;') : ''}
  </table>
  ${photoUrls?.length ? `
    <h3 style="margin:28px 0 12px;font-size:15px;">Discharge Photos</h3>
    <div style="display:flex;flex-wrap:wrap;gap:12px;">
      ${photoUrls.map(url => `<div style="width:220px;height:220px;display:flex;align-items:center;justify-content:center;background:#f4f4f5;border-radius:6px;border:1px solid #52525b;overflow:hidden;page-break-inside:avoid;break-inside:avoid;"><img src="${url}" style="max-width:100%;max-height:100%;object-fit:contain;" /></div>`).join('')}
    </div>` : ''
  }
  </body></html>`;

  const win = window.open('', '_blank', 'width=800,height=900');
  win.document.write(html);
  win.document.close();
}
function generateStayHistoryPDF(stay, client, history, logoSrc) {
  const name = client.full_name || '—';
  const logoHtml = logoSrc ? `<img src="${logoSrc}" style="width:70px;height:70px;object-fit:contain;" />` : `<div style="width:70px;height:70px;border:2px solid #8b1c1c;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:bold;color:#8b1c1c;">KL</div>`;
  const generatedDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const fmt = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  const fmtFull = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

  const balance = parseFloat(stay.balance_at_discharge) || 0;

  const section = (title) => `<div style="font-size:13px;font-weight:700;color:#b22222;text-transform:uppercase;letter-spacing:0.08em;margin:24px 0 10px;border-left:4px solid #b22222;padding-left:10px;">${title}</div>`;
  const row = (label, value, color) => `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #c9c9cf;"><span style="font-size:14px;color:#71717a;">${label}</span><span style="font-size:14px;font-weight:600;color:${color || '#18181b'};">${value}</span></div>`;

  const timelineRows = history.timeline.length === 0
    ? '<p style="color:#6b7280;font-size:13px;padding:6px 0;">No timeline entries during this stay.</p>'
    : history.timeline.map(e => `
      <div style="padding:8px 0;border-bottom:1px solid #c9c9cf;">
        <div style="display:flex;justify-content:space-between;"><strong style="font-size:13px;">${e.entry_type}${e.ua_result ? ' — ' + e.ua_result : ''}${e.severity ? ' — ' + e.severity : ''}</strong><span style="font-size:12px;color:#6b7280;">${fmtFull(e.created_at)}</span></div>
        ${e.notes ? `<div style="font-size:13px;color:#71717a;margin-top:3px;">${e.notes}</div>` : ''}
        ${e.author ? `<div style="font-size:12px;color:#4b5563;margin-top:2px;">By ${e.author}</div>` : ''}
      </div>`).join('');

  const checkinRows = history.checkIns.length === 0
    ? '<p style="color:#6b7280;font-size:13px;padding:6px 0;">No weekly check-ins during this stay.</p>'
    : history.checkIns.map(e => `
      <div style="padding:8px 0;border-bottom:1px solid #c9c9cf;">
        <div style="display:flex;justify-content:space-between;"><strong style="font-size:13px;">Weekly Check-In</strong><span style="font-size:12px;color:#6b7280;">${fmtFull(e.created_at)}</span></div>
        ${e.checkin_meetings != null ? `<div style="font-size:13px;color:#71717a;">Meetings: ${e.checkin_meetings}</div>` : ''}
        ${e.checkin_sponsor_contacts != null ? `<div style="font-size:13px;color:#71717a;">Sponsor contacts: ${e.checkin_sponsor_contacts}</div>` : ''}
        ${e.checkin_step ? `<div style="font-size:13px;color:#71717a;">Step: ${e.checkin_step}</div>` : ''}
        ${e.notes ? `<div style="font-size:13px;color:#71717a;margin-top:3px;">${e.notes}</div>` : ''}
      </div>`).join('');

  const formsRows = (history.overnights.length === 0 && !history.welcomePacket)
    ? '<p style="color:#6b7280;font-size:13px;padding:6px 0;">No forms submitted during this stay.</p>'
    : `${history.welcomePacket ? `<div style="padding:8px 0;border-bottom:1px solid #c9c9cf;"><strong style="font-size:13px;">Welcome Packet</strong> <span style="font-size:12px;color:#6b7280;">— Completed ${fmtFull(history.welcomePacket.created_at)}</span></div>` : ''}
      ${history.overnights.map(r => `
        <div style="padding:8px 0;border-bottom:1px solid #c9c9cf;">
          <div style="display:flex;justify-content:space-between;"><strong style="font-size:13px;">Overnight Pass Request</strong><span style="font-size:12px;color:#6b7280;text-transform:capitalize;">${r.status || 'pending'}</span></div>
          <div style="font-size:13px;color:#71717a;">${fmt(r.departure_datetime || r.start_date)} → ${fmt(r.return_datetime || r.end_date)}</div>
          ${r.reason ? `<div style="font-size:13px;color:#71717a;">Reason: ${r.reason}</div>` : ''}
        </div>`).join('')}`;

  const chargeRows = history.charges.length === 0
    ? '<p style="color:#6b7280;font-size:13px;padding:6px 0;">No charges during this stay.</p>'
    : history.charges.map(c => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #c9c9cf;"><span style="font-size:13px;color:#71717a;">${c.description || c.charge_type || 'Charge'}${c.due_date ? ` — Due ${fmt(c.due_date)}` : ''}</span><span style="font-size:13px;font-weight:600;color:#b22222;">$${parseFloat(c.amount || 0).toFixed(2)}</span></div>`).join('');

  const paymentRows = history.payments.length === 0
    ? '<p style="color:#6b7280;font-size:13px;padding:6px 0;">No payments during this stay.</p>'
    : history.payments.map(p => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #c9c9cf;"><span style="font-size:13px;color:#71717a;">${p.payment_method ? p.payment_method.charAt(0).toUpperCase() + p.payment_method.slice(1) : 'Payment'}${p.payment_date ? ` — ${fmt(p.payment_date)}` : ''}</span><span style="font-size:13px;font-weight:600;color:#16a34a;">$${parseFloat(p.amount || 0).toFixed(2)}</span></div>`).join('');

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <title>Stay History – ${name}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: Arial, sans-serif; color: #18181b; background: #ffffff; padding: 40px; max-width: 800px; margin: 0 auto; }
    .header { display: flex; align-items: center; gap: 20px; margin-bottom: 8px; }
    .org-name { font-size: 24px; font-weight: 700; }
    .org-sub { font-size: 13px; color: #6b7280; margin-top: 2px; }
    .divider { height: 3px; background: #b22222; margin: 14px 0; }
    .report-title { font-size: 20px; font-weight: 700; color: #b22222; margin-bottom: 4px; }
    .report-sub { font-size: 13px; color: #6b7280; margin-bottom: 8px; }
    .print-btn { position: fixed; top: 16px; right: 16px; padding: 10px 20px; background: #8b1c1c; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
    @media print { .print-btn { display: none; } body { padding: 20px; } }
  </style></head><body>
  <button class="print-btn" onclick="window.print()">⬇ Print / Save PDF</button>
  <div class="header">${logoHtml}<div><div class="org-name">KINGDOM LIVING IOWA</div><div class="org-sub">Non-Profit Recovery Community</div></div></div>
  <div class="divider"></div>
  <div class="report-title">Stay History Report</div>
  <div class="report-sub">${name} &nbsp;·&nbsp; ${stay.house_name || '—'} &nbsp;·&nbsp; Generated ${generatedDate}</div>

  ${section('Stay Summary')}
  ${row('Move-In', fmt(stay.start_date))}
  ${row('Discharge', fmt(stay.discharge_date))}
  ${row('Reason for Discharge', stay.discharge_reason || '—')}
  ${stay.discharge_notes ? row('Notes', stay.discharge_notes) : ''}
  ${row('Discharged By', stay.discharged_by || '—')}
  ${row('Balance at Discharge', balance > 0 ? `$${balance.toFixed(2)} owed` : balance < 0 ? `$${Math.abs(balance).toFixed(2)} credit` : '$0.00', balance > 0 ? '#b22222' : '#16a34a')}

  ${section('Timeline Entries')}
  ${timelineRows}

  ${section('Weekly Check-Ins')}
  ${checkinRows}

  ${section('Forms Submitted')}
  ${formsRows}

  ${section('Charges')}
  ${chargeRows}

  ${section('Payments')}
  ${paymentRows}

  <div style="margin-top:32px;text-align:center;color:#52525b;font-size:12px;">Kingdom Living Iowa · Non-Profit Recovery Community<br>Generated ${generatedDate}</div>
  </body></html>`;

  const win = window.open('', '_blank', 'width=800,height=1000');
  win.document.write(html);
  win.document.close();
}
function generateProgressReportPDF(client, uaRecords, meetingRecords, choreRecords, stays, checkIn, logoSrc, extras = {}) {
  const name = client.full_name || '—';
  const logoHtml = logoSrc ? `<img src="${logoSrc}" style="width:70px;height:70px;object-fit:contain;" />` : `<div style="width:70px;height:70px;border:2px solid #8b1c1c;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:bold;color:#8b1c1c;">KL</div>`;
  const fmtDate = (d) => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '—';
  const fmtShort = (ts) => ts ? new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fmtMoney = (n) => '$' + Math.abs(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = new Date();
  const generatedDate = today.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  const soberDays = client.sober_date ? Math.floor((today - new Date(client.sober_date + 'T12:00:00')) / (1000*60*60*24)) : null;
  const daysInProgram = client.start_date ? Math.floor((today - new Date(client.start_date + 'T12:00:00')) / (1000*60*60*24)) : null;

  const fourWeeksAgo = new Date(today); fourWeeksAgo.setDate(today.getDate() - 28);
  const recentMeetings = meetingRecords.filter(m => new Date(m.created_at) >= fourWeeksAgo);
  const totalMeetings = meetingRecords.length;

  const totalUAs = uaRecords.length;
  const negUAs = uaRecords.filter(u => u.event_name === 'Negative').length;
  const posUAs = uaRecords.filter(u => u.event_name === 'Positive').length;
  const lastUA = uaRecords[0];

  // Extra data passed in by the Progress Report button
  const checkIns = extras.checkIns || [];
  const recent = extras.recentTimeline || [];
  const balance = extras.balance;                 // charges minus payments: positive = owed
  const houseCheckIns = recent.filter(e => e.entry_type === 'Check-In');
  const missedCheckIns = houseCheckIns.filter(e => /not here/i.test(e.notes || '') && !/\(approved\)/i.test(e.notes || ''));
  const infractions = recent.filter(e => e.entry_type === 'Infraction' || e.entry_type === 'Crisis');

  const employed = checkIn ? checkIn.checkin_employed : null;
  const employer = checkIn ? checkIn.checkin_employer : null;

  const section = (title) => `<div style="font-size:13px;font-weight:700;color:#b22222;text-transform:uppercase;letter-spacing:0.08em;margin:24px 0 10px;border-left:4px solid #b22222;padding-left:10px;">${title}</div>`;
  const row = (label, value, highlight = '') => `<div style="display:flex;justify-content:space-between;gap:16px;padding:8px 0;border-bottom:1px solid #c9c9cf;"><span style="font-size:14px;color:#71717a;">${label}</span><span style="font-size:14px;font-weight:600;color:${highlight || '#18181b'};text-align:right;">${value}</span></div>`;

  const checkInTable = checkIns.length === 0 ? '<p style="color:#6b7280;font-size:14px;padding:8px 0;">No weekly check-ins on record.</p>' : `
  <table style="width:100%;border-collapse:collapse;font-size:13px;">
    <thead><tr style="background:#f5f5f5;">
      <th style="text-align:left;padding:8px;border-bottom:2px solid #c9c9cf;">Date</th>
      <th style="text-align:center;padding:8px;border-bottom:2px solid #c9c9cf;">Meetings</th>
      <th style="text-align:center;padding:8px;border-bottom:2px solid #c9c9cf;">Sponsor contacts</th>
      <th style="text-align:center;padding:8px;border-bottom:2px solid #c9c9cf;">Step</th>
      <th style="text-align:center;padding:8px;border-bottom:2px solid #c9c9cf;">Employed</th>
    </tr></thead>
    <tbody>
      ${checkIns.map(c => `<tr>
        <td style="padding:8px;border-bottom:1px solid #e4e4e7;">${fmtShort(c.created_at)}</td>
        <td style="text-align:center;padding:8px;border-bottom:1px solid #e4e4e7;">${c.checkin_meetings ?? '—'}</td>
        <td style="text-align:center;padding:8px;border-bottom:1px solid #e4e4e7;">${c.checkin_sponsor_contacts ?? '—'}</td>
        <td style="text-align:center;padding:8px;border-bottom:1px solid #e4e4e7;">${esc(c.checkin_step || '—')}</td>
        <td style="text-align:center;padding:8px;border-bottom:1px solid #e4e4e7;">${c.checkin_employed === true ? 'Yes' : c.checkin_employed === false ? 'No' : '—'}</td>
      </tr>`).join('')}
    </tbody>
  </table>`;

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <title>Progress Report – ${esc(name)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: Arial, sans-serif; color: #18181b; background: #ffffff; padding: 40px; max-width: 800px; margin: 0 auto; }
    .header { display: flex; align-items: center; gap: 20px; margin-bottom: 8px; }
    .org-name { font-size: 24px; font-weight: 700; }
    .org-sub { font-size: 13px; color: #6b7280; margin-top: 2px; }
    .divider { height: 3px; background: #b22222; margin: 14px 0; }
    .report-title { font-size: 20px; font-weight: 700; color: #b22222; margin-bottom: 4px; }
    .report-sub { font-size: 13px; color: #6b7280; margin-bottom: 20px; }
    .stat-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 8px; }
    .stat-box { background: #f5f5f5; border-radius: 8px; padding: 14px; text-align: center; }
    .stat-num { font-size: 28px; font-weight: 700; color: #18181b; }
    .stat-label { font-size: 12px; color: #6b7280; margin-top: 4px; }
    .checkin-box { background: #f5f5f5; border-radius: 8px; padding: 14px; margin-top: 8px; }
    .print-btn { position: fixed; top: 16px; right: 16px; padding: 10px 20px; background: #8b1c1c; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
    @media print { .print-btn { display: none; } body { padding: 20px; } }
  </style></head><body>
  <button class="print-btn" onclick="window.print()">⬇ Print / Save PDF</button>
  <div class="header">${logoHtml}<div><div class="org-name">KINGDOM LIVING IOWA</div><div class="org-sub">Non-Profit Recovery Community</div></div></div>
  <div class="divider"></div>
  <div class="report-title">Client Progress Report</div>
  <div class="report-sub">Generated ${generatedDate}</div>

  ${section('Client Information')}
  ${row('Name', esc(name))}
  ${row('House', esc(client.house_name || '—'))}
  ${row('Status', esc(client.status || '—'))}
  ${row('Level', client.level ? `Level ${client.level}` : '—')}
  ${row('Move-In Date', fmtDate(client.start_date))}
  ${daysInProgram !== null ? row('Days in Program', `${daysInProgram} days`) : ''}
  ${row('PO Name', esc(client.po_name || '—'))}
  ${row('Recovery Meetings', esc(client.recovery_meetings || '—'))}
  ${row('Employed', employed === true ? 'Yes' : employed === false ? 'No' : '—')}
  ${employer ? row('Employer', esc(employer)) : ''}

  ${section('Recovery')}
  ${row('Recovery Date', fmtDate(client.sober_date))}
  ${soberDays !== null ? row('Days in Recovery', `${soberDays} days`, soberDays >= 90 ? '#16a34a' : '#b45309') : ''}

  ${section('UA History')}
  <div class="stat-grid">
    <div class="stat-box"><div class="stat-num">${totalUAs}</div><div class="stat-label">Total UAs</div></div>
    <div class="stat-box"><div class="stat-num" style="color:#16a34a;">${negUAs}</div><div class="stat-label">Negative</div></div>
    <div class="stat-box"><div class="stat-num" style="color:${posUAs > 0 ? '#dc2626' : '#16a34a'};">${posUAs}</div><div class="stat-label">Positive</div></div>
  </div>
  ${lastUA ? row('Most Recent UA', `${esc(lastUA.event_name || 'Unknown')} — ${fmtShort(lastUA.created_at)}`, lastUA.event_name === 'Negative' ? '#16a34a' : '#dc2626') : row('Most Recent UA', 'No UAs on record')}

  ${section('Meeting Attendance')}
  <div class="stat-grid">
    <div class="stat-box"><div class="stat-num">${totalMeetings}</div><div class="stat-label">Total Meetings</div></div>
    <div class="stat-box"><div class="stat-num">${recentMeetings.length}</div><div class="stat-label">Last 4 Weeks</div></div>
    <div class="stat-box"><div class="stat-num" style="color:${recentMeetings.length >= 16 ? '#16a34a' : recentMeetings.length >= 8 ? '#b45309' : '#dc2626'};">${Math.round(recentMeetings.length / 4 * 10) / 10}</div><div class="stat-label">Avg / Week</div></div>
  </div>

  ${section('Activity (Last 30 Days)')}
  <div class="stat-grid">
    <div class="stat-box"><div class="stat-num">${houseCheckIns.length}</div><div class="stat-label">House Check-Ins</div></div>
    <div class="stat-box"><div class="stat-num" style="color:${missedCheckIns.length > 0 ? '#dc2626' : '#16a34a'};">${missedCheckIns.length}</div><div class="stat-label">Unapproved Absences</div></div>
    <div class="stat-box"><div class="stat-num" style="color:${infractions.length > 0 ? '#dc2626' : '#16a34a'};">${infractions.length}</div><div class="stat-label">Infractions</div></div>
  </div>
  ${infractions.map(e => row(`${fmtShort(e.created_at)} · ${esc(e.entry_type)}`, esc((e.notes || '').slice(0, 160)), '#dc2626')).join('')}

  ${section('Weekly Check-Ins (Last 4)')}
  ${checkInTable}
  ${checkIn ? `
  <div class="checkin-box">
    <div style="font-size:12px;color:#b22222;font-weight:600;margin-bottom:10px;">Latest — submitted ${fmtShort(checkIn.created_at)}${checkIn.author ? ` by ${esc(checkIn.author)}` : ''}</div>
    ${checkIn.checkin_payment_plan ? row('Payment plan', esc(checkIn.checkin_payment_plan)) : ''}
    ${checkIn.notes ? `<div style="margin-top:10px;padding-top:10px;border-top:1px solid #c9c9cf;"><div style="font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px;">Weekly reflection</div><div style="font-size:14px;color:#3f3f46;line-height:1.6;">${esc(checkIn.notes)}</div></div>` : ''}
  </div>` : ''}

  ${balance != null ? `
  ${section('Payment Standing')}
  ${row('Current Balance', balance > 0 ? `${fmtMoney(balance)} owed` : balance < 0 ? `${fmtMoney(balance)} credit` : 'Paid in full', balance > 0 ? '#dc2626' : '#16a34a')}
  ${row('Standing', balance > 0 ? 'Balance owed' : 'Good standing', balance > 0 ? '#dc2626' : '#16a34a')}` : ''}

  <div style="margin-top:32px;text-align:center;color:#52525b;font-size:12px;">Kingdom Living Iowa · Non-Profit Recovery Community<br>Generated ${generatedDate}</div>
  </body></html>`;

  const win = window.open('', '_blank', 'width=800,height=1000');
  win.document.write(html);
  win.document.close();
}

function generateUAHistoryPDF(client, uaRecords, logoSrc) {
  const name = client.full_name || '—';
  const logoHtml = logoSrc ? `<img src="${logoSrc}" style="width:70px;height:70px;object-fit:contain;" />` : `<div style="width:70px;height:70px;border:2px solid #8b1c1c;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:bold;color:#8b1c1c;">KL</div>`;
  const generatedDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const fmtDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const negCount = uaRecords.filter(u => u.event_name === 'Negative').length;
  const posCount = uaRecords.filter(u => u.event_name === 'Positive').length;
  const incCount = uaRecords.filter(u => u.event_name === 'Inconclusive').length;
  const refCount = uaRecords.filter(u => u.event_name === 'Refused').length;

  const resultColor = (r) => r === 'Negative' ? '#16a34a' : r === 'Positive' ? '#dc2626' : r === 'Inconclusive' ? '#b45309' : '#6b7280';

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <title>UA History – ${name}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: Arial, sans-serif; color: #18181b; background: #ffffff; padding: 40px; max-width: 800px; margin: 0 auto; }
    .header { display: flex; align-items: center; gap: 20px; margin-bottom: 8px; }
    .org-name { font-size: 24px; font-weight: 700; }
    .org-sub { font-size: 13px; color: #6b7280; margin-top: 2px; }
    .divider { height: 3px; background: #b22222; margin: 14px 0; }
    .report-title { font-size: 20px; font-weight: 700; color: #b22222; margin-bottom: 4px; }
    .report-sub { font-size: 13px; color: #6b7280; margin-bottom: 20px; }
    .summary { display: grid; grid-template-columns: repeat(4,1fr); gap: 12px; margin-bottom: 24px; }
    .sum-box { background: #f5f5f5; border-radius: 8px; padding: 12px; text-align: center; }
    .sum-num { font-size: 26px; font-weight: 700; }
    .sum-label { font-size: 12px; color: #6b7280; margin-top: 3px; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th { background: #f4f4f6; color: #18181b; padding: 10px 12px; text-align: left; font-size: 13px; }
    td { padding: 10px 12px; border-bottom: 1px solid #c9c9cf; }
    tr:nth-child(even) td { background: #f9f9f9; }
    .result-badge { padding: 2px 10px; border-radius: 20px; font-size: 13px; font-weight: 600; color: #18181b; display: inline-block; }
    .print-btn { position: fixed; top: 16px; right: 16px; padding: 10px 20px; background: #8b1c1c; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
    @media print { .print-btn { display: none; } body { padding: 20px; } }
  </style></head><body>
  <button class="print-btn" onclick="window.print()">⬇ Print / Save PDF</button>
  <div class="header">${logoHtml}<div><div class="org-name">KINGDOM LIVING IOWA</div><div class="org-sub">Non-Profit Recovery Community</div></div></div>
  <div class="divider"></div>
  <div class="report-title">UA History Report</div>
  <div class="report-sub">${name} &nbsp;·&nbsp; ${client.house_name || '—'} &nbsp;·&nbsp; Generated ${generatedDate}</div>

  <div class="summary">
    <div class="sum-box"><div class="sum-num">${uaRecords.length}</div><div class="sum-label">Total UAs</div></div>
    <div class="sum-box"><div class="sum-num" style="color:#16a34a;">${negCount}</div><div class="sum-label">Negative</div></div>
    <div class="sum-box"><div class="sum-num" style="color:${posCount > 0 ? '#dc2626' : '#16a34a'};">${posCount}</div><div class="sum-label">Positive</div></div>
    <div class="sum-box"><div class="sum-num" style="color:#6b7280;">${incCount + refCount}</div><div class="sum-label">Inc. / Refused</div></div>
  </div>

  ${uaRecords.length === 0 ? '<p style="color:#6b7280;font-size:14px;">No UA records on file.</p>' : `
  <table>
    <thead><tr><th>Date</th><th>Result</th><th>Administered By</th><th>Notes</th></tr></thead>
    <tbody>
      ${uaRecords.map(u => `<tr>
        <td>${fmtDate(u.created_at)}</td>
        <td><span class="result-badge" style="background:${resultColor(u.event_name)};">${u.event_name || '—'}</span></td>
        <td>${u.author || '—'}</td>
        <td style="color:#71717a;">${u.notes || '—'}</td>
      </tr>`).join('')}
    </tbody>
  </table>`}

  <div style="margin-top:32px;text-align:center;color:#52525b;font-size:12px;">Kingdom Living Iowa · Non-Profit Recovery Community<br>Generated ${generatedDate}</div>
  </body></html>`;

  const win = window.open('', '_blank', 'width=800,height=1000');
  win.document.write(html);
  win.document.close();
}

const LISTS = ['DOC Men', 'Community Men', 'Treatment Men', 'DOC Women', 'Community Women', 'Treatment Women'];

const STATUS_FLOW = {
  'Applied': ['Accepted', 'Waiting List', 'Pending', 'Active', 'Discharged', 'Denied', 'Archived'],
  'Accepted': ['Applied', 'Waiting List', 'Pending', 'Active', 'Discharged', 'Denied', 'Archived'],
  'Waiting List': ['Applied', 'Accepted', 'Pending', 'Active', 'Discharged', 'Denied', 'Archived'],
  'Pending': ['Applied', 'Accepted', 'Waiting List', 'Active', 'Discharged', 'Denied', 'Archived'],
  'Active': ['Applied', 'Accepted', 'Waiting List', 'Pending', 'Discharged', 'Denied', 'Archived'],
  'Discharged': ['Applied', 'Accepted', 'Waiting List', 'Pending', 'Active', 'Denied', 'Archived'],
  'Denied': ['Applied', 'Accepted', 'Waiting List', 'Pending', 'Active', 'Discharged', 'Archived'],
  'Archived': ['Applied', 'Accepted', 'Waiting List', 'Pending', 'Active', 'Discharged', 'Denied'],
};

const ENTRY_TYPES = ['UA', 'Crisis', 'Infraction', 'Meeting', 'Mood Check-In', 'Check-In', 'General Note', 'Jobs Applied For', 'Weekly Check-In'];

const PRIMARY_TABS = ['overview', 'payments', 'UAs', 'meetings', 'chores', 'medications', 'timeline'];
const MORE_TABS = ['stays', 'forms', 'application', 'documents', 'notes'];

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

// Distance between two lat/lng points, in meters.
const haversineMeters = (lat1, lng1, lat2, lng2) => {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Turns a location_sessions row + its location_pings rows into the numbers
// the Meeting timeline card shows: how long they stayed, whether they left
// the geofenced area and how many times, and how far they got.
//
// Honesty note: if a session is still "active" but hasn't gotten a ping in
// over 20 minutes, the phone almost certainly lost signal or the tab got
// killed by the OS (true background tracking isn't reliable from a web
// app) — this is shown as "Lost signal" using the last known ping as the
// effective end, rather than pretending we know what happened after that.
const STALE_SESSION_MS = 20 * 60 * 1000;

const computeMeetingStats = (session, pings) => {
  const radius = session.radius_m || 100;
  const origin = session.origin_lat != null && session.origin_lng != null
    ? { lat: session.origin_lat, lng: session.origin_lng }
    : pings[0] ? { lat: pings[0].lat, lng: pings[0].lng } : null;

  let exits = 0;
  let wasInside = true;
  let maxDeparture = 0;
  pings.forEach((p) => {
    if (!origin) return;
    const d = haversineMeters(origin.lat, origin.lng, p.lat, p.lng);
    const inside = d <= radius;
    if (!inside) {
      maxDeparture = Math.max(maxDeparture, d);
      if (wasInside) exits += 1;
      wasInside = false;
    } else {
      wasInside = true;
    }
  });

  const lastPing = pings[pings.length - 1] || null;
  const now = Date.now();
  const startedAt = new Date(session.started_at).getTime();
  const lastPingAt = lastPing ? new Date(lastPing.recorded_at).getTime() : startedAt;
  const isStale = session.status === 'active' && (now - lastPingAt) > STALE_SESSION_MS;

  let endedAt;
  if (session.status === 'ended') endedAt = new Date(session.ended_at).getTime();
  else if (isStale) endedAt = lastPingAt;
  else endedAt = now;

  const durationMin = Math.max(0, Math.round((endedAt - startedAt) / 60000));
  const currentlyInside = wasInside;

  let statusLabel, statusColor;
  if (session.status === 'active' && !isStale) {
    statusLabel = currentlyInside ? 'Tracking — here now' : 'Tracking — away from area';
    statusColor = '#16a34a';
  } else if (isStale) {
    statusLabel = 'Lost signal';
    statusColor = '#c2410c';
  } else {
    statusLabel = currentlyInside ? 'Completed' : 'Left the area';
    statusColor = currentlyInside ? '#16a34a' : '#dc2626';
  }

  return { session, pings, origin, durationMin, exits, maxDeparture: Math.round(maxDeparture), statusLabel, statusColor, lastPing, isStale };
};

const getWeekStart = (date) => {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
};

const formatWeekLabel = (weekStart) => {
  const end = new Date(weekStart);
  end.setDate(end.getDate() + 6);
  const opts = { month: 'short', day: 'numeric' };
  return `${weekStart.toLocaleDateString('en-US', opts)} – ${end.toLocaleDateString('en-US', opts)}`;
};

const groupByWeek = (entries) => {
  const weeks = {};
  entries.forEach((entry) => {
    const weekStart = getWeekStart(new Date(entry.created_at));
    const key = weekStart.toISOString();
    if (!weeks[key]) weeks[key] = { weekStart, entries: [] };
    weeks[key].entries.push(entry);
  });
  return Object.values(weeks).sort((a, b) => b.weekStart - a.weekStart);
};
function InvitePortalButton({ client }) {
  const [status, setStatus] = useState('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const handleInvite = async (e) => {
    e.stopPropagation();
    if (status === 'sent') return;
    if (!window.confirm(`Send a portal invite to ${client.email}?`)) return;
    setStatus('sending');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${SUPABASE_URL}/functions/v1/invite-user`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
        body: JSON.stringify({ email: client.email }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (result.error?.includes('already been registered') || result.error?.includes('already exists')) {
          const { data: { session } } = await supabase.auth.getSession();
          const resetRes = await fetch(`${SUPABASE_URL}/functions/v1/reset-portal-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
            body: JSON.stringify({ email: client.email }),
          });
          if (resetRes.ok) {
            setStatus('sent');
            setErrorMsg('Account exists — password reset email sent instead.');
            setTimeout(() => setErrorMsg(''), 5000);
          } else {
            setErrorMsg('Account exists. Ask the client to use Forgot Password on the portal.');
            setStatus('error');
            setTimeout(() => { setStatus('idle'); setErrorMsg(''); }, 6000);
          }
          return;
        }
        throw new Error(result.error || 'Invite failed');
      }
      setStatus('sent');
      if (result.user?.id) {
        await supabase.from('clients').update({ auth_user_id: result.user.id }).eq('id', client.id);
        if (client.house_id) {
          setTimeout(async () => {
            // Same duplicate-safe lookup used everywhere else house chat
            // membership is touched in this file (order + limit instead of
            // .maybeSingle(), which throws/no-ops unlogged if more than one
            // conversations row exists for the house). Without this, a
            // client who accepts their portal invite can silently never get
            // added to their house's chat, with no error anywhere to show it.
            const { data: convRows, error: convErr } = await supabase
              .from('conversations').select('id').eq('house_id', client.house_id)
              .order('created_at', { ascending: false }).limit(1);
            if (convErr) { console.error('[invite] conversation lookup error:', convErr); return; }
            const convId = convRows?.[0]?.id;
            if (convId) {
              const { error: addErr } = await supabase.from('conversation_members').upsert({
                conversation_id: convId, user_id: result.user.id, last_read_at: new Date().toISOString(),
              }, { onConflict: 'conversation_id,user_id' });
              if (addErr) console.error('[invite] add to house chat error:', addErr);
            }
          }, 2000);
        }
      }
    } catch (err) {
      console.error(err);
      setErrorMsg(err.message);
      setStatus('error');
      setTimeout(() => { setStatus('idle'); setErrorMsg(''); }, 5000);
    }
  };
  const btnStyles = {
    idle:    { background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b' },
    sending: { background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', opacity: 0.6 },
    sent:    { background: '#dcfce7', border: '1px solid #0d9488', color: '#16a34a' },
    error:   { background: '#fee2e2', border: '1px solid #dc2626', color: '#dc2626' },
  };
  const btnLabel = { idle: '✉ Invite', sending: '...', sent: '✓ Sent', error: 'Error' };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
      <button onClick={handleInvite} style={{ ...btnStyles[status], fontSize: '14px', padding: '5px 10px', borderRadius: '7px', cursor: status === 'sent' ? 'default' : 'pointer', fontWeight: '500', transition: 'all 0.2s', whiteSpace: 'nowrap' }}>
        {btnLabel[status]}
      </button>
      {errorMsg && <p style={{ color: '#dc2626', fontSize: '11px', margin: 0, maxWidth: '200px', textAlign: 'right' }}>{errorMsg}</p>}
    </div>
  );
}

function MoveToButton({ client, onSelect }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const handleClick = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);
  const statuses = STATUS_FLOW[client.status] || [];
  if (!statuses.length) return null;
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
        style={{ background: '#f7f7f9', border: '1px solid #b8b8bf', color: '#3f3f46', fontSize: '14px', padding: '5px 10px', borderRadius: '7px', cursor: 'pointer', fontWeight: '500', display: 'flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}>
        Move to {open ? '▲' : '▼'}
      </button>
      {open && (
        <div style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', overflow: 'hidden', zIndex: 100, minWidth: '160px', boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
          {statuses.map(ns => (
            <button key={ns} onClick={e => { e.stopPropagation(); setOpen(false); onSelect(ns); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: 'transparent', border: 'none', color: '#3f3f46', fontSize: '14px', cursor: 'pointer', borderBottom: '1px solid #c9c9cf' }}
              onMouseEnter={e => e.currentTarget.style.background = '#c9c9cf'}
              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
              {ns}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MoveHouseModal({ client, houses, onClose, onSuccess }) {
  const [toHouseId, setToHouseId] = useState('');
  const [moveDate, setMoveDate] = useState(new Date().toISOString().split('T')[0]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const eligibleHouses = houses.filter(h => h.id !== client.house_id);

  const handleMove = async () => {
    if (!toHouseId) { alert('Please select a destination house.'); return; }
    setSaving(true);
    try {
      const fromHouseName = client.house_name || 'Unknown house';
      const toHouse = houses.find(h => h.id === toHouseId);
      const toHouseName = toHouse?.name || 'Unknown house';

      const { error } = await supabase.from('clients').update({ house_id: toHouseId }).eq('id', client.id);
      if (error) throw error;

      const { data: fromHouseData } = await supabase.from('houses').select('occupied_beds').eq('id', client.house_id).single();
      if (fromHouseData) await supabase.from('houses').update({ occupied_beds: Math.max((fromHouseData.occupied_beds || 0) - 1, 0) }).eq('id', client.house_id);
      const { data: toHouseData } = await supabase.from('houses').select('occupied_beds').eq('id', toHouseId).single();
      if (toHouseData) await supabase.from('houses').update({ occupied_beds: (toHouseData.occupied_beds || 0) + 1 }).eq('id', toHouseId);

      // client.auth_user_id (not a user_profiles lookup — that table is staff-only
      // and a client's email will never be found there, which used to make this
      // silently no-op and leave the client in their old house's chat).
      //
      // Also: look up the conversation with order+limit instead of
      // .maybeSingle() — .maybeSingle() errors out (and the result was never
      // checked here) if a house ever ends up with more than one
      // conversations row, which would silently skip the "remove from old
      // house chat" half while the "add to new house chat" half (a clean
      // single-row match for the destination) still goes through. That's
      // indistinguishable from "added to the new chat, never removed from
      // the old one" — exactly the symptom this was causing.
      if (client.auth_user_id) {
        const { data: fromConvRows, error: fromConvErr } = await supabase.from('conversations').select('id').eq('house_id', client.house_id).order('created_at', { ascending: false }).limit(1);
        if (fromConvErr) console.error('[transfer] from-house conversation lookup error:', fromConvErr);
        const fromConvId = fromConvRows?.[0]?.id;
        if (fromConvId) {
          const { error: removeErr } = await supabase.from('conversation_members').delete().eq('conversation_id', fromConvId).eq('user_id', client.auth_user_id);
          if (removeErr) console.error('[transfer] remove from old house chat error:', removeErr);
        }

        const { data: toConvRows, error: toConvErr } = await supabase.from('conversations').select('id').eq('house_id', toHouseId).order('created_at', { ascending: false }).limit(1);
        if (toConvErr) console.error('[transfer] to-house conversation lookup error:', toConvErr);
        const toConvId = toConvRows?.[0]?.id;
        if (toConvId) {
          const { error: addErr } = await supabase.from('conversation_members').upsert({ conversation_id: toConvId, user_id: client.auth_user_id, last_read_at: new Date().toISOString() }, { onConflict: 'conversation_id,user_id' });
          if (addErr) console.error('[transfer] add to new house chat error:', addErr);
        }
      }

      const noteText = note.trim() ? ` — ${note.trim()}` : '';
      await supabase.from('client_timeline').insert([{
        client_id: client.id,
        type: 'General Note',
        note: `Transferred from ${fromHouseName} to ${toHouseName} on ${moveDate}${noteText}`,
        created_at: new Date().toISOString(),
      }]);

      onSuccess(toHouseId, toHouseName);
    } catch (err) {
      alert('Error moving client: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200 }} onClick={onClose}>
      <div style={{ background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '14px', padding: '28px', width: '100%', maxWidth: '420px', boxShadow: '0 20px 60px rgba(0,0,0,0.6)' }} onClick={e => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 6px 0', fontSize: '18px', fontWeight: '600', color: '#18181b' }}>Move to a Different House</h3>
        <p style={{ margin: '0 0 20px 0', fontSize: '14px', color: '#6b7280' }}>
          Currently at <strong style={{ color: '#3f3f46' }}>{client.house_name || 'Unknown'}</strong>. Status stays Active — no discharge recorded.
        </p>
        <div style={{ marginBottom: '14px' }}>
          <label style={{ display: 'block', fontSize: '14px', color: '#52525b', marginBottom: '5px' }}>Destination House *</label>
          <select value={toHouseId} onChange={e => setToHouseId(e.target.value)}
            style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 12px', color: toHouseId ? '#18181b' : '#71717a', fontSize: '14px', boxSizing: 'border-box' }}>
            <option value="">Select a house...</option>
            {eligibleHouses.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </div>
        <div style={{ marginBottom: '14px' }}>
          <label style={{ display: 'block', fontSize: '14px', color: '#52525b', marginBottom: '5px' }}>Transfer Date</label>
          <input type="date" value={moveDate} onChange={e => setMoveDate(e.target.value)}
            style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
        </div>
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', fontSize: '14px', color: '#52525b', marginBottom: '5px' }}>Note (optional)</label>
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="Reason for transfer, room change, etc."
            style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 12px', color: '#18181b', fontSize: '14px', resize: 'vertical', fontFamily: "'Inter', 'system-ui', sans-serif", boxSizing: 'border-box' }} />
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={onClose} style={{ flex: 1, padding: '11px', background: 'transparent', border: '1px solid #b8b8bf', borderRadius: '9px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
            Cancel
          </button>
          <button onClick={handleMove} disabled={saving || !toHouseId}
            style={{ flex: 1, padding: '11px', background: saving || !toHouseId ? '#c9c9cf' : '#dbeafe', border: '1px solid ' + (saving || !toHouseId ? '#b0b0b7' : '#2563eb'), borderRadius: '9px', color: saving || !toHouseId ? '#71717a' : '#2563eb', fontSize: '14px', fontWeight: '600', cursor: saving || !toHouseId ? 'not-allowed' : 'pointer' }}>
            {saving ? 'Moving...' : 'Confirm Transfer'}
          </button>
        </div>
      </div>
    </div>
  );
}

function WeeklyReflectionForm({ entryForm, setEntryForm }) {
  return (
    <>
      <div style={{ marginBottom: '12px' }}>
        <label style={sf.label}>Overall mood this week (1–10): {entryForm.reflection_mood || 5}</label>
        <input type="range" min="1" max="10" value={entryForm.reflection_mood || 5}
          onChange={e => setEntryForm(p => ({ ...p, reflection_mood: e.target.value }))} style={{ width: '100%' }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', color: '#52525b', marginTop: '2px' }}>
          <span>1 — Rough</span><span>10 — Great</span>
        </div>
      </div>
      <div style={{ marginBottom: '12px' }}>
        <label style={sf.label}>Biggest challenge this week</label>
        <textarea value={entryForm.reflection_challenge || ''} onChange={e => setEntryForm(p => ({ ...p, reflection_challenge: e.target.value }))}
          style={{ ...sf.input, resize: 'vertical' }} rows={2} placeholder="What was hard this week?" />
      </div>
      <div style={{ marginBottom: '12px' }}>
        <label style={sf.label}>A win or something you're proud of</label>
        <textarea value={entryForm.reflection_win || ''} onChange={e => setEntryForm(p => ({ ...p, reflection_win: e.target.value }))}
          style={{ ...sf.input, resize: 'vertical' }} rows={2} placeholder="What went well or what are you proud of?" />
      </div>
      <div style={{ marginBottom: '12px' }}>
        <label style={sf.label}>Goals for next week</label>
        <textarea value={entryForm.reflection_goals || ''} onChange={e => setEntryForm(p => ({ ...p, reflection_goals: e.target.value }))}
          style={{ ...sf.input, resize: 'vertical' }} rows={2} placeholder="What do you want to focus on next week?" />
      </div>
    </>
  );
}

function WeeklyReflectionCard({ entry }) {
  let data = null;
  try { data = entry.reflection_data ? JSON.parse(entry.reflection_data) : null; } catch { data = null; }
  return (
    <div style={{ marginTop: '6px' }}>
      {data?.mood && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
          <span style={{ fontSize: '14px', color: '#52525b' }}>Mood:</span>
          <span style={{ ...st.badge, background: '#ffedd5', color: '#c2410c' }}>{data.mood}/10</span>
        </div>
      )}
      {data?.challenge && <div style={{ marginBottom: '8px' }}><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Challenge</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{data.challenge}</p></div>}
      {data?.win && <div style={{ marginBottom: '8px' }}><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Win</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{data.win}</p></div>}
      {data?.goals && <div style={{ marginBottom: '8px' }}><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Goals for next week</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{data.goals}</p></div>}
      {entry.notes && <div><p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 2px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Additional notes</p><p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{entry.notes}</p></div>}
    </div>
  );
}
function ClientApplicationView({ client }) {
  const [app, setApp] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      let data = null;
      if (client.application_id) {
        const res = await supabase.from('applications').select('*').eq('id', client.application_id).maybeSingle();
        data = res.data;
      }
      if (!data && client.email) {
        const res = await supabase.from('applications').select('*').eq('email', client.email).order('created_at', { ascending: false }).limit(1).maybeSingle();
        data = res.data;
      }
      setApp(data);
      setLoading(false);
    };
    load();
  }, [client.id, client.application_id, client.email]);

  if (loading) return <div style={{ padding: 20, color: '#71717a' }}>Loading application...</div>;
  if (!app) return (
    <Card title="Application" full>
      <p style={{ color: '#71717a', fontSize: 14 }}>No application found for this client.</p>
    </Card>
  );

  const Section = ({ title, fields }) => (
    <div style={{ marginBottom: 20 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#b22222', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 10 }}>{title}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 16px' }}>
        {fields.filter(([,v]) => v != null && v !== '').map(([label, val]) => (
          <div key={label} style={{ padding: '7px 0', borderBottom: '1px solid #c9c9cf' }}>
            <div style={{ fontSize: 12, color: '#4b5563', marginBottom: 2 }}>{label}</div>
            <div style={{ fontSize: 14, color: '#3f3f46', lineHeight: 1.4 }}>{String(val)}</div>
          </div>
        ))}
      </div>
    </div>
  );

  const parsedMeds = (() => { try { return JSON.parse(app.medication_details) || []; } catch { return []; } })();
  const parsedTreatments = (() => { try { return JSON.parse(app.treatment_details) || []; } catch { return []; } })();

  return (
    <div style={{ padding: '4px 0' }}>
      <Card title="Application" full>
        <div style={{ fontSize: 12, color: '#71717a', marginBottom: 16 }}>
          Submitted {app.created_at ? new Date(app.created_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '—'}
          {' · '}<span style={{ color: app.status === 'accepted' ? '#16a34a' : app.status === 'denied' ? '#dc2626' : '#b45309', textTransform: 'capitalize', fontWeight: 600 }}>{app.status}</span>
        </div>

        <Section title="Personal Info" fields={[
          ['First Name', app.first_name],
          ['Last Name', app.last_name],
          ['Email', app.email],
          ['Phone', app.phone],
          ['Date of Birth', app.date_of_birth],
          ['Gender', app.gender || app.assigned_sex],
          ['Ethnicity', app.ethnicity],
          ['Marital Status', app.marital_status],
          ['SSN', app.ssn],
        ]} />

        <Section title="Housing & Background" fields={[
          ['Program Type', app.program || app.application_type],
          ['Present Residence', app.present_residence],
          ['Has ID?', app.has_id],
          ['Has SS Card?', app.has_ss_card],
          ['Lived Here Before?', app.lived_here_before],
          ['Current Situation', app.current_situation],
          ['Criminal History', app.criminal_history],
        ]} />

        <Section title="Employment & Disability" fields={[
          ['Employment Status', app.employment_status],
          ['Employer', app.employer_name],
          ['On Disability?', app.on_disability],
          ...(app.on_disability === 'Yes' ? [
            ['Difficulty Concentrating/Memory?', app.disability_concentrating],
            ['Difficulty Walking/Stairs?', app.disability_walking],
            ['Difficulty Dressing/Bathing?', app.disability_dressing],
            ['Able to Work?', app.able_to_work],
          ] : []),
          ['Agree to Volunteer?', app.agree_to_volunteer],
        ]} />

        <Section title="Recovery" fields={[
          ['Substance History?', app.substance_history],
          ['Drug of Choice', app.drug_of_choice],
          ['Sober Date', app.sober_date],
          ['OUD Diagnosis', app.oud_diagnosis],
          ['Recovery Meetings', app.recovery_meetings],
          ['Attended Treatment?', app.attended_treatment],
          ['Takes Medication?', app.takes_medication],
        ]} />

        <Section title="Legal" fields={[
          ['PO Name', app.po_name],
          ['PO Phone', app.po_phone],
          ['PO Email', app.po_email],
          ['On Probation?', app.on_probation],
          ['On Parole?', app.on_parole],
          ['Registered Sex Offender?', app.sex_offender],
          ['Sex Offense Details', app.sex_offense_details],
        ]} />

        <Section title="Emergency Contact" fields={[
          ['Emergency Contact Name', app.emergency_contact_name],
          ['Emergency Contact Phone', app.emergency_contact_phone],
          ['Emergency Contact Relationship', app.emergency_contact_relationship],
          ['Collateral Contacts', app.collateral_contacts],
        ]} />

        <Section title="Other" fields={[
          ['Sponsor', app.sponsor_name],
          ['Allergy Info', app.allergy_info],
          ['Doctor Info', app.doctor_info],
          ['Referral Source', app.referral_source],
          ['Correspondence Contact', app.correspondence_contact],
        ]} />

        <Section title="Consent & Signature" fields={[
          ['Form Completed By', app.form_completed_by],
          ['Agrees to Rules?', app.agree_to_rules],
          ['Agrees to KL Levels?', app.agree_to_levels],
          ['Applicant Notes', app.client_notes],
          ['Signature', app.signature],
        ]} />

        {parsedMeds.length > 0 && (
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#b22222', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 10 }}>Medications</div>
            {parsedMeds.map((med, i) => (
              <div key={i} style={{ background: '#ffffff', borderRadius: 8, padding: '10px 14px', marginBottom: 8, border: '1px solid #c9c9cf' }}>
                <div style={{ fontSize: 14, color: '#18181b', fontWeight: 600, marginBottom: 4 }}>{med.name || 'Medication ' + (i+1)}</div>
                {[['Dosage', med.dosage], ['Times/day', med.intake], ['Notes', med.notes]].filter(([,v]) => v).map(([l,v]) => (
                  <div key={l} style={{ fontSize: 13, color: '#52525b' }}>{l}: {v}</div>
                ))}
              </div>
            ))}
          </div>
        )}

        {parsedTreatments.length > 0 && (
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#b22222', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 10 }}>Treatment History</div>
            {parsedTreatments.map((t, i) => (
              <div key={i} style={{ background: '#ffffff', borderRadius: 8, padding: '10px 14px', marginBottom: 8, border: '1px solid #c9c9cf' }}>
                <div style={{ fontSize: 14, color: '#18181b', fontWeight: 600, marginBottom: 4 }}>{t.name || 'Treatment ' + (i+1)}</div>
                {[['Level of Care', t.level_of_care], ['Contact', t.contact_name], ['Phone', t.contact_phone], ['Discharge Date', t.discharge_date]].filter(([,v]) => v).map(([l,v]) => (
                  <div key={l} style={{ fontSize: 13, color: '#52525b' }}>{l}: {v}</div>
                ))}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function ClientDocumentsTab({ client }) {
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef(null);
  const folder = `documents/${client.id}`;

  const loadDocs = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase.storage.from('client-documents').list(folder, { sortBy: { column: 'created_at', order: 'desc' } });
    if (!error) setDocs((data || []).filter(d => d.name !== '.emptyFolderPlaceholder'));
    setLoading(false);
  }, [folder]);

  useEffect(() => { loadDocs(); }, [loadDocs]);

  const handleUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    for (const file of files) {
      if (file.type !== 'application/pdf') { alert(`${file.name} is not a PDF and was skipped.`); continue; }
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${folder}/${Date.now()}_${safeName}`;
      const { error } = await supabase.storage.from('client-documents').upload(path, file);
      if (error) alert(`Error uploading ${file.name}: ${error.message}`);
    }
    setUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    loadDocs();
  };

  const deleteDoc = async (name) => {
    if (!window.confirm('Delete this document?')) return;
    const { error } = await supabase.storage.from('client-documents').remove([`${folder}/${name}`]);
    if (error) { alert('Error deleting: ' + error.message); return; }
    loadDocs();
  };

  const viewDoc = (name) => {
    const { data } = supabase.storage.from('client-documents').getPublicUrl(`${folder}/${name}`);
    window.open(data.publicUrl, '_blank');
  };

  const fmtSize = (bytes) => !bytes ? '' : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const displayName = (name) => name.replace(/^\d+_/, '');

  return (
    <Card title="Documents" full action={
      <label style={{ display: 'inline-block', background: '#fee2e2', border: '1px solid #b22222', color: '#b22222', padding: '5px 12px', borderRadius: '6px', fontSize: '13px', fontWeight: '600', cursor: uploading ? 'default' : 'pointer', opacity: uploading ? 0.6 : 1 }}>
        {uploading ? 'Uploading...' : '+ Upload PDF'}
        <input ref={fileInputRef} type="file" accept="application/pdf" multiple onChange={handleUpload} disabled={uploading} style={{ display: 'none' }} />
      </label>
    }>
      {loading ? (
        <p style={{ color: '#4b5563', fontSize: '14px' }}>Loading documents...</p>
      ) : docs.length === 0 ? (
        <p style={{ color: '#4b5563', fontSize: '14px' }}>No documents uploaded yet.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {docs.map(d => (
            <div key={d.name} style={{ background: '#ffffff', borderRadius: '8px', padding: '10px 14px', border: '1px solid #c9c9cf', display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '18px' }}>📄</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p onClick={() => viewDoc(d.name)} style={{ color: '#2563eb', fontSize: '14px', fontWeight: '500', margin: 0, cursor: 'pointer', wordBreak: 'break-word' }}>{displayName(d.name)}</p>
                <p style={{ color: '#71717a', fontSize: '12px', margin: '2px 0 0 0' }}>{fmtDate(d.created_at)}{d.metadata?.size ? ` · ${fmtSize(d.metadata.size)}` : ''}</p>
              </div>
              <button onClick={() => deleteDoc(d.name)} style={{ background: 'transparent', border: '1px solid #dc2626', color: '#dc2626', padding: '4px 10px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer', flexShrink: 0 }}>Delete</button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// Imported Sobriety Hub entries list extra photos in their notes as
// "[More photos: url , url]". Split those out so they show as thumbnails.
function splitPhotoNotes(notes) {
  if (!notes) return { text: notes, extras: [] };
  const m = notes.match(/\[More photos: ([^\]]+)\]/);
  if (!m) return { text: notes, extras: [] };
  const extras = m[1].split(',').map(u => u.trim()).filter(u => u.startsWith('http'));
  const text = notes.replace(m[0], '').replace(/\s+$/, '').trim();
  return { text: text || null, extras };
}

function EntryPhotos({ photoUrl, extras, onOpen }) {
  const urls = [photoUrl, ...(extras || [])].filter(Boolean);
  if (urls.length === 0) return null;
  return (
    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px' }}>
      {urls.map(u => (
        <img key={u} src={u} alt="" onClick={() => onOpen(u)}
          style={{ width: '120px', height: '120px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #b8b8bf', cursor: 'pointer' }} />
      ))}
    </div>
  );
}

function WeeklyCheckInCard({ entry }) {
  const Row = ({ label, value }) => value != null && value !== '' ? (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 0', borderBottom: '1px solid #c9c9cf' }}>
      <span style={{ fontSize: '14px', color: '#4b5563' }}>{label}</span>
      <span style={{ fontSize: '14px', color: '#3f3f46', fontWeight: 500 }}>{String(value)}</span>
    </div>
  ) : null;

  return (
    <div style={{ marginTop: '8px' }}>
      <Row label="Meetings attended" value={entry.checkin_meetings} />
      <Row label="Sponsor contacts" value={entry.checkin_sponsor_contacts} />
      <Row label="Step" value={entry.checkin_step} />
      <Row label="Assigned chore" value={entry.checkin_chore} />
      <Row label="Chore completed" value={entry.checkin_chore_completed === true ? 'Yes ✓' : entry.checkin_chore_completed === false ? 'No ✗' : null} />
      <Row label="Employed" value={entry.checkin_employed === true ? 'Yes' : entry.checkin_employed === false ? 'No' : null} />
      <Row label="Employer" value={entry.checkin_employer} />
      <Row label="Payment plan" value={entry.checkin_payment_plan} />
      {entry.notes && (
        <div style={{ marginTop: '8px' }}>
          <p style={{ fontSize: '13px', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 4px 0' }}>Weekly reflection</p>
          <p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{entry.notes}</p>
        </div>
      )}
    </div>
  );
}

function LatestCheckIn({ clientId }) {
  const [entry, setEntry] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.from('client_timeline')
      .select('*').eq('client_id', clientId).eq('entry_type', 'Weekly Check-In')
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => { setEntry(data); setLoading(false); });
  }, [clientId]);

  if (loading) return <p style={{ color: '#71717a', fontSize: 13 }}>Loading...</p>;
  if (!entry) return <p style={{ color: '#71717a', fontSize: 13 }}>No weekly check-ins yet.</p>;

  const fmtDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const Row = ({ label, value }) => value != null && value !== '' ? (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid #c9c9cf' }}>
      <span style={{ fontSize: 14, color: '#4b5563' }}>{label}</span>
      <span style={{ fontSize: 14, color: '#18181b', fontWeight: 500, textAlign: 'right', maxWidth: '60%' }}>{value}</span>
    </div>
  ) : null;

  return (
    <div>
      <p style={{ fontSize: 12, color: '#b22222', fontWeight: 600, margin: '0 0 12px 0' }}>
        Submitted {fmtDate(entry.created_at)}{entry.author ? ` by ${entry.author}` : ''}
      </p>
      <Row label="Meetings this week" value={entry.checkin_meetings} />
      <Row label="Sponsor contacts" value={entry.checkin_sponsor_contacts} />
      <Row label="Step" value={entry.checkin_step} />
      <Row label="Assigned chore" value={entry.checkin_chore} />
      <Row label="Chore completed" value={entry.checkin_chore_completed === true ? 'Yes ✓' : entry.checkin_chore_completed === false ? 'No ✗' : null} />
      <Row label="Employed" value={entry.checkin_employed === true ? 'Yes' : entry.checkin_employed === false ? 'No' : null} />
      <Row label="Employer" value={entry.checkin_employer} />
      <Row label="Payment plan" value={entry.checkin_payment_plan} />
      {entry.notes && (
        <div style={{ marginTop: 12 }}>
          <p style={{ fontSize: 12, color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 6px 0' }}>Weekly reflection</p>
          <p style={{ fontSize: 14, color: '#52525b', lineHeight: 1.6, margin: 0 }}>{entry.notes}</p>
        </div>
      )}
    </div>
  );
}
function ClientFormsTab({ client }) {
  const [packet, setPacket] = useState(null);
  const [overnights, setOvernights] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showPacketDetails, setShowPacketDetails] = useState(false);

  useEffect(() => {
    Promise.all([
      supabase.from('welcome_packets').select('*').eq('client_id', client.id).maybeSingle(),
      supabase.from('overnight_requests').select('*').eq('client_id', client.id).order('created_at', { ascending: false }),
    ]).then(([wpRes, orRes]) => {
      setPacket(wpRes.data);
      setOvernights(orRes.data || []);
      setLoading(false);
    });
  }, [client.id]);

  const generateWelcomePDF = (p) => {
    const submitted = p.submitted_at ? new Date(p.submitted_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
    const row = (label, value) => `<tr><td style="padding:8px 12px;color:#71717a;font-size:13px;width:55%;border-bottom:1px solid #f0f0f0;vertical-align:top;">${label}</td><td style="padding:8px 12px;font-size:13px;border-bottom:1px solid #f0f0f0;vertical-align:top;font-weight:500;">${value || '—'}</td></tr>`;
    const section = (title) => `<tr><td colspan="2" style="padding:14px 12px 6px;background:#f9f9f9;font-size:12px;font-weight:700;color:#b22222;text-transform:uppercase;letter-spacing:1px;border-bottom:1px solid #c9c9cf;">${title}</td></tr>`;

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>
    <style>body{font-family:Arial,sans-serif;margin:0;padding:0;background:#18181b;}
    .header{background:#ffffff;padding:24px 32px;display:flex;align-items:center;gap:16px;}
    .title{color:#18181b;font-size:20px;font-weight:700;margin:0;}
    .subtitle{color:#b22222;font-size:12px;letter-spacing:2px;text-transform:uppercase;margin:4px 0 0;}
    .red-bar{background:#b22222;height:4px;}
    .content{padding:24px 32px;}
    .meta{color:#4b5563;font-size:12px;margin-bottom:20px;}
    table{width:100%;border-collapse:collapse;border:1px solid #e0e0e0;border-radius:8px;overflow:hidden;}
    </style></head><body>
    <div class="header">
      <div><p class="title">Kingdom Living Iowa — Welcome Packet</p><p class="subtitle">Resident Submission</p></div>
    </div>
    <div class="red-bar"></div>
    <div class="content">
      <p class="meta">Submitted by <strong>${client.full_name}</strong> on ${submitted}</p>
      <table>
        ${section('Basic Information')}
        ${row('Resident Name', client.full_name)}
        ${row('Program', p.program)}
        ${row('Phone', p.phone)}
        ${row('Email', p.email)}
        ${row('Email Consent', p.agree_email_consent)}
        ${row('SMS Consent', p.agree_sms_consent)}
        ${row('Knows House Manager', p.know_house_manager)}
        ${row('Knows Head House Manager', p.know_head_house_manager)}
        ${row('Knows Houseperson', p.know_houseperson)}
        ${row('Assigned Mentor', p.assigned_mentor)}
        ${section('Level 1 Agreements')}
        ${row('Agrees to Employment Requirements', p.agree_employment)}
        ${row('Agrees to Sponsor Requirements', p.agree_sponsor)}
        ${row('Agrees to Meeting Requirements', p.agree_meetings)}
        ${row('Agrees to Sunday Morning Meeting', p.agree_sunday_meeting)}
        ${row('Agrees to Thursday Night Alive', p.agree_thursday_alive)}
        ${row('Agrees to Employment Lab', p.agree_employment_lab)}
        ${row('Commits to Positive Financial Balance', p.agree_financial_balance)}
        ${row('Understands Level Requirements', p.understand_level_requirements)}
        ${section('Program Policies')}
        ${row('Understands Level 4 Live-Out Fee', p.understand_level4_fee)}
        ${row('Agrees to Levels', p.agree_levels)}
        ${row('Agrees to Rules', p.agree_rules)}
        ${row('Understands Services', p.understand_services)}
        ${row('Understands Supplies Policy', p.understand_supplies)}
        ${row('Commits to Graduating', p.commit_graduating)}
        ${row('Understands Fees', p.understand_fees)}
        ${row('Understands Refund Policy', p.understand_refund_policy)}
        ${row('Understands Third Party Payments', p.understand_third_party)}
        ${row('Understands Property Removal', p.understand_property_removal)}
        ${row('Understands Grievances Policy', p.understand_grievances)}
        ${row('Understands Relapse Policy', p.understand_relapse)}
        ${row('Emergency Procedures Reviewed', p.emergency_procedures)}
        ${row('Understands Naloxone Availability', p.understand_naloxone)}
        ${row('Agrees to Social Media Policy', p.agree_social_media)}
        ${row('Understands Neighbor Policy', p.understand_neighbor)}
        ${row('Understands Parking Policy', p.understand_parking)}
        ${row('Understands Mail Policy', p.understand_mail)}
        ${row('Understands Location Verification', p.understand_location_verification)}
        ${row('Understands Payment Processing Fees', p.understand_payment_fees)}
        ${row('Understands AI Policy', p.understand_ai_policy)}
        ${section('Signature')}
        ${row('I Testify That', p.signature_testify)}
        ${row('I Understand That', p.signature_understand)}
        ${row('Submission Date', submitted)}
      </table>
    </div></body></html>`;

    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
    win.onload = () => { win.print(); };
  };

  if (loading) return <div style={{ padding: '20px', color: '#6b7280' }}>Loading...</div>;

  const s = { padding: '0 2px' };
  const labelStyle = { fontSize: '12px', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.5px', margin: '0 0 3px' };
  const valueStyle = { fontSize: '14px', color: '#3f3f46', margin: 0 };

  if (!packet) return (
    <div style={{ padding: '40px 20px', textAlign: 'center' }}>
      <p style={{ color: '#6b7280', fontSize: '15px' }}>No welcome packet submitted yet.</p>
      <p style={{ color: '#71717a', fontSize: '14px' }}>The client can submit this from their portal under the Forms tab.</p>
    </div>
  );

  const Row = ({ label, value }) => (
    <div style={{ padding: '8px 0', borderBottom: '1px solid #cfcfd4' }}>
      <p style={labelStyle}>{label}</p>
      <p style={{ ...valueStyle, color: (value === 'Yes' || value === 'I agree') ? '#16a34a' : (value === 'No' || value === 'I disagree') ? '#dc2626' : '#3f3f46' }}>{value || '—'}</p>
    </div>
  );

  const Section = ({ title }) => (
    <div style={{ padding: '12px 0 4px', marginTop: '8px' }}>
      <p style={{ fontSize: '12px', color: '#b22222', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: '700', margin: 0 }}>{title}</p>
    </div>
  );

  return (
    <div style={s}>
      <div onClick={() => setShowPacketDetails(prev => !prev)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', background: '#ffffff', borderRadius: '10px', border: '1px solid #c9c9cf', cursor: 'pointer', marginBottom: showPacketDetails ? '16px' : '20px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontSize: '22px' }}>📋</span>
          <div>
            <p style={{ color: '#18181b', fontWeight: '600', margin: '0 0 2px' }}>Welcome Packet</p>
            <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>Program agreements & acknowledgements</p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ background: '#dcfce7', color: '#16a34a', fontSize: '13px', fontWeight: '600', padding: '4px 10px', borderRadius: '20px', whiteSpace: 'nowrap' }}>✓ Submitted</span>
          <span style={{ color: '#4b5563', fontSize: '14px' }}>{showPacketDetails ? '▲' : '▼'}</span>
        </div>
      </div>

      {showPacketDetails && (
      <div style={{ marginBottom: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', marginBottom: '12px' }}>
        <button onClick={(e) => { e.stopPropagation(); generateWelcomePDF(packet); }}
          style={{ background: '#dcfce7', border: '1px solid #2a5a2a', color: '#16a34a', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}>
          ⬇ Export PDF
        </button>
      </div>

      <Section title="Basic Information" />
      <Row label="Program" value={packet.program} />
      <Row label="Phone" value={packet.phone} />
      <Row label="Email" value={packet.email} />
      <Row label="Email Consent" value={packet.agree_email_consent} />
      <Row label="SMS Consent" value={packet.agree_sms_consent} />
      <Row label="Knows House Manager" value={packet.know_house_manager} />
      <Row label="Knows Head House Manager" value={packet.know_head_house_manager} />
      <Row label="Knows Houseperson" value={packet.know_houseperson} />
      <Row label="Assigned Mentor" value={packet.assigned_mentor} />

      <Section title="Level 1 Agreements" />
      <Row label="Employment Requirements" value={packet.agree_employment} />
      <Row label="Sponsor Requirements" value={packet.agree_sponsor} />
      <Row label="Meeting Requirements" value={packet.agree_meetings} />
      <Row label="Sunday Morning Meeting" value={packet.agree_sunday_meeting} />
      <Row label="Thursday Night Alive" value={packet.agree_thursday_alive} />
      <Row label="Employment Lab" value={packet.agree_employment_lab} />
      <Row label="Financial Balance Commitment" value={packet.agree_financial_balance} />
      <Row label="Understands Level Requirements" value={packet.understand_level_requirements} />

      <Section title="Program Policies" />
      <Row label="Understands Level 4 Live-Out Fee" value={packet.understand_level4_fee} />
      <Row label="Agrees to Levels" value={packet.agree_levels} />
      <Row label="Agrees to Rules" value={packet.agree_rules} />
      <Row label="Understands Services" value={packet.understand_services} />
      <Row label="Understands Supplies Policy" value={packet.understand_supplies} />
      <Row label="Commits to Graduating" value={packet.commit_graduating} />
      <Row label="Understands Fees" value={packet.understand_fees} />
      <Row label="Understands Refund Policy" value={packet.understand_refund_policy} />
      <Row label="Understands Third Party Payments" value={packet.understand_third_party} />
      <Row label="Property Removal Policy" value={packet.understand_property_removal} />
      <Row label="Grievances Policy" value={packet.understand_grievances} />
      <Row label="Relapse Policy" value={packet.understand_relapse} />
      <Row label="Emergency Procedures Reviewed" value={packet.emergency_procedures} />
      <Row label="Naloxone Availability" value={packet.understand_naloxone} />
      <Row label="Social Media Policy" value={packet.agree_social_media} />
      <Row label="Neighbor Policy" value={packet.understand_neighbor} />
      <Row label="Parking Policy" value={packet.understand_parking} />
      <Row label="Mail Policy" value={packet.understand_mail} />
      <Row label="Location Verification" value={packet.understand_location_verification} />
      <Row label="Payment Processing Fees" value={packet.understand_payment_fees} />
      <Row label="AI & Recording Policy" value={packet.understand_ai_policy} />

      <Section title="Signature" />
      <Row label="I Testify That" value={packet.signature_testify} />
      <Row label="I Understand That" value={packet.signature_understand} />
      </div>
      )}

      {overnights.length > 0 && (
        <div style={{ marginTop: '24px' }}>
          <div style={{ padding: '12px 0 8px', borderTop: '1px solid #cfcfd4' }}>
            <p style={{ fontSize: '12px', color: '#b22222', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: '700', margin: 0 }}>Overnight Pass Requests</p>
          </div>
          {overnights.map(req => {
            const sc = req.status === 'approved' ? { bg: '#14532d', color: '#16a34a' } : req.status === 'denied' ? { bg: '#fee2e2', color: '#dc2626' } : { bg: '#ffedd5', color: '#c2410c' };
            const fmt = (d) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
            return (
              <div key={req.id} style={{ padding: '10px 0', borderBottom: '1px solid #ffffff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0, fontWeight: '500' }}>
                    {fmt(req.departure_datetime)} → {fmt(req.return_datetime)}
                  </p>
                  <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '12px', fontWeight: '600', background: sc.bg, color: sc.color, textTransform: 'capitalize' }}>{req.status}</span>
                </div>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: '0 0 2px' }}>📍 {req.location || '—'} · 👤 {req.who_seeing || '—'}</p>
                <p style={{ color: '#6b7280', fontSize: '13px', margin: 0 }}>Reason: {req.reason || '—'}</p>
                {req.review_notes && <p style={{ color: '#52525b', fontSize: '13px', margin: '4px 0 0', fontStyle: 'italic' }}>Note: {req.review_notes}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MedicationsTab({ client, setSelected, setClients }) {
  const parseMeds = (raw) => { try { return raw ? JSON.parse(raw) : []; } catch { return []; } };
  const [meds, setMeds] = useState(parseMeds(client.medication_details));
  const [modalState, setModalState] = useState(null);
  const [saving, setSaving] = useState(false);

  const persist = async (newMeds) => {
    setSaving(true);
    const filtered = newMeds.filter(m => m.name.trim());
    const value = JSON.stringify(filtered);
    const { error } = await supabase.from('clients').update({ medication_details: value }).eq('id', client.id);
    setSaving(false);
    if (error) { alert('Error saving: ' + error.message); return false; }
    setMeds(filtered);
    setSelected(prev => ({ ...prev, medication_details: value }));
    setClients(prev => prev.map(c => c.id === client.id ? { ...c, medication_details: value } : c));
    return true;
  };

  const openAddModal = () => setModalState({ index: null, form: { name: '', dosage: '', intake: '', notes: '' } });
  const openEditModal = (i) => setModalState({ index: i, form: { ...meds[i] } });
  const closeModal = () => setModalState(null);

  const saveModal = async () => {
    if (!modalState.form.name.trim()) { alert('Medication name is required.'); return; }
    let newMeds;
    if (modalState.index === null) {
      newMeds = [...meds, modalState.form];
    } else {
      newMeds = meds.map((m, idx) => idx === modalState.index ? modalState.form : m);
    }
    const ok = await persist(newMeds);
    if (ok) closeModal();
  };

  const removeMed = async (i) => {
    if (!window.confirm('Remove this medication?')) return;
    const newMeds = meds.filter((_, idx) => idx !== i);
    await persist(newMeds);
  };

  return (
    <Card title="Medications" full action={
      <button onClick={openAddModal} style={{ background: '#fee2e2', border: '1px solid #b22222', color: '#b22222', padding: '5px 12px', borderRadius: '6px', fontSize: '13px', fontWeight: '600', cursor: 'pointer' }}>+ Add</button>
    }>
      {meds.length === 0 && <p style={{ color: '#4b5563', fontSize: '14px' }}>No medications added yet.</p>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {meds.map((med, i) => (
          <div key={i} style={{ background: '#ffffff', borderRadius: '8px', padding: '12px 14px', border: '1px solid #c9c9cf', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
            <div style={{ flex: 1 }}>
              <p style={{ color: '#18181b', fontSize: '14px', fontWeight: '600', margin: '0 0 6px 0' }}>{med.name}</p>
              <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                {med.dosage && <span style={{ fontSize: '13px', color: '#52525b' }}>Dosage: {med.dosage}</span>}
                {med.intake && <span style={{ fontSize: '13px', color: '#52525b' }}>Frequency: {med.intake}x/day</span>}
              </div>
              {med.notes && <p style={{ fontSize: '13px', color: '#4b5563', margin: '6px 0 0 0' }}>{med.notes}</p>}
            </div>
            <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
              <button onClick={() => openEditModal(i)} style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '4px 10px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer' }}>Edit</button>
              <button onClick={() => removeMed(i)} style={{ background: 'transparent', border: '1px solid #fee2e2', color: '#dc2626', padding: '4px 10px', borderRadius: '6px', fontSize: '13px', cursor: 'pointer' }}>Delete</button>
            </div>
          </div>
        ))}
      </div>

      {modalState && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000 }}
          onClick={closeModal}>
          <div style={{ background: '#ffffff', borderRadius: '16px', border: '1px solid #c9c9cf', width: '100%', maxWidth: '420px', padding: '24px' }}
            onClick={e => e.stopPropagation()}>
            <h3 style={{ color: '#18181b', margin: '0 0 18px 0', fontSize: '16px' }}>{modalState.index === null ? 'Add Medication' : 'Edit Medication'}</h3>
            {[
              { label: 'Medication Name *', field: 'name' },
              { label: 'Dosage (e.g. 10mg)', field: 'dosage' },
              { label: 'Times per day', field: 'intake' },
              { label: 'Notes', field: 'notes' },
            ].map(({ label, field }) => (
              <div key={field} style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '12px', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: '5px' }}>{label}</label>
                <input value={modalState.form[field] || ''}
                  onChange={e => setModalState(prev => ({ ...prev, form: { ...prev.form, [field]: e.target.value } }))}
                  style={{ width: '100%', background: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '9px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' }} />
              </div>
            ))}
            <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
              <button onClick={closeModal} style={{ flex: 1, padding: '10px', background: 'transparent', border: '1px solid #b8b8bf', borderRadius: '8px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>Cancel</button>
              <button onClick={saveModal} disabled={saving} style={{ flex: 1, padding: '10px', background: '#fee2e2', border: '1px solid #b22222', borderRadius: '8px', color: '#b22222', fontSize: '14px', fontWeight: '600', cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.6 : 1 }}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
function StayPhotos({ clientId, stayId }) {
  const [photos, setPhotos] = useState([]);
  useEffect(() => {
    if (!clientId || !stayId) return;
    supabase.storage.from('discharge-photos').list(`discharge/${clientId}/${stayId}`)
      .then(({ data }) => {
        if (data?.length) {
          setPhotos(data.map(f => supabase.storage.from('discharge-photos').getPublicUrl(`discharge/${clientId}/${stayId}/${f.name}`).data.publicUrl));
        }
      });
  }, [clientId, stayId]);
  if (!photos.length) return null;
  return (
    <div style={{ gridColumn: 'span 2', marginTop: '8px' }}>
      <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 8px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Discharge Photos</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        {photos.map((url, i) => (
          <img key={i} src={url} alt="" onClick={() => window.open(url, '_blank')}
            style={{ width: '100px', height: '80px', objectFit: 'cover', borderRadius: '6px', border: '1px solid #c9c9cf', cursor: 'pointer' }} />
        ))}
      </div>
    </div>
  );
}
function Clients({ pendingClientId, onClientOpened, onBackToHouses }) {
  const { hasFullAccess, isHouseManagerRole, assignedHouseIds, user, isAdmin, fullName } = useUser();

  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [viewMode, setViewMode] = useState('operational');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const [selected, setSelected] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [showMoreTabs, setShowMoreTabs] = useState(false);
  const moreTabRef = useRef(null);
  const [statusModal, setStatusModal] = useState(null);
  const [confirmingStatus, setConfirmingStatus] = useState(false);
  const [moveHouseModal, setMoveHouseModal] = useState(null);
  const [statusForm, setStatusForm] = useState({
    list_type: 'DOC Men', move_in_date: '', discharge_reason: '', discharge_notes: '',
    discharge_date: '', house_id: '', successful_discharge: '', graduate: false,
  });

  const [houses, setHouses] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [lightboxUrl, setLightboxUrl] = useState(null);
  const [timelineTotal, setTimelineTotal] = useState(0);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineLoadingMore, setTimelineLoadingMore] = useState(false);
  const [stays, setStays] = useState([]);
  const [staysLoading, setStaysLoading] = useState(false);
  const [expandedStay, setExpandedStay] = useState(null);
  const [stayHistory, setStayHistory] = useState({});
  const [stayHistoryLoading, setStayHistoryLoading] = useState({});
  const [stayDetailModal, setStayDetailModal] = useState(null);
  const [latestCheckIn, setLatestCheckIn] = useState(null);
  const [clientBalance, setClientBalance] = useState(null);

  const [uaRecords, setUaRecords] = useState([]);
  const [meetingRecords, setMeetingRecords] = useState([]);
  const [choreRecords, setChoreRecords] = useState([]);

  const [locationLabels, setLocationLabels] = useState({});
  const [meetingSessions, setMeetingSessions] = useState({}); // timeline_entry_id -> computed tracking summary
  const [showAddEntry, setShowAddEntry] = useState(false);
  const [showTimelinePDFModal, setShowTimelinePDFModal] = useState(false);
  const [pdfRange, setPdfRange] = useState({ startDate: '', endDate: '', eventType: 'All' });
  const [entryType, setEntryType] = useState('General Note');
  const [entryForm, setEntryForm] = useState({
    author: fullName || user?.email || '', notes: '', severity: 'Low', meeting_name: '', chore_name: '',
    chore_status: 'Completed', mood_value: '5', ua_result: 'Negative',
    checkin_status: 'Here', latitude: '', longitude: '', pinDropped: false,
    reflection_mood: '5', reflection_challenge: '', reflection_win: '', reflection_goals: '', wci_step: '',
  });
  const [editingField, setEditingField] = useState(null);
  const [editingName, setEditingName] = useState(null); // { first, last } — first/last are separate fields on the application, so they're edited separately here too
  const [expandedWeeks, setExpandedWeeks] = useState({});

  const debounceTimer = useRef(null);

  useEffect(() => {
    const handleClick = (e) => { if (moreTabRef.current && !moreTabRef.current.contains(e.target)) setShowMoreTabs(false); };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => { setDebouncedSearch(search.trim()); setCurrentPage(1); }, 300);
    return () => clearTimeout(debounceTimer.current);
  }, [search]);

    useEffect(() => { setCurrentPage(1); }, [statusFilter, viewMode]);

  useEffect(() => {
    if (isHouseManagerRole) setStatusFilter('Active');
  }, [isHouseManagerRole]);

  useEffect(() => {
    if (!selected?.id) return;
    const channel = supabase.channel(`client_timeline_${selected.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'client_timeline', filter: `client_id=eq.${selected.id}` },
        (payload) => {
          setTimeline(prev => prev.some(e => e.id === payload.new.id) ? prev : [payload.new, ...prev]);
          setTimelineTotal(prev => prev + 1);
          if (['UA', 'Meeting'].includes(payload.new.entry_type)) {
            fetchFullHistory(selected.id);
          }
        })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pendingClientId) return;
    supabase.from('clients').select('*, houses(name, house_manager)').eq('id', pendingClientId).single()
      .then(({ data }) => {
        if (data) {
          const enriched = { ...data, house_name: data.houses?.name || null, house_manager: data.houses?.house_manager || null };
          openProfile(enriched);
          if (onClientOpened) onClientOpened();
        }
      });
  }, [pendingClientId]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyClientFilters = useCallback((query) => {
    if (debouncedSearch) query = query.ilike('full_name', `%${debouncedSearch}%`);
    if (statusFilter !== 'All') {
      query = query.eq('status', statusFilter);
    } else if (viewMode === 'operational') {
      query = query.in('status', ['Accepted', 'Waiting List', 'Pending', 'Active']);
    } else {
      query = query.in('status', ['Archived', 'Discharged']);
    }
    // Note: fetchClients already returns an empty result before ever
    // calling this when a house manager has zero assigned houses, so this
    // only needs to handle the "has some houses" case.
    if (isHouseManagerRole && assignedHouseIds.length > 0) {
      query = query.in('house_id', assignedHouseIds);
      query = query.in('status', ['Active', 'Pending']);
    }
    return query;
  }, [debouncedSearch, statusFilter, viewMode, isHouseManagerRole, assignedHouseIds]);

  const fetchClients = useCallback(async (force = false) => {
    const cacheKey = `clients_${viewMode}_${statusFilter}_${debouncedSearch}_${currentPage}`;
    if (!force) {
      const cached = getCached(cacheKey);
      if (cached) { setClients(cached.clients); setTotalCount(cached.total); setLoading(false); return; }
    }
    setLoading(true);
    try {
      if (isHouseManagerRole && assignedHouseIds.length === 0) { setClients([]); setTotalCount(0); setLoading(false); return; }
      const from = (currentPage - 1) * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      let countQuery = supabase.from('clients').select('id', { count: 'exact', head: true });
      countQuery = applyClientFilters(countQuery);
      const { count, error: countError } = await countQuery;
      if (countError) { console.error(countError); setClients([]); setTotalCount(0); return; }
      setTotalCount(count || 0);
      let dataQuery = supabase.from('clients').select('*, houses(name, house_manager)').order('created_at', { ascending: false }).range(from, to);
      dataQuery = applyClientFilters(dataQuery);
      const { data, error: dataError } = await dataQuery;
      if (dataError) { console.error(dataError); setClients([]); return; }
      const mapped = (data || []).map(c => ({ ...c, house_name: c.houses?.name || null, house_manager: c.houses?.house_manager || null }));
      setClients(mapped);
      setCached(cacheKey, { clients: mapped, total: count || 0 });
    } catch (err) { console.error(err); setClients([]); setTotalCount(0); }
    finally { setLoading(false); }
  }, [currentPage, isHouseManagerRole, assignedHouseIds, applyClientFilters, statusFilter, viewMode, debouncedSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { fetchClients(); }, [fetchClients]);

  const fetchHouses = useCallback(async () => {
    const { data } = await supabase.from('houses').select('id, name, type').order('name');
    setHouses(data || []);
  }, []);

  // NOTE: user_profiles is the STAFF table. Resident/client portal accounts live
  // on clients.auth_user_id instead, so looking a client up in user_profiles by
  // email always comes back empty and these used to silently no-op — meaning a
  // discharged client was never actually removed from their house chat. Pass the
  // client's own auth_user_id (already present on the client record since it's
  // fetched with select('*')) instead of doing a lookup.
  // .maybeSingle() errors out (and silently returns no data, since callers
  // here never checked .error) if more than one conversations row happens
  // to exist for a house — a leftover from any past house-seeding hiccup
  // would make a "remove from old house chat" call quietly no-op while an
  // "add to new house chat" call (a clean single-row match) still succeeds.
  // That looks exactly like "added to the new house chat, never removed
  // from the old one." This looks up the most recent matching conversation
  // instead, so a duplicate row can't silently break the lookup, and logs
  // if something still goes wrong so it's visible instead of silent.
  const findHouseConversationId = async (houseId) => {
    if (!houseId) return null;
    const { data, error } = await supabase.from('conversations').select('id').eq('house_id', houseId).order('created_at', { ascending: false }).limit(1);
    if (error) { console.error('[houseChat] conversation lookup error:', error); return null; }
    return data?.[0]?.id || null;
  };

  const addClientToHouseChat = async (clientId, houseId, authUserId) => {
    if (!houseId || !authUserId) return;
    const convId = await findHouseConversationId(houseId);
    if (!convId) return;
    const { error } = await supabase.from('conversation_members').upsert({
      conversation_id: convId, user_id: authUserId, last_read_at: new Date().toISOString(),
    }, { onConflict: 'conversation_id,user_id' });
    if (error) console.error('[houseChat] add member error:', error);
  };

  const removeClientFromHouseChat = async (authUserId, houseId) => {
    if (!houseId || !authUserId) return;
    const convId = await findHouseConversationId(houseId);
    if (!convId) return;
    const { error } = await supabase.from('conversation_members').delete().eq('conversation_id', convId).eq('user_id', authUserId);
    if (error) console.error('[houseChat] remove member error:', error);
  };

  useEffect(() => { fetchHouses(); }, [fetchHouses]);

  const fetchTimeline = async (clientId, append = false) => {
    if (append) setTimelineLoadingMore(true);
    else setTimelineLoading(true);
    try {
      if (!append) {
        const { count } = await supabase.from('client_timeline').select('id', { count: 'exact', head: true }).eq('client_id', clientId);
        setTimelineTotal(count || 0);
      }
      const from = append ? timeline.length : 0;
      const to = from + TIMELINE_PAGE_SIZE - 1;
      const { data, error } = await supabase.from('client_timeline').select('*').eq('client_id', clientId).order('created_at', { ascending: false }).range(from, to);
      if (error) { console.error(error); return; }
      const entries = data || [];
      if (append) { setTimeline(prev => [...prev, ...entries]); }
      else {
        setTimeline(entries);
        setLocationLabels({});
        const thisWeekKey = getWeekStart(new Date()).toISOString();
        setExpandedWeeks({ [thisWeekKey]: true });
      }
      entries.forEach(async entry => {
        if (entry.latitude && entry.longitude) {
          const address = await reverseGeocode(entry.latitude, entry.longitude);
          if (address) setLocationLabels(prev => ({ ...prev, [entry.id]: address }));
        }
      });

      // Pull in any location-tracking sessions tied to this page's Meeting
      // entries (one batched query for the sessions, one for their pings,
      // rather than a query per entry) and reduce each into the numbers the
      // Meeting card needs.
      const meetingEntryIds = entries.filter(e => e.entry_type === 'Meeting').map(e => e.id);
      if (meetingEntryIds.length > 0) {
        const { data: sessions } = await supabase.from('location_sessions').select('*').in('timeline_entry_id', meetingEntryIds);
        if (sessions && sessions.length > 0) {
          const sessionIds = sessions.map(s => s.id);
          const { data: pings } = await supabase.from('location_pings').select('*').in('session_id', sessionIds).order('recorded_at', { ascending: true });
          const byEntry = {};
          sessions.forEach(s => {
            const sessionPings = (pings || []).filter(p => p.session_id === s.id);
            byEntry[s.timeline_entry_id] = computeMeetingStats(s, sessionPings);
          });
          setMeetingSessions(prev => (append ? { ...prev, ...byEntry } : byEntry));
        } else if (!append) {
          setMeetingSessions({});
        }
      } else if (!append) {
        setMeetingSessions({});
      }
    } catch (err) { console.error(err); }
    finally { setTimelineLoading(false); setTimelineLoadingMore(false); }
  };

  const fetchLatestReflection = async (clientId) => {
    const { data } = await supabase
      .from('client_timeline')
      .select('reflection_data')
      .eq('client_id', clientId)
      .eq('entry_type', 'Weekly Reflection')
      .not('reflection_data', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data?.reflection_data) {
      // reflection data loaded but no longer displayed
    } else {
      // no reflection data
    }
  };

  const fetchFullHistory = async (clientId) => {
    const { data } = await supabase.from('client_timeline').select('*').eq('client_id', clientId).in('entry_type', ['UA', 'Meeting']).order('created_at', { ascending: false });
    const all = data || [];
    setUaRecords(all.filter(e => e.entry_type === 'UA'));
    setMeetingRecords(all.filter(e => e.entry_type === 'Meeting'));
    fetchChoreHistory(clientId);
  };

  const fetchChoreHistory = async (clientId) => {
    const { data: assignData } = await supabase.from('chore_assignments')
      .select('*, chores(name)')
      .eq('client_id', clientId)
      .order('period_start', { ascending: false })
      .limit(30);
    const assignments = assignData || [];
    let completions = [];
    if (assignments.length > 0) {
      const { data: compData } = await supabase.from('chore_completions')
        .select('assignment_id, completed_date')
        .in('assignment_id', assignments.map(a => a.id));
      completions = compData || [];
    }
    setChoreRecords(assignments.map(a => ({
      ...a,
      chore_name: a.chores?.name || 'Chore',
      completed_dates: completions.filter(c => c.assignment_id === a.id).map(c => c.completed_date),
    })));
  };

  const fetchStays = async (clientId) => {
    setStaysLoading(true);
    const { data } = await supabase.from('client_stays').select('*').eq('client_id', clientId).order('discharge_date', { ascending: false });
    setStays(data || []);
    setStaysLoading(false);
  };

  const fetchClientBalance = async (clientId) => {
    const [{ data: chargesData }, { data: paymentsData }] = await Promise.all([
      supabase.from('charges').select('amount').eq('client_id', clientId),
      supabase.from('payments').select('amount').eq('client_id', clientId),
    ]);
    const totalCharged = (chargesData || []).reduce((s, c) => s + parseFloat(c.amount || 0), 0);
    const totalPaid = (paymentsData || []).reduce((s, p) => s + parseFloat(p.amount || 0), 0);
    setClientBalance(totalCharged - totalPaid);
  };

  const toggleWeek = (key) => setExpandedWeeks(prev => ({ ...prev, [key]: !prev[key] }));

  const totalPages = Math.ceil(totalCount / PAGE_SIZE);
  const hasMoreTimeline = timeline.length < timelineTotal;

    const statusFilters = hasFullAccess
    ? viewMode === 'operational' ? ['All', 'Accepted', 'Waiting List', 'Pending', 'Active'] : ['All', 'Archived', 'Discharged']
    : ['Active'];

  const statusColor = (s) => {
    if (s === 'Applied') return { bg: '#dcfce7', color: '#16a34a' };
    if (s === 'Accepted') return { bg: '#dbeafe', color: '#2563eb' };
    if (s === 'Waiting List') return { bg: '#ffedd5', color: '#c2410c' };
    if (s === 'Pending') return { bg: '#ffedd5', color: '#ca8a04' };
    if (s === 'Active') return { bg: '#f3e8ff', color: '#9333ea' };
    if (s === 'Discharged') return { bg: '#fee2e2', color: '#dc2626' };
    if (s === 'Denied') return { bg: '#c9c9cf', color: '#52525b' };
    return { bg: '#c9c9cf', color: '#52525b' };
  };

  const uaResultColor = (result) => {
    if (result === 'Negative') return { bg: '#dcfce7', color: '#16a34a' };
    if (result === 'Positive') return { bg: '#fee2e2', color: '#dc2626' };
    if (result === 'Inconclusive') return { bg: '#ffedd5', color: '#c2410c' };
    if (result === 'Refused') return { bg: '#c9c9cf', color: '#52525b' };
    return { bg: '#c9c9cf', color: '#52525b' };
  };

  const entryColor = (type) => {
    if (type === 'House Check-In') return '#7f77dd';
    if (type === 'Batch UA') return '#0d9488';
    if (type === 'Crisis') return '#e24b4a';
    if (type === 'Infraction') return '#dc2626';
    if (type === 'Event Attendance') return '#2563eb';
    if (type === 'Meeting') return '#2563eb';
    if (type === 'Mood Check-In') return '#ba7517';
    if (type === 'Check-In') return '#9333ea';
    if (type === 'UA') return '#db2777';
    if (type === 'General Note') return '#b45309';
    if (type === 'Chores') return '#0d9488';
    if (type === 'Weekly Reflection') return '#7c3aed';
    return '#52525b';
  };
  const generateTimelinePDF = async (client, startDate, endDate, eventType, logoSrc) => {
    let query = supabase.from('client_timeline').select('*').eq('client_id', client.id).order('created_at', { ascending: false });
    if (startDate) query = query.gte('created_at', new Date(startDate + 'T00:00:00').toISOString());
    if (endDate) query = query.lte('created_at', new Date(endDate + 'T23:59:59').toISOString());
    if (eventType && eventType !== 'All') query = query.eq('entry_type', eventType);
    const { data: entries } = await query;
    if (!entries?.length) { alert('No entries found for the selected range.'); return; }

    const typeColors = {
      'Crisis': '#dc2626', 'Infraction': '#dc2626', 'UA': '#db2777',
      'Meeting': '#2563eb', 'Mood Check-In': '#ba7517', 'Check-In': '#9333ea',
      'General Note': '#b45309', 'Chores': '#0d9488', 'Weekly Check-In': '#7c3aed',
      'Weekly Reflection': '#7c3aed', 'House Check-In': '#7f77dd', 'Batch UA': '#0d9488',
      'Event Attendance': '#2563eb',
    };

    const logoHtml = logoSrc ? `<img src="${logoSrc}" style="width:70px;height:70px;object-fit:contain;" />` : `<div style="width:70px;height:70px;border:2px solid #8b1c1c;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:bold;color:#8b1c1c;">KL</div>`;
    const generatedDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

    const fmt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const rangeLabel = startDate && endDate ? `${new Date(startDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} – ${new Date(endDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
      : startDate ? `From ${new Date(startDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
      : endDate ? `Until ${new Date(endDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
      : 'All Time';

    const rows = entries.map(e => {
      const color = typeColors[e.entry_type] || '#6b7280';
      let detail = '';
      if (e.ua_result) detail = `Result: ${e.ua_result}`;
      else if (e.severity) detail = `Severity: ${e.severity}`;
      else if (e.mood_value) detail = `Mood: ${e.mood_value}/10`;
      else if (e.meeting_name) detail = e.meeting_name;
      const notes = e.notes ? `<div style="color:#71717a;font-size:13px;margin-top:4px;line-height:1.5;">${e.notes}</div>` : '';
      const author = e.author ? `<div style="color:#6b7280;font-size:12px;margin-top:4px;">By ${e.author}</div>` : '';
      return `<tr>
        <td style="padding:10px 12px;border-bottom:1px solid #c9c9cf;vertical-align:top;white-space:nowrap;color:#71717a;font-size:13px;">${fmt(e.created_at)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #c9c9cf;vertical-align:top;">
          <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${color};margin-right:6px;vertical-align:middle;"></span>
          <strong style="font-size:13px;color:#18181b;">${e.entry_type}</strong>
          ${detail ? `<span style="color:#71717a;font-size:12px;margin-left:6px;">${detail}</span>` : ''}
          ${notes}${author}
        </td>
      </tr>`;
    }).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
    <title>Timeline – ${client.full_name}</title>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: Arial, sans-serif; color: #18181b; background: #ffffff; padding: 40px; max-width: 800px; margin: 0 auto; }
      .header { display: flex; align-items: center; gap: 20px; margin-bottom: 8px; }
      .org-name { font-size: 24px; font-weight: 700; }
      .org-sub { font-size: 13px; color: #6b7280; margin-top: 2px; }
      .divider { height: 3px; background: #b22222; margin: 14px 0; }
      .report-title { font-size: 20px; font-weight: 700; color: #b22222; margin-bottom: 4px; }
      .report-sub { font-size: 13px; color: #6b7280; margin-bottom: 20px; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; }
      th { background: #f4f4f6; color: #18181b; padding: 10px 12px; text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; }
      tr:hover td { background: #fafafa; }
      .print-btn { position: fixed; top: 16px; right: 16px; padding: 10px 20px; background: #8b1c1c; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
      @media print { .print-btn { display: none; } body { padding: 20px; } }
    </style></head><body>
    <button class="print-btn" onclick="window.print()">⬇ Print / Save PDF</button>
    <div class="header">${logoHtml}<div><div class="org-name">KINGDOM LIVING IOWA</div><div class="org-sub">Non-Profit Recovery Community</div></div></div>
    <div class="divider"></div>
    <div class="report-title">Client Timeline</div>
    <div class="report-sub">${client.full_name} &nbsp;·&nbsp; ${rangeLabel}${eventType !== 'All' ? ` · ${eventType}` : ''} &nbsp;·&nbsp; ${entries.length} entries &nbsp;·&nbsp; Generated ${generatedDate}</div>
    <table>
      <thead><tr><th style="width:180px;">Date</th><th>Entry</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="margin-top:32px;text-align:center;color:#52525b;font-size:12px;">Kingdom Living Iowa · Non-Profit Recovery Community<br>Generated ${generatedDate}</div>
    </body></html>`;

    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
  };

  const loadStayHistory = async (stay, client) => {
    const stayId = stay.id;
    if (stayHistory[stayId]) return stayHistory[stayId];
    setStayHistoryLoading(p => ({ ...p, [stayId]: true }));
    const start = stay.start_date;
    const end = stay.discharge_date || new Date().toISOString().slice(0, 10);

    const [timelineRes, overnightRes, welcomeRes, checkinRes, chargesRes, paymentsRes] = await Promise.all([
      supabase.from('client_timeline').select('*').eq('client_id', client.id)
        .gte('created_at', start + 'T00:00:00').lte('created_at', end + 'T23:59:59')
        .order('created_at', { ascending: false }),
      supabase.from('overnight_requests').select('*').eq('client_id', client.id)
        .gte('created_at', start + 'T00:00:00').lte('created_at', end + 'T23:59:59')
        .order('created_at', { ascending: false }),
      // No date-range filter here — welcome_packets doesn't have a created_at
      // column the server will accept that filter on (confirmed via a 400
      // "Bad Request" in the console), and a client only ever submits one
      // packet anyway, so client_id alone is enough — same pattern already
      // used successfully elsewhere in this file for this same table.
      supabase.from('welcome_packets').select('*').eq('client_id', client.id)
        .maybeSingle(),
      supabase.from('client_timeline').select('*').eq('client_id', client.id)
        .eq('entry_type', 'Weekly Check-In')
        .gte('created_at', start + 'T00:00:00').lte('created_at', end + 'T23:59:59')
        .order('created_at', { ascending: false }),
      // A charge belongs to this stay if EITHER its due_date falls in the
      // window (the date staff deliberately assign it to — including
      // backdated/corrected entries and imported historical records, where
      // due_date is the only date that reflects reality) OR its created_at
      // does (for a charge logged in real time with a due_date that lands
      // outside the stay, e.g. a weekly fee due the Sunday after discharge).
      // Matching on only one of these was dropping real charges either way.
      supabase.from('charges').select('*').eq('client_id', client.id)
        .or(`and(due_date.gte.${start},due_date.lte.${end}),and(created_at.gte.${start}T00:00:00,created_at.lte.${end}T23:59:59)`)
        .order('due_date', { ascending: false }),
      // Same fix for payments: match on payment_date OR created_at, for the
      // same reasons as charges above.
      supabase.from('payments').select('*').eq('client_id', client.id)
        .or(`and(payment_date.gte.${start},payment_date.lte.${end}),and(created_at.gte.${start}T00:00:00,created_at.lte.${end}T23:59:59)`)
        .order('payment_date', { ascending: false }),
    ]);

    // Temporary diagnostics: these queries used to silently swallow errors
    // (data || []), so a bad column name would just show up as "no results"
    // with no clue why. Log anything that comes back as an error so we can
    // see it in the browser console instead of guessing.
    if (timelineRes.error) console.error('[StayHistory] timeline error:', timelineRes.error);
    if (overnightRes.error) console.error('[StayHistory] overnight error:', overnightRes.error);
    if (welcomeRes.error) console.error('[StayHistory] welcomePacket error:', welcomeRes.error);
    if (checkinRes.error) console.error('[StayHistory] checkins error:', checkinRes.error);
    if (chargesRes.error) console.error('[StayHistory] charges error:', chargesRes.error);
    if (paymentsRes.error) console.error('[StayHistory] payments error:', paymentsRes.error);

    const result = {
      timeline: (timelineRes.data || []).filter(e => e.entry_type !== 'Weekly Check-In'),
      overnights: overnightRes.data || [],
      welcomePacket: welcomeRes.data || null,
      checkIns: checkinRes.data || [],
      charges: chargesRes.data || [],
      payments: paymentsRes.data || [],
    };
    setStayHistory(p => ({ ...p, [stayId]: result }));
    setStayHistoryLoading(p => ({ ...p, [stayId]: false }));
    return result;
  };

  const initials = (name) => name ? name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : '??';
  const formatDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const formatDateShort = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const formatDateFull = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '—';

  const deleteClient = async (client) => {
    if (!window.confirm(`Permanently delete ${client.full_name}? This cannot be undone.`)) return;
    const { error } = await supabase.from('clients').delete().eq('id', client.id);
    if (error) { alert('Error deleting client: ' + error.message); return; }
    setSelected(null);
    fetchClients(true);
  };

  const openStatusModal = (client, newStatus) => {
    setStatusModal({ client, newStatus });
    setStatusForm({ list_type: 'DOC Men', move_in_date: '', discharge_reason: '', discharge_notes: '', discharge_date: '', house_id: client.house_id || '', successful_discharge: '', graduate: false, ready_date: '', discharge_type: '', ua_at_discharge: '', two_week_notice: '', early_admission: false, not_allowed_back: false, needs_review_before_readmit: false, discharge_photos: [] });
  };
  const confirmStatusChange = async () => {
    if (confirmingStatus) return;
    setConfirmingStatus(true);
    const { client, newStatus } = statusModal;
    const updates = { status: newStatus };

    if (client.status === 'Waiting List' && newStatus !== 'Waiting List') {
      await supabase.from('waiting_list')
        .update({ status: 'removed' })
        .eq('client_id', client.id)
        .eq('status', 'waiting');
    }

    if (newStatus === 'Waiting List') {
      const { error: wlError } = await supabase.from('waiting_list').insert([{
        full_name: client.full_name, email: client.email || null, phone: client.phone || null,
        list_type: statusForm.list_type, position: 999, status: 'waiting',
        ready_date: statusForm.ready_date || null,
        application_id: client.application_id || null,
        client_id: client.id,
      }]);
      if (wlError) { alert('Error adding to waiting list: ' + wlError.message); return; }
    }

    if (newStatus === 'Pending') {
      if (!statusForm.house_id) { alert('Please select a house.'); return; }
      updates.house_id = statusForm.house_id;
      updates.expected_move_in_date = statusForm.expected_move_in_date || null;
      const { data: houseData } = await supabase.from('houses').select('occupied_beds').eq('id', statusForm.house_id).single();
      if (houseData) await supabase.from('houses').update({ occupied_beds: (houseData.occupied_beds || 0) + 1 }).eq('id', statusForm.house_id);
    }

    if (newStatus === 'Active') {
      updates.start_date = statusForm.move_in_date || null;
      updates.level = 1;
      updates.early_admission = statusForm.early_admission || false;
      if (statusForm.room_type) updates.room_type = statusForm.room_type;
      const activeHouseId = statusForm.house_id || client.house_id;
      if (client.house_id && activeHouseId && client.house_id !== activeHouseId && client.auth_user_id) {
        await removeClientFromHouseChat(client.auth_user_id, client.house_id);
      }
      if (activeHouseId && client.auth_user_id) {
        await addClientToHouseChat(client.id, activeHouseId, client.auth_user_id);
      }
      updates.expected_move_in_date = null;
      const houseId = statusForm.house_id || client.house_id;
      if (houseId) {
        updates.house_id = houseId;
        if (houseId !== client.house_id || client.status !== 'Pending') {
          const { data: houseData } = await supabase.from('houses').select('occupied_beds').eq('id', houseId).single();
          if (houseData) await supabase.from('houses').update({ occupied_beds: (houseData.occupied_beds || 0) + 1 }).eq('id', houseId);
        }
      }
      const roomType = client.room_type || 'Double';
      const { data: feeData } = await supabase.from('fee_settings').select('move_in_fee').eq('room_type', roomType).maybeSingle();
      const moveInAmount = feeData ? parseFloat(feeData.move_in_fee) || 0 : 150;
      if (moveInAmount > 0) {
        await supabase.from('charges').insert([{
          client_id: client.id, charge_type: 'move_in_fee', amount: moveInAmount,
          due_date: statusForm.move_in_date || new Date().toISOString().split('T')[0],
          description: 'Move-in fee', status: 'unpaid', amount_paid: 0, created_by: user?.email || null,
        }]);
      }
    }

    if (newStatus === 'Discharged') {
      if (!statusForm.discharge_reason) { alert('Please select a reason for discharge.'); return; }
      if (client.house_id && client.auth_user_id) {
        await removeClientFromHouseChat(client.auth_user_id, client.house_id);
      }
      const today = new Date().toISOString().split('T')[0];
      updates.discharge_date = statusForm.discharge_date || today;
      updates.reason_for_discharge = statusForm.discharge_reason;
      updates.discharge_notes = statusForm.discharge_notes || null;
      updates.discharged_by = fullName || user?.email || user?.id || null;
      updates.level = null;
      updates.successful_discharge = statusForm.successful_discharge === 'yes' ? true : statusForm.successful_discharge === 'no' ? false : null;
      updates.graduate = statusForm.discharge_reason === 'Graduate';

      const { data: chargesData } = await supabase.from('charges').select('amount').eq('client_id', client.id);
      const { data: paymentsData } = await supabase.from('payments').select('amount').eq('client_id', client.id);
      const totalCharged = (chargesData || []).reduce((sum, c) => sum + (parseFloat(c.amount) || 0), 0);
      const totalPaid = (paymentsData || []).reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
      const balanceAtDischarge = totalCharged - totalPaid;
      const houseName = client.house_name || houses.find(h => h.id === client.house_id)?.name || null;

      const { data: stayData } = await supabase.from('client_stays').insert([{
        client_id: client.id, house_id: client.house_id || null, house_name: houseName,
        start_date: client.start_date || null, discharge_date: updates.discharge_date,
        discharge_reason: statusForm.discharge_reason, discharge_notes: statusForm.discharge_notes || null,
        balance_at_discharge: balanceAtDischarge, discharged_by: fullName || user?.email || user?.id || null,
        successful_discharge: updates.successful_discharge,
        graduate: updates.graduate,
        discharge_type: statusForm.discharge_type || null,
        ua_at_discharge: statusForm.ua_at_discharge || null,
        two_week_notice: statusForm.two_week_notice || null,
        not_allowed_back: statusForm.not_allowed_back || false,
        needs_review_before_readmit: statusForm.needs_review_before_readmit || false,
      }]).select('id').single();

      const stayId = stayData?.id;

      if (statusForm.discharge_photos?.length && stayId) {
        for (const file of statusForm.discharge_photos) {
          const path = `discharge/${client.id}/${stayId}/${Date.now()}-${file.name}`;
          await supabase.storage.from('discharge-photos').upload(path, file, { upsert: true });
        }
      }

      if (statusForm.not_allowed_back || statusForm.needs_review_before_readmit) {
        await supabase.from('clients').update({
          not_allowed_back: statusForm.not_allowed_back || false,
          needs_review_before_readmit: statusForm.needs_review_before_readmit || false,
        }).eq('id', client.id);
      }

      if (client.house_id) {
        const { data: houseData } = await supabase.from('houses').select('occupied_beds').eq('id', client.house_id).single();
        if (houseData) await supabase.from('houses').update({ occupied_beds: Math.max((houseData.occupied_beds || 0) - 1, 0) }).eq('id', client.house_id);
      }
    }

    const { error } = await supabase.from('clients').update(updates).eq('id', client.id);
    if (error) { alert('Error updating status: ' + error.message); return; }
    setStatusModal(null);
    fetchClients();
    if (selected?.id === client.id) {
      setSelected({ ...selected, ...updates });
      if (newStatus === 'Discharged') fetchStays(client.id);
    }

    const notifHouseId = updates.house_id || client.house_id;
    if (notifHouseId) {
      await sendHouseNotification({
        houseId: notifHouseId,
        type: NOTIF_TYPES.CLIENT_STATUS_CHANGE,
        message: `${client.full_name} moved to ${newStatus}`,
        clientId: client.id,
      });
    }

    if (newStatus === 'Active') {
      const houseName = houses.find(h => h.id === (updates.house_id || client.house_id))?.name || client.house_name || 'Unknown House';
      const moveInDate = statusForm.move_in_date
        ? new Date(statusForm.move_in_date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
        : 'Not specified';
      const MOVE_IN_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co';
      const MOVE_IN_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBtdnhuZXRwYnh1emtyeGl0aW9jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyNjE1NDcsImV4cCI6MjA5MDgzNzU0N30.IRRDTmFc3Ew1GWk69q0pSRTezsJOskK43yklIK4h2Xc';
      fetch(`${MOVE_IN_URL}/functions/v1/confirmed-move-in-notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': MOVE_IN_KEY, 'Authorization': `Bearer ${MOVE_IN_KEY}` },
        body: JSON.stringify({
          client_name: client.full_name,
          house_name: houseName,
          move_in_date: moveInDate,
          level: updates.level || 1,
          early_admission: statusForm.early_admission || false,
        }),
      }).catch(err => console.error('Move-in notify error:', err));
    }
    setConfirmingStatus(false);
  };

  const dropPin = () => {
    if (!navigator.geolocation) { alert('Geolocation is not supported by your browser.'); return; }
    // Take several readings over a few seconds and keep the most accurate
    // one, instead of a single getCurrentPosition call — a single reading
    // (especially the first one a device reports) is often rough and can
    // land the pin a house or two off, even standing in the same spot.
    // Matches the approach already used on the KL Portal side.
    let bestAccuracy = Infinity;
    let bestLat = null;
    let bestLng = null;
    let attempts = 0;
    let watchId = null;

    const finish = (lat, lng) => {
      if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
      if (lat != null) {
        setEntryForm(p => ({ ...p, latitude: lat.toString(), longitude: lng.toString(), pinDropped: true }));
      } else {
        alert('Unable to get location. Please allow location access.');
      }
    };

    const fallback = setTimeout(() => finish(bestLat, bestLng), 12000);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        attempts++;
        if (pos.coords.accuracy < bestAccuracy) {
          bestAccuracy = pos.coords.accuracy;
          bestLat = pos.coords.latitude;
          bestLng = pos.coords.longitude;
        }
        if (pos.coords.accuracy <= 30 || attempts >= 5) {
          clearTimeout(fallback);
          finish(pos.coords.latitude, pos.coords.longitude);
        }
      },
      () => { clearTimeout(fallback); finish(bestLat, bestLng); },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }
    );
  };
  const saveTimelineEntry = async () => {
    if (!entryForm.author) { alert('Author is required.'); return; }
    // Backdating: only admin / upper management, never in the future
    let backdateIso = null;
    if (hasFullAccess && entryForm.backdate_at) {
      const d = new Date(entryForm.backdate_at);
      if (isNaN(d.getTime())) { alert('Invalid date/time.'); return; }
      if (d.getTime() > Date.now() + 60000) { alert('Entry date cannot be in the future.'); return; }
      backdateIso = d.toISOString();
    }
    let reflectionData = null;
    if (entryType === 'Weekly Reflection') {
      reflectionData = JSON.stringify({
        mood: entryForm.reflection_mood, challenge: sanitizeText(entryForm.reflection_challenge),
        win: sanitizeText(entryForm.reflection_win), goals: sanitizeText(entryForm.reflection_goals),
      });
    }
    let photoUrl = null;
    if (entryForm.photo_file) {
      const ext = entryForm.photo_file.name.split('.').pop();
      const path = `${selected.id}/${Date.now()}.${ext}`;
      const { error: uploadErr } = await supabase.storage.from('timeline-photos').upload(path, entryForm.photo_file, { upsert: true });
      if (uploadErr) { alert('Photo upload failed: ' + uploadErr.message); return; }
      const { data: urlData } = supabase.storage.from('timeline-photos').getPublicUrl(path);
      photoUrl = urlData.publicUrl;
    }
    const { error } = await supabase.from('client_timeline').insert([{
      client_id: selected.id, entry_type: entryType, author: sanitizeText(entryForm.author),
      notes: entryType === 'Weekly Check-In' ? sanitizeText(entryForm.wci_reflection || null) : sanitizeText(entryForm.notes || null),
      severity: entryType === 'Crisis' ? entryForm.severity : entryType === 'Infraction' ? entryForm.severity : null,
      event_name: entryType === 'UA' ? entryForm.ua_result : null,
      meeting_name: entryType === 'Meeting' ? sanitizeText(entryForm.meeting_name) : null,
      mood_value: entryType === 'Mood Check-In' ? parseInt(entryForm.mood_value) : null,
      reflection_data: reflectionData,
      latitude: entryForm.latitude ? parseFloat(entryForm.latitude) : null,
      longitude: entryForm.longitude ? parseFloat(entryForm.longitude) : null,
      photo_url: photoUrl,
      source: 'staff',
      checkin_meetings: entryType === 'Weekly Check-In' && entryForm.wci_meetings !== '' ? parseInt(entryForm.wci_meetings) : null,
      checkin_sponsor_contacts: entryType === 'Weekly Check-In' && entryForm.wci_sponsor_contacts !== '' ? parseInt(entryForm.wci_sponsor_contacts) : null,
      checkin_step: entryType === 'Weekly Check-In' ? (entryForm.wci_step || null) : null,
      checkin_chore: entryType === 'Weekly Check-In' ? sanitizeText(entryForm.wci_chore || null) : null,
      checkin_chore_completed: entryType === 'Weekly Check-In' && entryForm.wci_chore_completed !== '' ? entryForm.wci_chore_completed === 'yes' : null,
      checkin_employed: entryType === 'Weekly Check-In' && entryForm.wci_employed !== '' ? entryForm.wci_employed === 'yes' : null,
      checkin_employer: entryType === 'Weekly Check-In' ? sanitizeText(entryForm.wci_employer || null) : null,
      checkin_payment_plan: entryType === 'Weekly Check-In' ? sanitizeText(entryForm.wci_payment_plan || null) : null,
      ...(backdateIso ? { created_at: backdateIso } : {}),
    }]);
    if (error) { alert('Error saving entry: ' + error.message); return; }

    // Keep the Recovery card's "Step" in sync with the latest Weekly Check-In
    // (whether staff logged it here or the client submitted it themselves
    // from KL Portal — see the equivalent update there).
    if (entryType === 'Weekly Check-In' && entryForm.wci_step) {
      await supabase.from('clients').update({ step: entryForm.wci_step }).eq('id', selected.id);
      setSelected(prev => ({ ...prev, step: entryForm.wci_step }));
      setClients(prev => prev.map(c => c.id === selected.id ? { ...c, step: entryForm.wci_step } : c));
    }

    if (selected?.house_id) {
      if (entryType === 'UA' && entryForm.ua_result === 'Positive') {
        await sendHouseNotification({
          houseId: selected.house_id,
          type: NOTIF_TYPES.CLIENT_POSITIVE_UA,
          message: `Positive UA logged for ${selected.full_name}`,
          clientId: selected.id,
        });
      }
      if (entryType === 'Crisis') {
        await sendHouseNotification({
          houseId: selected.house_id,
          type: NOTIF_TYPES.CLIENT_CRISIS,
          message: `Crisis entry logged for ${selected.full_name}${entryForm.severity ? ` (${entryForm.severity})` : ''}`,
          clientId: selected.id,
        });
      }
    }

    setShowAddEntry(false);
    setEntryForm({ author: fullName || user?.email || '', notes: '', severity: 'Low', meeting_name: '', chore_name: '', chore_status: 'Completed', mood_value: '5', ua_result: 'Negative', checkin_status: 'Here', latitude: '', longitude: '', pinDropped: false, reflection_mood: '5', reflection_challenge: '', reflection_win: '', reflection_goals: '', photo_file: null, photo_preview: null, wci_meetings: '', wci_sponsor_contacts: '', wci_step: '', wci_chore: '', wci_chore_completed: '', wci_employed: '', wci_employer: '', wci_payment_plan: '', wci_reflection: '' });
    setEntryType('General Note');
    fetchTimeline(selected.id);
    fetchFullHistory(selected.id);
  };

  const deleteTimelineEntry = async (id) => {
    if (!window.confirm('Delete this entry?')) return;
    await supabase.from('client_timeline').delete().eq('id', id);
    fetchTimeline(selected.id);
    fetchFullHistory(selected.id);
  };

  const openProfile = (client) => {
    setSelected(client);
    setActiveTab('overview');
    setEditingField(null);
    setTimeline([]);
    setTimelineTotal(0);
    setStays([]);
    setLatestCheckIn(null);
    setClientBalance(null);
    fetchTimeline(client.id);
    fetchFullHistory(client.id);
    fetchLatestReflection(client.id);
    fetchStays(client.id);
    fetchClientBalance(client.id);
    supabase.from('client_timeline').select('*').eq('client_id', client.id).eq('entry_type', 'Weekly Check-In')
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => { if (data) setLatestCheckIn(data); });
  };

  const updateLevel = async (clientId, lvl) => {
    await supabase.from('clients').update({ level: lvl }).eq('id', clientId);
    fetchClients();
    setSelected(prev => prev ? { ...prev, level: lvl } : prev);
    if (selected?.house_id) {
      await sendHouseNotification({
        houseId: selected.house_id,
        type: NOTIF_TYPES.CLIENT_LEVEL_CHANGE,
        message: `${selected.full_name} moved to Level ${lvl}`,
        clientId,
      });
    }
  };

  const saveNotes = async (e) => {
    const newNotes = e.target.value;
    await supabase.from('clients').update({ client_notes: newNotes || null }).eq('id', selected.id);
    setSelected(prev => ({ ...prev, client_notes: newNotes }));
    setClients(prev => prev.map(c => c.id === selected.id ? { ...c, client_notes: newNotes } : c));
  };

  const startEdit = (field, currentValue) => setEditingField({ field, value: currentValue || '' });

  const saveName = async () => {
    if (!editingName) return;
    const first = editingName.first.trim();
    const last = editingName.last.trim();
    const full = `${first} ${last}`.trim();
    await supabase.from('clients').update({ first_name: first || null, last_name: last || null, full_name: full || null }).eq('id', selected.id);
    setSelected(prev => ({ ...prev, first_name: first, last_name: last, full_name: full }));
    setClients(prev => prev.map(c => c.id === selected.id ? { ...c, first_name: first, last_name: last, full_name: full } : c));
    setEditingName(null);
  };

  const saveField = async () => {
    if (!editingField) return;
    const { field, value } = editingField;
    await supabase.from('clients').update({ [field]: value || null }).eq('id', selected.id);
    if (field === 'start_date' && value) {
      await supabase.from('client_stays')
        .update({ start_date: value })
        .eq('client_id', selected.id)
        .is('discharge_date', null);
    }
    setSelected(prev => ({ ...prev, [field]: value }));
    setClients(prev => prev.map(c => c.id === selected.id ? { ...c, [field]: value } : c));
    setEditingField(null);
  };

  const EarlyAdmissionField = () => {
    const [editing, setEditing] = useState(false);
    const [checked, setChecked] = useState(selected.early_admission || false);
    const [notes, setNotes] = useState(selected.early_admission_notes || '');

    const save = async () => {
      await supabase.from('clients').update({
        early_admission: checked,
        early_admission_notes: notes || null,
      }).eq('id', selected.id);
      setSelected(prev => ({ ...prev, early_admission: checked, early_admission_notes: notes }));
      setClients(prev => prev.map(c => c.id === selected.id ? { ...c, early_admission: checked, early_admission_notes: notes } : c));
      setEditing(false);
    };

    const cancel = () => {
      setChecked(selected.early_admission || false);
      setNotes(selected.early_admission_notes || '');
      setEditing(false);
    };

    return (
      <div style={{ padding: '6px 0', borderBottom: '1px solid #c9c9cf' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontSize: '14px', color: '#4b5563', flexShrink: 0 }}>⭐ Early Admission</span>
          {!editing ? (
            <span onClick={() => setEditing(true)} title="Click to edit"
              style={{ fontSize: '14px', color: selected.early_admission ? '#ca8a04' : '#4b5563', cursor: 'text', padding: '1px 4px', borderRadius: '4px', border: '1px solid transparent', transition: 'border-color 0.15s' }}
              onMouseEnter={e => e.currentTarget.style.borderColor = '#4b5563'}
              onMouseLeave={e => e.currentTarget.style.borderColor = 'transparent'}>
              {selected.early_admission ? 'Yes' : 'No'}
            </span>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)}
                style={{ width: '15px', height: '15px', accentColor: '#b22222', cursor: 'pointer' }} />
              <span style={{ fontSize: '14px', color: '#3f3f46' }}>{checked ? 'Yes' : 'No'}</span>
            </div>
          )}
        </div>
        {editing && (
          <div style={{ marginTop: '8px' }}>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Reason for early admission..."
              rows={3}
              style={{ width: '100%', background: '#ffffff', border: '1px solid #71717a', borderRadius: '6px', color: '#18181b', fontSize: '14px', padding: '6px 8px', outline: 'none', resize: 'vertical', boxSizing: 'border-box' }}
            />
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
              <button onClick={save} style={{ padding: '4px 12px', background: '#b22222', color: '#18181b', border: 'none', borderRadius: '6px', fontSize: '13px', cursor: 'pointer', fontWeight: '600' }}>Save</button>
              <button onClick={cancel} style={{ padding: '4px 12px', background: '#f7f7f9', color: '#52525b', border: '1px solid #c9c9cf', borderRadius: '6px', fontSize: '13px', cursor: 'pointer' }}>Cancel</button>
            </div>
          </div>
        )}
        {!editing && selected.early_admission && selected.early_admission_notes && (
          <p style={{ fontSize: '13px', color: '#6b7280', margin: '4px 0 0 0', fontStyle: 'italic' }}>{selected.early_admission_notes}</p>
        )}
      </div>
    );
  };

  const ReadField = ({ label, value, alert: isAlert }) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0', borderBottom: '1px solid #c9c9cf', gap: '12px' }}>
      <span style={{ fontSize: '14px', color: '#4b5563', flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: '14px', color: isAlert ? '#dc2626' : value ? '#3f3f46' : '#4b5563', textAlign: 'right', wordBreak: 'break-word' }}>{value || '—'}</span>
    </div>
  );

    const Avatar = ({ name, photoUrl, size = 34, fontSize = 13, square = false }) => (
    <div style={{ width: size, height: size, borderRadius: square ? '10px' : '50%', background: '#dcfce7', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize, fontWeight: '500', flexShrink: 0, overflow: 'hidden', position: 'relative' }}>
      {photoUrl ? <img src={photoUrl} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover', position: 'absolute', top: 0, left: 0, borderRadius: square ? '10px' : '50%' }} /> : initials(name)}
    </div>
  );

  const LocationPin = ({ entryId, lat, lng, time }) => {
    const address = locationLabels[entryId];
    const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;
    const timeLabel = time ? new Date(time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null;
    return (
      <div style={{ background: '#f7f7f9', borderRadius: '8px', padding: '8px 12px', marginBottom: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}>
          <span>📍</span>
          <span style={{ fontSize: '14px', color: '#52525b', lineHeight: '1.4' }}>{address || `${parseFloat(lat).toFixed(4)}, ${parseFloat(lng).toFixed(4)}`}</span>
          {timeLabel && <span style={{ fontSize: '13px', color: '#71717a', whiteSpace: 'nowrap' }}>· {timeLabel}</span>}
        </div>
        <a href={mapsUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '14px', color: '#2563eb', textDecoration: 'none', whiteSpace: 'nowrap', padding: '3px 8px', border: '1px solid #dbeafe', borderRadius: '4px', flexShrink: 0 }}>View map →</a>
      </div>
    );
  };

  // Meeting entries that have a location-tracking session (client dropped a
  // pin from KL Portal and tracking started) show this instead of the plain
  // LocationPin — how long they stayed, whether/how many times they left the
  // pinned area, and how far. Meeting entries without a session (older
  // entries, or no pin dropped) fall back to the plain pin.
  const MeetingLocationSummary = ({ entryId, fallbackLat, fallbackLng, fallbackTime }) => {
    const info = meetingSessions[entryId];
    if (!info) {
      return fallbackLat && fallbackLng ? <LocationPin entryId={entryId} lat={fallbackLat} lng={fallbackLng} time={fallbackTime} /> : null;
    }
    const { session, durationMin, exits, maxDeparture, statusLabel, statusColor, origin, pings } = info;
    const hrs = Math.floor(durationMin / 60);
    const mins = durationMin % 60;
    const durationLabel = hrs > 0 ? `${hrs}h ${mins}m` : `${mins} min`;
    const address = locationLabels[entryId];
    const mapsUrl = origin ? `https://www.google.com/maps?q=${origin.lat},${origin.lng}` : null;
    const pathUrl = pings.length > 1 ? `https://www.google.com/maps/dir/${pings.map(p => `${p.lat},${p.lng}`).join('/')}` : null;

    return (
      <div style={{ background: '#f7f7f9', borderRadius: '8px', padding: '10px 12px', marginBottom: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '4px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>📍</span>
            <span style={{ fontSize: '14px', color: '#52525b', lineHeight: '1.4' }}>{address || (origin ? `${origin.lat.toFixed(4)}, ${origin.lng.toFixed(4)}` : '—')}</span>
          </div>
          <span style={{ fontSize: '12px', fontWeight: '700', color: statusColor, background: '#ffffff', border: `1px solid ${statusColor}`, borderRadius: '10px', padding: '2px 8px', whiteSpace: 'nowrap' }}>{statusLabel}</span>
        </div>
        <div style={{ fontSize: '13px', color: '#71717a' }}>
          Stayed about {durationLabel}
          {exits > 0 ? ` · ${exits} brief exit${exits > 1 ? 's' : ''}` : ''}
          {maxDeparture > (session.radius_m || 100) ? ` · Departure distance: ${maxDeparture} m` : ''}
        </div>
        <div style={{ display: 'flex', gap: '14px', marginTop: '6px' }}>
          {mapsUrl && <a href={mapsUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '13px', color: '#2563eb', textDecoration: 'none' }}>Open in Maps →</a>}
          {pathUrl && <a href={pathUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '13px', color: '#2563eb', textDecoration: 'none' }}>View path →</a>}
        </div>
      </div>
    );
  };

  const MeetingWeek = ({ weekStart, entries }) => {
    const key = weekStart.toISOString();
    const isExpanded = expandedWeeks[key];
    const isThisWeek = getWeekStart(new Date()).toISOString() === key;
    const count = entries.length;
    const meetsGoal = count >= 4;
    return (
      <div style={{ background: '#ffffff', borderRadius: '10px', border: `1px solid ${isThisWeek ? '#dbeafe' : '#c9c9cf'}`, marginBottom: '10px', overflow: 'hidden' }}>
        <div onClick={() => toggleWeek(key)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', cursor: 'pointer' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span style={{ fontSize: '14px', color: '#3f3f46', fontWeight: '500' }}>{formatWeekLabel(weekStart)}</span>
            {isThisWeek && <span style={{ fontSize: '13px', padding: '2px 7px', borderRadius: '10px', background: '#dbeafe', color: '#2563eb', fontWeight: '600' }}>This week</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '14px', fontWeight: '700', color: meetsGoal ? '#16a34a' : '#dc2626' }}>{count} / 4 meetings</span>
            <span style={{ fontSize: '14px', color: meetsGoal ? '#16a34a' : '#dc2626' }}>{meetsGoal ? '✓' : '✗'}</span>
            <span style={{ color: '#52525b', fontSize: '14px' }}>{isExpanded ? '▲' : '▼'}</span>
          </div>
        </div>
        {isExpanded && (
          <div style={{ borderTop: '1px solid #c9c9cf', padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {entries.map(m => (
              <div key={m.id} style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '14px', color: '#2563eb', fontWeight: '500' }}>{m.meeting_name || 'Meeting'}</span>
                    <span style={{ fontSize: '14px', color: '#52525b' }}>by {m.author}</span>
                  </div>
                  <MeetingLocationSummary entryId={m.id} fallbackLat={m.latitude} fallbackLng={m.longitude} fallbackTime={m.created_at} />
                  {m.notes && <p style={{ color: '#52525b', fontSize: '14px', margin: '4px 0 0 0', lineHeight: '1.4' }}>{m.notes}</p>}
                </div>
                <span style={{ fontSize: '14px', color: '#52525b', whiteSpace: 'nowrap', flexShrink: 0 }}>{formatDateShort(m.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };
  const choreDayList = (start, end) => {
    const days = [];
    let d = new Date(start + 'T12:00:00');
    const last = new Date(end + 'T12:00:00');
    while (d <= last) { days.push(d.toISOString().split('T')[0]); d.setDate(d.getDate() + 1); }
    return days;
  };

  const ChorePeriodCard = ({ record }) => {
    const todayStr = new Date().toISOString().split('T')[0];
    const allDays = choreDayList(record.period_start, record.period_end);
    const elapsedDays = allDays.filter(d => d <= todayStr);
    const completedSet = new Set(record.completed_dates);
    const completedCount = elapsedDays.filter(d => completedSet.has(d)).length;
    const isCurrent = record.period_end >= todayStr;
    return (
      <div style={{ background: '#ffffff', borderRadius: '10px', border: `1px solid ${isCurrent ? '#dcfce7' : '#c9c9cf'}`, marginBottom: '10px', padding: '12px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '6px' }}>
          <span style={{ fontSize: '14px', color: '#18181b', fontWeight: '600' }}>{record.chore_name}</span>
          {isCurrent && <span style={{ fontSize: '13px', padding: '2px 7px', borderRadius: '10px', background: '#dcfce7', color: '#16a34a', fontWeight: '600' }}>Current</span>}
        </div>
        <p style={{ fontSize: '14px', color: '#4b5563', margin: '0 0 8px' }}>
          {formatDateShort(record.period_start)} – {formatDateShort(record.period_end)} ({allDays.length}-day period, done daily) · {completedCount}/{elapsedDays.length} days so far
        </p>
        {allDays.length > 0 && (
          <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
            {allDays.map(d => {
              const done = completedSet.has(d);
              const isFuture = d > todayStr;
              return (
                <span key={d} title={d} style={{
                  width: '22px', height: '22px', borderRadius: '5px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '12px', fontWeight: '700',
                  background: done ? '#dcfce7' : isFuture ? '#c9c9cf' : '#fee2e2',
                  color: done ? '#16a34a' : isFuture ? '#71717a' : '#dc2626',
                }}>
                  {done ? '✓' : isFuture ? '·' : '✗'}
                </span>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const rangeStart = totalCount === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(currentPage * PAGE_SIZE, totalCount);
  const isMoreTabActive = MORE_TABS.includes(activeTab);

  return (
    <div style={st.page}>
      <div style={st.header}>
        <p style={st.sub}>
          {totalCount > 0
            ? `Showing ${rangeStart}–${rangeEnd} of ${totalCount} ${statusFilter === 'All' ? (viewMode === 'archive' ? 'archived' : 'total') : statusFilter.toLowerCase()}`
            : `0 ${statusFilter === 'All' ? (viewMode === 'archive' ? 'archived' : 'total') : statusFilter.toLowerCase()}`}
          {isHouseManagerRole ? ' in your house(s)' : ''}
        </p>
      </div>

      <div style={st.toolbar}>
        <input placeholder="Search by name..." value={search} onChange={e => setSearch(e.target.value)} style={st.search} />
        {hasFullAccess && (
          <div style={st.viewToggleWrap}>
            <button onClick={() => { setViewMode('operational'); setStatusFilter('Active'); setCurrentPage(1); }} style={{ ...st.filterBtn, ...(viewMode === 'operational' ? st.filterActive : {}) }}>Operational</button>
            <button onClick={() => { setViewMode('archive'); setStatusFilter('All'); setCurrentPage(1); }} style={{ ...st.filterBtn, ...(viewMode === 'archive' ? st.filterActive : {}) }}>Archive</button>
          </div>
        )}
                <div style={st.filters}>
          {hasFullAccess ? (
            statusFilters.map(f => (
              <button key={f} onClick={() => setStatusFilter(f)} style={{ ...st.filterBtn, ...(statusFilter === f ? st.filterActive : {}) }}>{f}</button>
            ))
          ) : (
            <button style={{ ...st.filterBtn, ...st.filterActive }}>Active</button>
          )}
        </div>
      </div>

      {loading ? (
        <p style={{ color: '#52525b', padding: '20px' }}>Loading clients...</p>
      ) : clients.length === 0 ? (
        <p style={{ color: '#52525b', padding: '20px' }}>{isHouseManagerRole ? 'No clients found in your assigned house(s).' : 'No clients found.'}</p>
      ) : (
        <>
          <div style={st.table}>
            <div style={st.tableHeader}>
              <span style={{ flex: 2 }}>Name</span>
              <span style={{ flex: 1 }}>Status</span>
              <span style={{ flex: 1 }}>Level</span>
              <span style={{ flex: 2 }}>House</span>
              <span style={{ flex: 1 }}>Start Date</span>
            </div>
            {clients.map(c => (
              <div key={c.id} style={st.row} onClick={() => openProfile(c)}>
                <span style={{ flex: 2, display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <Avatar name={c.full_name} photoUrl={c.photo_url} size={34} fontSize={13} />
                  <span style={{ color: '#18181b', fontWeight: '500' }}>{c.full_name}</span>
                </span>
                <span style={{ flex: 1 }}><span style={{ ...st.badge, background: statusColor(c.status).bg, color: statusColor(c.status).color }}>{c.status || '—'}</span></span>
                <span style={{ flex: 1, color: '#52525b' }}>{c.status === 'Active' && c.level ? `Level ${c.level}` : '—'}</span>
                <span style={{ flex: 2, color: '#52525b' }}>{c.house_name || '—'}</span>
                <span style={{ flex: 1, color: '#52525b' }}>{c.start_date || '—'}</span>
              </div>
            ))}
          </div>
          {totalPages > 1 && (
            <div style={st.pagination}>
              <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} style={{ ...st.pageBtn, ...(currentPage === 1 ? st.pageBtnDisabled : {}) }}>← Previous</button>
              <div style={st.pageNumbers}>
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter(p => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 2)
                  .reduce((acc, p, idx, arr) => { if (idx > 0 && p - arr[idx - 1] > 1) acc.push('...'); acc.push(p); return acc; }, [])
                  .map((p, i) => p === '...' ? (
                    <span key={`ellipsis-${i}`} style={st.ellipsis}>…</span>
                  ) : (
                    <button key={p} onClick={() => setCurrentPage(p)} style={{ ...st.pageBtn, ...(currentPage === p ? st.pageBtnActive : {}) }}>{p}</button>
                  ))}
              </div>
              <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} style={{ ...st.pageBtn, ...(currentPage === totalPages ? st.pageBtnDisabled : {}) }}>Next →</button>
            </div>
          )}
        </>
      )}
      {selected && (
        <div style={st.overlay} onClick={() => { setSelected(null); setEditingField(null); setEditingName(null); }}>
          <div style={st.modal} onClick={e => e.stopPropagation()}>

            <div style={st.modalHeader}>
                                          <div style={{ position: 'relative', flexShrink: 0 }}>
                                                <Avatar name={selected.full_name} photoUrl={selected.photo_url} size={160} fontSize={32} square />
                {hasFullAccess && (
                  <>
                    <label htmlFor="profile-photo-upload" style={{ position: 'absolute', bottom: 0, right: 0, width: '22px', height: '22px', borderRadius: '50%', background: '#dbeafe', border: '2px solid #ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '11px' }}>📷</label>
                    <input id="profile-photo-upload" type="file" accept="image/*" style={{ display: 'none' }} onChange={async (e) => {
                      const file = e.target.files[0];
                      if (!file) return;
                      const ext = file.name.split('.').pop();
                      const path = `${selected.id}/profile.${ext}`;
                      const { error } = await supabase.storage.from('client-photos').upload(path, file, { upsert: true });
                      if (error) { alert('Upload failed: ' + error.message); return; }
                      const { data } = supabase.storage.from('client-photos').getPublicUrl(path);
                      await supabase.from('clients').update({ photo_url: data.publicUrl + '?t=' + Date.now() }).eq('id', selected.id);
                      setSelected(prev => ({ ...prev, photo_url: data.publicUrl + '?t=' + Date.now() }));
                      setClients(prev => prev.map(c => c.id === selected.id ? { ...c, photo_url: data.publicUrl + '?t=' + Date.now() } : c));
                    }} />
                  </>
                )}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                {editingName ? (
                  <div style={{ display: 'flex', gap: '6px' }}
                    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) saveName(); }}>
                    <input autoFocus value={editingName.first} placeholder="First name"
                      onChange={e => setEditingName(p => ({ ...p, first: e.target.value }))}
                      onKeyDown={e => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') setEditingName(null); }}
                      style={{ ...st.modalName, background: '#ffffff', border: '1px solid #71717a', borderRadius: '6px', padding: '2px 8px', outline: 'none', width: '50%', boxSizing: 'border-box' }} />
                    <input value={editingName.last} placeholder="Last name"
                      onChange={e => setEditingName(p => ({ ...p, last: e.target.value }))}
                      onKeyDown={e => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') setEditingName(null); }}
                      style={{ ...st.modalName, background: '#ffffff', border: '1px solid #71717a', borderRadius: '6px', padding: '2px 8px', outline: 'none', width: '50%', boxSizing: 'border-box' }} />
                  </div>
                ) : (
                  <h2 onClick={() => setEditingName({ first: selected.first_name || '', last: selected.last_name || '' })} title="Click to edit"
                    style={{ ...st.modalName, cursor: 'text', borderRadius: '6px', border: '1px solid transparent', padding: '2px 6px', margin: '-2px 0 0 -6px', display: 'inline-block' }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = '#c9c9cf'}
                    onMouseLeave={e => e.currentTarget.style.borderColor = 'transparent'}>
                    {selected.full_name}
                  </h2>
                )}
                <p style={st.modalSub}>{selected.house_name || 'No house assigned'} &nbsp;·&nbsp; {selected.start_date ? `Started ${selected.start_date}` : 'No start date'}</p>
                <div style={st.badges}>
                  <span style={{ ...st.badge, background: statusColor(selected.status).bg, color: statusColor(selected.status).color }}>{selected.status || 'Applied'}</span>
                  {selected.status === 'Active' && (
                    <select value={selected.level || 1} onChange={e => updateLevel(selected.id, parseInt(e.target.value))} onClick={e => e.stopPropagation()}
                      style={{ fontSize: '14px', padding: '3px 8px', borderRadius: '20px', fontWeight: '500', background: '#dbeafe', color: '#2563eb', border: '1px solid #bfdbfe', cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', outline: 'none' }}>
                      <option value={1}>Level 1</option><option value={2}>Level 2</option><option value={3}>Level 3</option><option value={4}>Level 4</option>
                    </select>
                  )}
                  {selected.sor_grant && <span style={{ ...st.badge, background: '#ffedd5', color: '#c2410c' }}>SOR grant</span>}
                  {selected.oud === 'Yes' && <span style={{ ...st.badge, background: '#dcfce7', color: '#16a34a' }}>OUD</span>}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                {onBackToHouses && (
                  <button onClick={() => { setSelected(null); setEditingField(null); setEditingName(null); onBackToHouses(); }}
                    style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', fontSize: '14px', padding: '5px 10px', borderRadius: '7px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    ← Houses
                  </button>
                )}
                {hasFullAccess && <MoveToButton client={selected} onSelect={(ns) => openStatusModal(selected, ns)} />}
                {selected.email && hasFullAccess && <InvitePortalButton client={selected} />}
                <button onClick={() => { setSelected(null); setEditingField(null); setEditingName(null); }} style={st.closeBtn}>×</button>
              </div>
            </div>

            <div style={{ ...st.tabs, position: 'relative' }}>
              {PRIMARY_TABS.map(t => (
                <button key={t} onClick={() => { setActiveTab(t); setEditingField(null); }} style={{ ...st.tab, ...(activeTab === t ? st.tabActive : {}) }}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
              ))}
              <div ref={moreTabRef} style={{ position: 'relative', display: 'flex', alignItems: 'stretch' }}>
                <button onClick={() => setShowMoreTabs(o => !o)}
                  style={{ ...st.tab, ...(isMoreTabActive ? st.tabActive : {}), display: 'flex', alignItems: 'center', gap: '4px' }}>
                  {isMoreTabActive ? activeTab.charAt(0).toUpperCase() + activeTab.slice(1) : 'More'} {showMoreTabs ? '▲' : '▼'}
                </button>
                {showMoreTabs && (
                  <div style={{ position: 'absolute', top: '100%', right: 0, background: '#ffffff', border: '1px solid #c9c9cf', borderRadius: '10px', overflow: 'hidden', zIndex: 50, minWidth: '140px', boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
                    {MORE_TABS.map(t => (
                      <button key={t} onClick={() => { setActiveTab(t); setEditingField(null); setShowMoreTabs(false); }}
                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 16px', background: activeTab === t ? '#c9c9cf' : 'transparent', border: 'none', color: activeTab === t ? '#18181b' : '#52525b', fontSize: '14px', cursor: 'pointer', borderBottom: '1px solid #c9c9cf' }}
                        onMouseEnter={e => e.currentTarget.style.background = '#c9c9cf'}
                        onMouseLeave={e => e.currentTarget.style.background = activeTab === t ? '#c9c9cf' : 'transparent'}>
                        {t.charAt(0).toUpperCase() + t.slice(1)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div style={st.modalBody}>
              {activeTab === 'overview' && (
                <>
                  {(selected.not_allowed_back || selected.needs_review_before_readmit) && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
                      {selected.not_allowed_back && (
                        <div style={{ padding: '10px 14px', background: '#fee2e2', border: '1px solid #fecaca', borderRadius: '8px', color: '#dc2626', fontSize: '14px', fontWeight: '600' }}>
                          🚫 Not allowed back
                        </div>
                      )}
                      {selected.needs_review_before_readmit && (
                        <div style={{ padding: '10px 14px', background: '#ffedd5', border: '1px solid #92400e', borderRadius: '8px', color: '#c2410c', fontSize: '14px', fontWeight: '600' }}>
                          ⚠️ Needs upper management review before re-admitting
                        </div>
                      )}
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                      {clientBalance !== null && (
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                          <span style={{ fontSize: '22px', fontWeight: '700', color: clientBalance > 0 ? '#dc2626' : clientBalance < 0 ? '#16a34a' : '#52525b' }}>
                            {clientBalance > 0 ? `$${clientBalance.toFixed(2)}` : clientBalance < 0 ? `$${Math.abs(clientBalance).toFixed(2)}` : '$0.00'}
                          </span>
                          <span style={{ fontSize: '13px', color: clientBalance > 0 ? '#dc2626' : clientBalance < 0 ? '#16a34a' : '#52525b' }}>
                            {clientBalance > 0 ? 'owed' : clientBalance < 0 ? 'credit' : 'paid in full'}
                          </span>
                          <button onClick={() => setActiveTab('payments')}
                            style={{ fontSize: '12px', color: '#2563eb', background: 'transparent', border: '1px solid #dbeafe', borderRadius: '6px', padding: '2px 8px', cursor: 'pointer', marginLeft: '4px' }}>
                            View payments →
                          </button>
                        </div>
                      )}
                      <p style={{ fontSize: '14px', color: '#71717a', margin: 0, fontStyle: 'italic' }}>Click any field to edit.</p>
                    </div>
                    {hasFullAccess && (
                      <button onClick={async () => {
                        const since = new Date(); since.setDate(since.getDate() - 30);
                        const [{ data: ciData }, { data: recentData }] = await Promise.all([
                          supabase.from('client_timeline').select('*').eq('client_id', selected.id)
                            .eq('entry_type', 'Weekly Check-In').order('created_at', { ascending: false }).limit(4),
                          supabase.from('client_timeline').select('entry_type, notes, created_at').eq('client_id', selected.id)
                            .in('entry_type', ['Check-In', 'Infraction', 'Crisis']).gte('created_at', since.toISOString())
                            .order('created_at', { ascending: false }),
                        ]);
                        const extras = { checkIns: ciData || [], recentTimeline: recentData || [], balance: clientBalance };
                        const reportCheckIn = (ciData && ciData[0]) || latestCheckIn;
                        const img = new Image();
                        img.crossOrigin = 'anonymous';
                        img.onload = () => {
                          const canvas = document.createElement('canvas');
                          canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
                          canvas.getContext('2d').drawImage(img, 0, 0);
                          generateProgressReportPDF(selected, uaRecords, meetingRecords, choreRecords, stays, reportCheckIn, canvas.toDataURL('image/jpeg'), extras);
                        };
                        img.onerror = () => generateProgressReportPDF(selected, uaRecords, meetingRecords, choreRecords, stays, reportCheckIn, null, extras);
                        img.src = klLogo;
                      }} style={{ padding: '5px 12px', background: '#fee2e2', border: '1px solid #b22222', borderRadius: '6px', color: '#b22222', fontSize: '13px', cursor: 'pointer', fontWeight: '500', whiteSpace: 'nowrap' }}>
                        📄 Progress Report
                      </button>
                    )}
                  </div>
                  <div style={st.grid}>
                    <Card title="Contact info">
                      <EditableField label="Phone" field="phone" value={selected.phone} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Email" field="email" value={selected.email} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="DOB" field="date_of_birth" value={selected.date_of_birth} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit}
                        formatDisplay={v => { const age = calculateAge(v); return age != null ? `${age} · ${v}` : v; }} />
                      <EditableField label="Gender" field="gender" value={selected.gender} options={['Male', 'Female', 'Non-binary', 'No Response']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <p style={{ fontSize: '13px', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '16px 0 6px 0' }}>Emergency Contact</p>
                      <EditableField label="Name" field="emergency_contact_name" value={selected.emergency_contact_name} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Phone" field="emergency_contact_phone" value={selected.emergency_contact_phone} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Relationship" field="emergency_contact_relationship" value={selected.emergency_contact_relationship} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                    </Card>
                    <Card title="House assignment" action={
                      selected.status === 'Active' && selected.house_id && hasFullAccess ? (
                        <button onClick={() => { setSelected(null); setEditingField(null); setEditingName(null); setMoveHouseModal(selected); }}
                          style={{ padding: '2px 8px', background: 'transparent', border: 'none', borderRadius: '4px', color: '#2563eb', fontSize: '12px', fontWeight: '500', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                          ⇄ Transfer
                        </button>
                      ) : null
                    }>
                      <ReadField label="House" value={selected.house_name} />
                      <EditableField label="Room type" field="room_type" value={selected.room_type} options={['Single', 'Double', 'Houseperson']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <ReadField label="House manager" value={selected.house_manager} />
                      <EditableField label="Door code" field="door_code" value={selected.door_code} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Move-in date" field="start_date" value={selected.start_date} type="date" editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      {selected.status === 'Pending' && (
                        <EditableField label="Expected move-in" field="expected_move_in_date" value={selected.expected_move_in_date} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      )}
                      <EarlyAdmissionField />
                    </Card>
                    <Card title="PO & legal">
                      <EditableField label="PO name" field="po_name" value={selected.po_name} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="PO phone" field="po_phone" value={selected.po_phone} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="PO email" field="po_email" value={selected.po_email} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Personal status" field="personal_status" value={selected.personal_status} alert={selected.personal_status === 'Currently Incarcerated'} options={['Currently Incarcerated', 'Homeless', 'Housing Insecure', 'Currently staying at Inpatient Treatment', 'Currently being referred by Recovery Community Center']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Sex offense" field="sex_offender" value={selected.sex_offender} options={['Yes', 'No']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="On probation" field="on_probation" value={selected.on_probation} options={['Yes', 'No']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="On parole" field="on_parole" value={selected.on_parole} options={['Yes', 'No']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                    </Card>
                    <Card title="Sponsor">
                      <EditableField label="Sponsor name" field="sponsor_name" value={selected.sponsor_name} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Sponsor phone" field="sponsor_phone" value={selected.sponsor_phone} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Recovery meetings" field="recovery_meetings" value={selected.recovery_meetings} options={['AA', 'NA', 'Both AA & NA', 'Smart Recovery', 'Other', 'None']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                    </Card>
                    <Card title="Recovery">
                      {/* Kept in sync automatically from "What step are you on?" on the
                          Weekly Check-In (staff-logged or the client's own, from KL
                          Portal) — still editable here directly if it ever needs a
                          manual correction. */}
                      <EditableField label="Step" field="step" value={selected.step} options={['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Substance history" field="substance_history" value={selected.substance_history} options={['Yes', 'No']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Drug of choice" field="drug_of_choice" value={selected.drug_of_choice} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Sober date" field="sober_date" value={selected.sober_date} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="Treatment history" field="treatment_history" value={selected.treatment_history} options={['Yes', 'No']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                      <EditableField label="OUD" field="oud" value={selected.oud} options={['Yes', 'No']} editingField={editingField} setEditingField={setEditingField} saveField={saveField} startEdit={startEdit} />
                    </Card>
                    <Card title="Latest Weekly Check-In">
                      <LatestCheckIn clientId={selected.id} />
                    </Card>
                    {selected.status === 'Active' && (
                      <Card title="Level Progress" full>
                        <ClientLevelProgress client={selected} currentUser={user} />
                      </Card>
                    )}
                  </div>
                </>
              )}
              {activeTab === 'UAs' && (
                <Card title="UA Records" full action={
                  uaRecords.length > 0 && hasFullAccess ? (
                    <button onClick={() => {
                      const img = new Image();
                      img.crossOrigin = 'anonymous';
                      img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
                        canvas.getContext('2d').drawImage(img, 0, 0);
                        generateUAHistoryPDF(selected, uaRecords, canvas.toDataURL('image/jpeg'));
                      };
                      img.onerror = () => generateUAHistoryPDF(selected, uaRecords, null);
                      img.src = klLogo;
                    }} style={{ padding: '4px 12px', background: '#f3e8ff', border: '1px solid #e9d5ff', borderRadius: '6px', color: '#9333ea', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}>
                      📄 UA Report
                    </button>
                  ) : null
                }>
                  {uaRecords.length === 0 ? <p style={{ color: '#4b5563', fontSize: '14px' }}>No UA records yet.</p> : (
                    <>
                      <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
                        {['Negative', 'Positive', 'Inconclusive', 'Refused'].map(result => {
                          const count = uaRecords.filter(u => u.event_name === result).length;
                          if (count === 0) return null;
                          const col = uaResultColor(result);
                          return (
                            <div key={result} style={{ background: col.bg, borderRadius: '8px', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                              <span style={{ color: col.color, fontSize: '18px', fontWeight: '700' }}>{count}</span>
                              <span style={{ color: col.color, fontSize: '14px', opacity: 0.8 }}>{result}</span>
                            </div>
                          );
                        })}
                        <div style={{ background: '#f7f7f9', borderRadius: '8px', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span style={{ color: '#18181b', fontSize: '18px', fontWeight: '700' }}>{uaRecords.length}</span>
                          <span style={{ color: '#52525b', fontSize: '14px' }}>Total</span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {uaRecords.map(ua => {
                          const col = uaResultColor(ua.event_name);
                          const uaPhotos = splitPhotoNotes(ua.notes);
                          return (
                            <div key={ua.id} style={{ padding: '10px 14px', background: '#ffffff', borderRadius: '8px', border: '1px solid #c9c9cf' }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                  <span style={{ ...st.badge, background: col.bg, color: col.color, fontSize: '14px', padding: '3px 10px' }}>{ua.event_name || 'Unknown'}</span>
                                  <span style={{ color: '#52525b', fontSize: '14px' }}>By {ua.author}</span>
                                  {ua.source === 'house' && <span style={{ ...st.badge, background: '#dbeafe', color: '#2563eb', fontSize: '13px' }}>House</span>}
                                </div>
                                <span style={{ color: '#52525b', fontSize: '14px', flexShrink: 0 }}>{formatDateShort(ua.created_at)}</span>
                              </div>
                              {uaPhotos.text && <p style={{ color: '#4b5563', fontSize: '14px', margin: '6px 0 0 0', lineHeight: '1.4', wordBreak: 'break-word' }}>{uaPhotos.text}</p>}
                              <EntryPhotos photoUrl={ua.photo_url} extras={uaPhotos.extras} onOpen={setLightboxUrl} />
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </Card>
              )}

              {stayDetailModal && (() => {
                const h = stayHistory[stayDetailModal.stayId];
                if (!h) return null;
                const fmt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
                const fmtFull = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                const tColors = { 'Crisis': '#dc2626', 'Infraction': '#dc2626', 'UA': '#db2777', 'Meeting': '#2563eb', 'Mood Check-In': '#ba7517', 'Check-In': '#9333ea', 'General Note': '#b45309', 'Chores': '#0d9488', 'Weekly Reflection': '#7c3aed', 'House Check-In': '#7f77dd', 'Batch UA': '#0d9488', 'Event Attendance': '#2563eb' };
                const titles = { timeline: 'Timeline Entries', checkins: 'Weekly Check-Ins', forms: 'Forms Submitted', balance: 'Charges & Payments' };

                return (
                  <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3500 }}
                    onClick={() => setStayDetailModal(null)}>
                    <div style={{ background: '#ffffff', borderRadius: '16px', padding: '24px', width: '100%', maxWidth: '560px', maxHeight: '80vh', overflowY: 'auto', border: '1px solid #c9c9cf' }}
                      onClick={e => e.stopPropagation()}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
                        <h3 style={{ color: '#18181b', margin: 0, fontSize: '17px' }}>{titles[stayDetailModal.type]}</h3>
                        <button onClick={() => setStayDetailModal(null)} style={{ background: 'none', border: 'none', color: '#4b5563', fontSize: '20px', cursor: 'pointer' }}>×</button>
                      </div>

                      {stayDetailModal.type === 'timeline' && (
                        h.timeline.length === 0 ? <p style={{ color: '#71717a', fontSize: '14px' }}>No timeline entries during this stay.</p> : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {h.timeline.map(e => (
                              <div key={e.id} style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '10px 12px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: tColors[e.entry_type] || '#52525b', flexShrink: 0 }} />
                                  <span style={{ color: '#18181b', fontSize: '14px', fontWeight: '500' }}>{e.entry_type}</span>
                                  {e.ua_result && <span style={{ color: '#db2777', fontSize: '13px' }}>{e.ua_result}</span>}
                                  {e.severity && <span style={{ color: '#c2410c', fontSize: '13px' }}>{e.severity}</span>}
                                  {e.mood_value && <span style={{ color: '#c2410c', fontSize: '13px' }}>Mood: {e.mood_value}/10</span>}
                                  <span style={{ color: '#71717a', fontSize: '13px', marginLeft: 'auto' }}>{fmtFull(e.created_at)}</span>
                                </div>
                                {e.notes && <p style={{ color: '#52525b', fontSize: '13px', margin: '4px 0 0 0', lineHeight: 1.5 }}>{e.notes}</p>}
                                {e.author && <p style={{ color: '#71717a', fontSize: '13px', margin: '4px 0 0 0' }}>By {e.author}</p>}
                              </div>
                            ))}
                          </div>
                        )
                      )}

                      {stayDetailModal.type === 'checkins' && (
                        h.checkIns.length === 0 ? <p style={{ color: '#71717a', fontSize: '14px' }}>No weekly check-ins during this stay.</p> : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {h.checkIns.map(e => (
                              <div key={e.id} style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '12px 14px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                                  <span style={{ color: '#18181b', fontSize: '14px', fontWeight: '500' }}>Weekly Check-In</span>
                                  <span style={{ color: '#71717a', fontSize: '13px' }}>{fmtFull(e.created_at)}</span>
                                </div>
                                <WeeklyCheckInCard entry={e} />
                              </div>
                            ))}
                          </div>
                        )
                      )}

                      {stayDetailModal.type === 'forms' && (
                        h.overnights.length === 0 && !h.welcomePacket ? <p style={{ color: '#71717a', fontSize: '14px' }}>No forms submitted during this stay.</p> : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            {h.welcomePacket && (
                              <div style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ color: '#0d9488', fontSize: '14px', fontWeight: '500' }}>Welcome Packet</span>
                                <span style={{ color: '#71717a', fontSize: '13px' }}>{fmtFull(h.welcomePacket.created_at)}</span>
                              </div>
                            )}
                            {h.overnights.map(r => (
                              <div key={r.id} style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '10px 12px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                  <span style={{ color: '#c2410c', fontSize: '14px', fontWeight: '500' }}>Overnight Pass Request</span>
                                  <span style={{ fontSize: '13px', padding: '2px 8px', borderRadius: '10px', background: r.status === 'approved' ? '#dcfce7' : r.status === 'denied' ? '#fee2e2' : '#c9c9cf', color: r.status === 'approved' ? '#16a34a' : r.status === 'denied' ? '#dc2626' : '#52525b' }}>{r.status || 'pending'}</span>
                                </div>
                                <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 2px' }}>{fmt(r.departure_datetime || r.start_date)} → {fmt(r.return_datetime || r.end_date)}</p>
                                {r.reason && <p style={{ color: '#4b5563', fontSize: '13px', margin: 0 }}>Reason: {r.reason}</p>}
                              </div>
                            ))}
                          </div>
                        )
                      )}

                      {stayDetailModal.type === 'balance' && (
                        <>
                          <p style={{ color: '#52525b', fontSize: '13px', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px' }}>Charges</p>
                          {h.charges.length === 0 ? <p style={{ color: '#71717a', fontSize: '14px', marginBottom: '16px' }}>No charges during this stay.</p> : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '18px' }}>
                              {h.charges.map(c => (
                                <div key={c.id} style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <div>
                                    <span style={{ color: '#3f3f46', fontSize: '14px' }}>{c.description || c.charge_type || 'Charge'}</span>
                                    {c.due_date && <span style={{ color: '#71717a', fontSize: '13px', marginLeft: '8px' }}>Due {fmt(c.due_date)}</span>}
                                  </div>
                                  <span style={{ color: '#dc2626', fontSize: '14px', fontWeight: '600' }}>${parseFloat(c.amount || 0).toFixed(2)}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <p style={{ color: '#52525b', fontSize: '13px', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px' }}>Payments</p>
                          {h.payments.length === 0 ? <p style={{ color: '#71717a', fontSize: '14px' }}>No payments during this stay.</p> : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                              {h.payments.map(p => (
                                <div key={p.id} style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <div>
                                    <span style={{ color: '#3f3f46', fontSize: '14px' }}>{p.payment_method ? p.payment_method.charAt(0).toUpperCase() + p.payment_method.slice(1) : 'Payment'}</span>
                                    {p.payment_date && <span style={{ color: '#71717a', fontSize: '13px', marginLeft: '8px' }}>{fmt(p.payment_date)}</span>}
                                    {p.notes && <span style={{ color: '#4b5563', fontSize: '13px', marginLeft: '8px' }}>{p.notes}</span>}
                                  </div>
                                  <span style={{ color: '#16a34a', fontSize: '14px', fontWeight: '600' }}>${parseFloat(p.amount || 0).toFixed(2)}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {activeTab === 'meetings' && (
                <Card title="Meeting Records" full>
                  {meetingRecords.length === 0 ? <p style={{ color: '#4b5563', fontSize: '14px' }}>No meeting records yet.</p> : (
                    <>
                      <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
                        <div style={{ background: '#dbeafe', borderRadius: '8px', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span style={{ color: '#2563eb', fontSize: '18px', fontWeight: '700' }}>{meetingRecords.length}</span>
                          <span style={{ color: '#2563eb', fontSize: '14px', opacity: 0.8 }}>Total Meetings</span>
                        </div>
                      </div>
                      <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 12px 0' }}>Goal: 4 meetings per week. Current week expands automatically.</p>
                      {groupByWeek(meetingRecords).map(({ weekStart, entries }) => (
                        <MeetingWeek key={weekStart.toISOString()} weekStart={weekStart} entries={entries} />
                      ))}
                    </>
                  )}
                </Card>
              )}

              {activeTab === 'chores' && (
                <Card title="Chore Rotation" full>
                  {choreRecords.length === 0 ? <p style={{ color: '#4b5563', fontSize: '14px' }}>No chore assignments yet — set up the rotation from the house's Chores tab.</p> : (
                    <>
                      <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
                        <div style={{ background: '#dbeafe', borderRadius: '8px', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span style={{ color: '#2563eb', fontSize: '18px', fontWeight: '700' }}>
                            {choreRecords.filter(r => r.period_end >= new Date().toISOString().split('T')[0]).length}
                          </span>
                          <span style={{ color: '#2563eb', fontSize: '14px', opacity: 0.8 }}>Current Chore(s)</span>
                        </div>
                        <div style={{ background: '#dcfce7', borderRadius: '8px', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span style={{ color: '#16a34a', fontSize: '18px', fontWeight: '700' }}>
                            {choreRecords.reduce((sum, r) => sum + r.completed_dates.length, 0)}
                          </span>
                          <span style={{ color: '#16a34a', fontSize: '14px', opacity: 0.8 }}>Total Days Completed</span>
                        </div>
                      </div>
                      <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 12px 0' }}>
                        Chores are assigned and rotated from the house's Chores tab. Residents check theirs off daily from the portal.
                      </p>
                      {choreRecords.map(r => <ChorePeriodCard key={r.id} record={r} />)}
                    </>
                  )}
                </Card>
              )}

              {activeTab === 'medications' && (
                <MedicationsTab client={selected} setSelected={setSelected} setClients={setClients} />
              )}
              {activeTab === 'timeline' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <div>
                      <p style={{ ...st.sectionLabel, margin: 0 }}>Timeline</p>
                      {timelineTotal > 0 && <p style={{ color: '#52525b', fontSize: '14px', margin: '4px 0 0 0' }}>Showing {timeline.length} of {timelineTotal} entries</p>}
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button onClick={() => setShowTimelinePDFModal(true)} style={{ ...st.smallAddBtn, background: '#dcfce7', color: '#16a34a', border: '1px solid #bbf7d0' }}>⬇ Export PDF</button>
                      <button onClick={() => setShowAddEntry(!showAddEntry)} style={st.smallAddBtn}>{showAddEntry ? 'Cancel' : '+ Add Entry'}</button>
                    </div>
                  </div>
                  {showAddEntry && (
                    <div style={st.miniForm}>
                      <div style={{ marginBottom: '12px' }}>
                        <label style={sf.label}>Entry Type</label>
                        <select value={entryType} onChange={e => setEntryType(e.target.value)} style={sf.input}>
                          {ENTRY_TYPES.map(t => <option key={t}>{t}</option>)}
                        </select>
                      </div>
                      {entryType === 'UA' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Result</label>
                          <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                            {['Positive', 'Negative', 'Inconclusive', 'Refused'].map(opt => (
                              <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="ua_result" value={opt} checked={entryForm.ua_result === opt} onChange={() => setEntryForm(p => ({ ...p, ua_result: opt }))} />{opt}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'Crisis' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Severity</label>
                          <div style={{ display: 'flex', gap: '16px' }}>
                            {['Low', 'Medium', 'High'].map(sv => (
                              <label key={sv} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="severity" value={sv} checked={entryForm.severity === sv} onChange={() => setEntryForm(p => ({ ...p, severity: sv }))} />{sv}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'Infraction' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Severity</label>
                          <div style={{ display: 'flex', gap: '16px', marginBottom: '10px' }}>
                            {['Minor', 'Major', 'Serious'].map(sv => (
                              <label key={sv} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="infraction_severity" value={sv} checked={entryForm.severity === sv} onChange={() => setEntryForm(p => ({ ...p, severity: sv }))} />{sv}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {entryType === 'Meeting' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Meeting Name</label>
                          <input value={entryForm.meeting_name} onChange={e => setEntryForm(p => ({ ...p, meeting_name: e.target.value }))} style={sf.input} placeholder="e.g. New Beginnings, Ground Zero" />
                        </div>
                      )}
                      {entryType === 'Mood Check-In' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Mood Value (1–10): {entryForm.mood_value}</label>
                          <input type="range" min="1" max="10" value={entryForm.mood_value} onChange={e => setEntryForm(p => ({ ...p, mood_value: e.target.value }))} style={{ width: '100%' }} />
                        </div>
                      )}
                      {entryType === 'Check-In' && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Status</label>
                          <div style={{ display: 'flex', gap: '16px' }}>
                            {['Here', 'Not Here'].map(opt => (
                              <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>
                                <input type="radio" name="checkin" value={opt} checked={entryForm.checkin_status === opt} onChange={() => setEntryForm(p => ({ ...p, checkin_status: opt }))} />{opt}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      {(entryType === 'Meeting' || entryType === 'Check-In') && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Location</label>
                          <button type="button" onClick={dropPin}
                            style={{ ...sf.input, background: entryForm.pinDropped ? '#dcfce7' : '#ffffff', color: entryForm.pinDropped ? '#16a34a' : '#52525b', cursor: 'pointer', textAlign: 'left', border: entryForm.pinDropped ? '1px solid #0d9488' : '1px solid #b0b0b7' }}>
                            {entryForm.pinDropped ? '📍 Pin dropped' : '📍 Drop pin (uses your current location)'}
                          </button>
                        </div>
                      )}
                      {entryType === 'Weekly Reflection' && (
                        <WeeklyReflectionForm entryForm={entryForm} setEntryForm={setEntryForm} />
                      )}
                      {entryType === 'Weekly Check-In' && (
                        <>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>How many meetings did you go to in the past week?</label>
                            <input type="number" min="0" value={entryForm.wci_meetings} onChange={e => setEntryForm(p => ({ ...p, wci_meetings: e.target.value }))} style={sf.input} placeholder="Enter number" />
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>How many sponsor contacts in the past week? <span style={{ fontWeight: 400, color: '#6b7280' }}>(Only phone calls and in-person count)</span></label>
                            <input type="number" min="0" value={entryForm.wci_sponsor_contacts} onChange={e => setEntryForm(p => ({ ...p, wci_sponsor_contacts: e.target.value }))} style={sf.input} placeholder="Enter number" />
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>What step are you on?</label>
                            <select value={entryForm.wci_step} onChange={e => setEntryForm(p => ({ ...p, wci_step: e.target.value }))} style={sf.input}>
                              <option value="">Select a step</option>
                              {Array.from({ length: 12 }, (_, i) => String(i + 1)).map(n => <option key={n} value={n}>{n}</option>)}
                            </select>
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>Chore</label>
                            <input value={entryForm.wci_chore} onChange={e => setEntryForm(p => ({ ...p, wci_chore: e.target.value }))} style={sf.input} placeholder="Enter chore assignment" />
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>Did you complete your chores?</label>
                            <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                              {[['yes', 'Yes'], ['no', 'No']].map(([val, label]) => (
                                <button key={val} onClick={() => setEntryForm(p => ({ ...p, wci_chore_completed: val }))}
                                  style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontSize: '14px', fontWeight: '500',
                                    borderColor: entryForm.wci_chore_completed === val ? (val === 'yes' ? '#16a34a' : '#dc2626') : '#71717a',
                                    background: entryForm.wci_chore_completed === val ? (val === 'yes' ? '#dcfce7' : '#fee2e2') : 'transparent',
                                    color: entryForm.wci_chore_completed === val ? (val === 'yes' ? '#16a34a' : '#dc2626') : '#52525b',
                                  }}>
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>Are you employed?</label>
                            <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                              {[['yes', 'Yes'], ['no', 'No']].map(([val, label]) => (
                                <button key={val} onClick={() => setEntryForm(p => ({ ...p, wci_employed: val }))}
                                  style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontSize: '14px', fontWeight: '500',
                                    borderColor: entryForm.wci_employed === val ? '#2563eb' : '#71717a',
                                    background: entryForm.wci_employed === val ? '#dbeafe' : 'transparent',
                                    color: entryForm.wci_employed === val ? '#2563eb' : '#52525b',
                                  }}>
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                          {entryForm.wci_employed === 'yes' && (
                            <div style={{ marginBottom: '12px' }}>
                              <label style={sf.label}>Who is your employer?</label>
                              <input value={entryForm.wci_employer} onChange={e => setEntryForm(p => ({ ...p, wci_employer: e.target.value }))} style={sf.input} placeholder="Employer name" />
                            </div>
                          )}
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>If you are not paid in full for program fees, enter your plan for your next payment <span style={{ fontWeight: 400, color: '#6b7280' }}>(How much and when)</span></label>
                            <input value={entryForm.wci_payment_plan} onChange={e => setEntryForm(p => ({ ...p, wci_payment_plan: e.target.value }))} style={sf.input} placeholder="e.g. $135 on Friday" />
                          </div>
                          <div style={{ marginBottom: '12px' }}>
                            <label style={sf.label}>Weekly Reflection</label>
                            <textarea value={entryForm.wci_reflection} onChange={e => setEntryForm(p => ({ ...p, wci_reflection: e.target.value }))} style={{ ...sf.input, resize: 'vertical' }} rows={4} placeholder="Describe here any notes on how your week went" />
                          </div>
                        </>
                      )}
                      <div style={{ marginBottom: '12px' }}>
                        <label style={sf.label}>Author</label>
                        <input value={entryForm.author} readOnly style={{ ...sf.input, opacity: 0.7, cursor: 'not-allowed' }} />
                      </div>
                      {hasFullAccess && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Date &amp; time (optional — backdate)</label>
                          <input type="datetime-local" value={entryForm.backdate_at || ''} max={nowLocalInput()}
                            onChange={e => setEntryForm(p => ({ ...p, backdate_at: e.target.value }))} style={sf.input} />
                          <p style={{ color: '#71717a', fontSize: '12px', margin: '4px 0 0 0' }}>Leave blank to use right now. Only admin and upper management can backdate.</p>
                        </div>
                      )}
                      {entryType !== 'Weekly Check-In' && (
                      <div style={{ marginBottom: '12px' }}>
                        <label style={sf.label}>{entryType === 'Weekly Reflection' ? 'Additional notes (optional)' : 'Notes'}</label>
                        <textarea value={entryForm.notes} onChange={e => setEntryForm(p => ({ ...p, notes: e.target.value }))} style={{ ...sf.input, resize: 'vertical' }} rows={3} placeholder="Add any notes..." />
                      </div>
                      )}
                      {['UA', 'Check-In', 'General Note', 'Jobs Applied For', 'Infraction'].includes(entryType) && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={sf.label}>Photo (optional)</label>
                          <input type="file" accept="image/*" onChange={e => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = ev => setEntryForm(p => ({ ...p, photo_file: file, photo_preview: ev.target.result }));
                            reader.readAsDataURL(file);
                          }} style={{ color: '#52525b', fontSize: '14px', marginBottom: '8px', display: 'block' }} />
                          {entryForm.photo_preview && (
                            <div style={{ position: 'relative', display: 'inline-block' }}>
                              <img src={entryForm.photo_preview} alt="Preview" style={{ width: '100%', maxHeight: '180px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #b8b8bf' }} />
                              <button onClick={() => setEntryForm(p => ({ ...p, photo_file: null, photo_preview: null }))}
                                style={{ position: 'absolute', top: 4, right: 4, background: '#b22222', border: 'none', color: '#18181b', borderRadius: '50%', width: 22, height: 22, cursor: 'pointer', fontSize: '13px', fontWeight: '700' }}>×</button>
                            </div>
                          )}
                        </div>
                      )}
                      <button onClick={saveTimelineEntry} style={sf.confirmBtn}>Save Entry</button>
                    </div>
                  )}
                  {timelineLoading ? (
                    <p style={{ color: '#4b5563', fontSize: '14px' }}>Loading timeline...</p>
                  ) : timeline.length === 0 ? (
                    <p style={{ color: '#4b5563', fontSize: '14px' }}>No timeline entries yet.</p>
                  ) : (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        {timeline.map(entry => (
                          <div key={entry.id} style={{ ...st.timelineCard, ...(entry.entry_type === 'Infraction' ? { borderLeft: '3px solid #dc2626', background: '#fee2e2' } : {}) }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: entryColor(entry.entry_type), flexShrink: 0 }} />
                                <span style={{ color: '#18181b', fontSize: '14px', fontWeight: '500' }}>{entry.entry_type}</span>
                                {entry.meeting_name && <span style={{ color: '#2563eb', fontSize: '14px' }}>{entry.meeting_name}</span>}
                                {entry.event_name && <span style={{ color: '#2563eb', fontSize: '14px' }}>{entry.event_name}</span>}
                                {entry.mood_value && <span style={{ ...st.badge, background: '#ffedd5', color: '#c2410c' }}>Mood: {entry.mood_value}/10</span>}
                                {entry.severity && <span style={{ ...st.badge, background: entry.severity === 'High' || entry.severity === 'Serious' ? '#fee2e2' : entry.severity === 'Medium' || entry.severity === 'Major' ? '#ffedd5' : '#dcfce7', color: entry.severity === 'High' || entry.severity === 'Serious' ? '#dc2626' : entry.severity === 'Medium' || entry.severity === 'Major' ? '#c2410c' : '#16a34a' }}>{entry.severity}</span>}
                                {entry.source === 'house' && <span style={{ ...st.badge, background: '#dbeafe', color: '#2563eb', fontSize: '13px' }}>House</span>}
                                {entry.source === 'client' && <span style={{ ...st.badge, background: '#f3e8ff', color: '#9333ea', fontSize: '13px' }}>Self</span>}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span style={{ color: '#52525b', fontSize: '14px', whiteSpace: 'nowrap' }}>{formatDate(entry.created_at)}</span>
                                <button onClick={() => deleteTimelineEntry(entry.id)} style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#4b5563', borderRadius: '4px', padding: '2px 8px', fontSize: '14px', cursor: 'pointer' }}>×</button>
                              </div>
                            </div>
                            {entry.entry_type === 'Meeting'
                              ? <MeetingLocationSummary entryId={entry.id} fallbackLat={entry.latitude} fallbackLng={entry.longitude} fallbackTime={entry.created_at} />
                              : (entry.latitude && entry.longitude && <LocationPin entryId={entry.id} lat={entry.latitude} lng={entry.longitude} />)}
                            {entry.entry_type === 'Weekly Reflection'
                              ? <WeeklyReflectionCard entry={entry} />
                              : entry.entry_type === 'Weekly Check-In'
                              ? <WeeklyCheckInCard entry={entry} />
                              : splitPhotoNotes(entry.notes).text && <p style={{ color: '#52525b', fontSize: '14px', margin: '4px 0 0 0', lineHeight: '1.5' }}>{splitPhotoNotes(entry.notes).text}</p>}
                            <EntryPhotos photoUrl={entry.photo_url} extras={splitPhotoNotes(entry.notes).extras} onOpen={setLightboxUrl} />
                            {entry.author && <p style={{ color: '#52525b', fontSize: '14px', margin: '6px 0 0 0' }}>By {entry.author}</p>}
                          </div>
                        ))}
                      </div>
                      {hasMoreTimeline && (
                        <div style={{ textAlign: 'center', marginTop: '16px' }}>
                          <button onClick={() => fetchTimeline(selected.id, true)} disabled={timelineLoadingMore}
                            style={{ background: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '8px 20px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}>
                            {timelineLoadingMore ? 'Loading...' : `Load more (${timelineTotal - timeline.length} remaining)`}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

                {showTimelinePDFModal && (
                  <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000 }}
                    onClick={() => setShowTimelinePDFModal(false)}>
                    <div style={{ background: '#ffffff', borderRadius: '16px', padding: '28px', width: '100%', maxWidth: '440px', border: '1px solid #c9c9cf' }}
                      onClick={e => e.stopPropagation()}>
                      <h3 style={{ color: '#18181b', margin: '0 0 4px 0', fontSize: '18px' }}>Generate Timeline PDF</h3>
                      <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 20px 0' }}>Choose a date range and optional event type filter.</p>
                      <p style={{ color: '#52525b', fontSize: '13px', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px 0' }}>Common Ranges</p>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '20px' }}>
                        {[
                          { label: 'Last 7 Days', days: 7 },
                          { label: 'This Week', week: true },
                          { label: 'Last 30 Days', days: 30 },
                          { label: 'This Month', month: true },
                          { label: 'Last Month', lastMonth: true },
                          { label: 'All Time', all: true },
                        ].map(opt => {
                          const today = new Date();
                          let start = '', end = '';
                          if (opt.days) { const d = new Date(today); d.setDate(d.getDate() - opt.days); start = d.toISOString().slice(0,10); end = today.toISOString().slice(0,10); }
                          else if (opt.week) { const d = new Date(today); d.setDate(d.getDate() - (d.getDay() || 7) + 1); start = d.toISOString().slice(0,10); end = today.toISOString().slice(0,10); }
                          else if (opt.month) { start = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0,10); end = today.toISOString().slice(0,10); }
                          else if (opt.lastMonth) { const d = new Date(today.getFullYear(), today.getMonth() - 1, 1); start = d.toISOString().slice(0,10); end = new Date(today.getFullYear(), today.getMonth(), 0).toISOString().slice(0,10); }
                          else if (opt.all) { start = ''; end = ''; }
                          const active = pdfRange.startDate === start && pdfRange.endDate === end;
                          return <button key={opt.label} onClick={() => setPdfRange(p => ({ ...p, startDate: start, endDate: end }))}
                            style={{ padding: '6px 12px', borderRadius: '20px', border: `1px solid ${active ? '#16a34a' : '#b0b0b7'}`, background: active ? '#dcfce7' : 'transparent', color: active ? '#16a34a' : '#52525b', fontSize: '14px', cursor: 'pointer' }}>{opt.label}</button>;
                        })}
                      </div>
                      <label style={{ color: '#52525b', fontSize: '14px', display: 'block', marginBottom: '6px' }}>Start Date</label>
                      <input type="date" value={pdfRange.startDate} onChange={e => setPdfRange(p => ({ ...p, startDate: e.target.value }))}
                        style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 12px', color: '#18181b', fontSize: '14px', marginBottom: '14px', boxSizing: 'border-box' }} />
                      <label style={{ color: '#52525b', fontSize: '14px', display: 'block', marginBottom: '6px' }}>End Date <span style={{ color: '#71717a' }}>(optional)</span></label>
                      <input type="date" value={pdfRange.endDate} onChange={e => setPdfRange(p => ({ ...p, endDate: e.target.value }))}
                        style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 12px', color: '#18181b', fontSize: '14px', marginBottom: '14px', boxSizing: 'border-box' }} />
                      <label style={{ color: '#52525b', fontSize: '14px', display: 'block', marginBottom: '6px' }}>Event Type <span style={{ color: '#71717a' }}>(optional)</span></label>
                      <select value={pdfRange.eventType} onChange={e => setPdfRange(p => ({ ...p, eventType: e.target.value }))}
                        style={{ width: '100%', background: '#f7f7f9', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '8px 12px', color: '#18181b', fontSize: '14px', marginBottom: '20px', boxSizing: 'border-box' }}>
                        <option value="All">All Event Types</option>
                        {['UA', 'Crisis', 'Infraction', 'Meeting', 'Chores', 'Mood Check-In', 'Check-In', 'General Note', 'Jobs Applied For', 'Weekly Check-In', 'Weekly Reflection', 'House Check-In', 'Batch UA', 'Event Attendance'].map(t => <option key={t}>{t}</option>)}
                      </select>
                      <div style={{ display: 'flex', gap: '10px' }}>
                        <button onClick={() => setShowTimelinePDFModal(false)}
                          style={{ flex: 1, padding: '10px', borderRadius: '8px', border: '1px solid #b8b8bf', background: 'transparent', color: '#52525b', fontSize: '14px', cursor: 'pointer' }}>Cancel</button>
                        <button onClick={() => {
                          const img = new Image();
                          img.crossOrigin = 'anonymous';
                          img.onload = () => {
                            const canvas = document.createElement('canvas');
                            canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
                            canvas.getContext('2d').drawImage(img, 0, 0);
                            generateTimelinePDF(selected, pdfRange.startDate, pdfRange.endDate, pdfRange.eventType, canvas.toDataURL('image/jpeg'));
                          };
                          img.onerror = () => generateTimelinePDF(selected, pdfRange.startDate, pdfRange.endDate, pdfRange.eventType, null);
                          img.src = klLogo;
                          setShowTimelinePDFModal(false);
                        }}
                          style={{ flex: 2, padding: '10px', borderRadius: '8px', border: '1px solid #16a34a', background: '#dcfce7', color: '#16a34a', fontSize: '14px', fontWeight: '600', cursor: 'pointer' }}>Generate PDF</button>
                      </div>
                    </div>
                  </div>
                )}

              {activeTab === 'stays' && (
                <Card title="Stay History" full>
                  {staysLoading ? (
                    <p style={{ color: '#4b5563', fontSize: '14px' }}>Loading stay history...</p>
                  ) : stays.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '30px 0' }}>
                      <p style={{ color: '#52525b', fontSize: '14px', margin: 0 }}>No previous stays recorded.</p>
                      <p style={{ color: '#4b5563', fontSize: '14px', margin: '6px 0 0 0' }}>Stay history is saved automatically when a client is discharged.</p>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', flexWrap: 'wrap' }}>
                        <div style={{ background: '#dbeafe', borderRadius: '8px', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span style={{ color: '#2563eb', fontSize: '20px', fontWeight: '700' }}>{stays.length}</span>
                          <span style={{ color: '#2563eb', fontSize: '14px', opacity: 0.8 }}>Total Stays</span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        {stays.map((stay, i) => {
                          const lengthDays = stay.start_date && stay.discharge_date
                            ? Math.round((new Date(stay.discharge_date) - new Date(stay.start_date)) / (1000 * 60 * 60 * 24))
                            : null;
                          const balance = parseFloat(stay.balance_at_discharge) || 0;
                          return (
                            <div key={stay.id} style={{ background: '#ffffff', borderRadius: '12px', border: '1px solid #c9c9cf', overflow: 'hidden' }}>
                              <div
                                onClick={() => {
                                  const isOpen = expandedStay === stay.id;
                                  setExpandedStay(isOpen ? null : stay.id);
                                  if (!isOpen) loadStayHistory(stay, selected);
                                }}
                                style={{ padding: '12px 16px', borderBottom: '1px solid #c9c9cf', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                  <span style={{ color: '#71717a', fontSize: '13px', transform: expandedStay === stay.id ? 'rotate(0deg)' : 'rotate(-90deg)', display: 'inline-block', transition: 'transform 0.2s' }}>▾</span>
                                  <span style={{ color: '#18181b', fontSize: '14px', fontWeight: '600' }}>Stay #{stays.length - i}</span>
                                  {stay.house_name && <span style={{ ...st.badge, background: '#dbeafe', color: '#2563eb' }}>{stay.house_name}</span>}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }} onClick={e => e.stopPropagation()}>
                                  {lengthDays !== null && <span style={{ fontSize: '14px', color: '#52525b' }}>{lengthDays} day{lengthDays !== 1 ? 's' : ''}</span>}
                                  <button
                                    onClick={() => {
                                      const img = new Image();
                                      img.crossOrigin = 'anonymous';
                                      img.onload = async () => {
                                        const canvas = document.createElement('canvas');
                                        canvas.width = img.naturalWidth;
                                        canvas.height = img.naturalHeight;
                                        canvas.getContext('2d').drawImage(img, 0, 0);
                                        // Fetch discharge photos for this stay
                                        const { data: photoFiles } = await supabase.storage.from('discharge-photos').list(`discharge/${selected.id}/${stay.id}`);
                                        const rawPhotoUrls = (photoFiles || []).map(f => supabase.storage.from('discharge-photos').getPublicUrl(`discharge/${selected.id}/${stay.id}/${f.name}`).data.publicUrl);
                                        // Compress each photo before embedding so the saved PDF stays a
                                        // reasonable size no matter how large the original uploads were.
                                        const photoUrls = await Promise.all(rawPhotoUrls.map(u => compressPhotoForPDF(u)));
                                        generateDischargePDF(stay, selected, canvas.toDataURL('image/jpeg'), photoUrls);
                                      };
                                      img.onerror = () => generateDischargePDF(stay, selected, null);
                                      img.src = klLogo;
                                    }}
                                    style={{ padding: '5px 12px', background: '#dcfce7', border: '1px solid #2a5a2a', borderRadius: '6px', color: '#16a34a', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}
                                  >
                                    ⬇ Discharge Sheet
                                  </button>
                                  <button
                                    onClick={async () => {
                                      // Use loadStayHistory's return value directly instead of
                                      // re-reading the `stayHistory` state variable right after
                                      // awaiting it: setState from inside loadStayHistory doesn't
                                      // update this closure's `stayHistory` until the next render,
                                      // so this always saw the stale (pre-load) value and silently
                                      // fell through to an all-empty report on the very first click
                                      // for any given stay — which is every report, since each stay
                                      // is only ever generated once. This was the actual cause of
                                      // every "No charges / No timeline entries" result so far.
                                      let h = stayHistory[stay.id];
                                      if (!h) { h = await loadStayHistory(stay, selected); }
                                      const img = new Image();
                                      img.crossOrigin = 'anonymous';
                                      img.onload = () => {
                                        const canvas = document.createElement('canvas');
                                        canvas.width = img.naturalWidth;
                                        canvas.height = img.naturalHeight;
                                        canvas.getContext('2d').drawImage(img, 0, 0);
                                        generateStayHistoryPDF(stay, selected, h || { timeline: [], overnights: [], welcomePacket: null, checkIns: [], charges: [], payments: [] }, canvas.toDataURL('image/jpeg'));
                                      };
                                      img.onerror = () => generateStayHistoryPDF(stay, selected, h || { timeline: [], overnights: [], welcomePacket: null, checkIns: [], charges: [], payments: [] }, null);
                                      img.src = klLogo;
                                    }}
                                    style={{ padding: '5px 12px', background: '#dbeafe', border: '1px solid #bfdbfe', borderRadius: '6px', color: '#2563eb', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}
                                  >
                                    ⬇ Stay History
                                  </button>
                                  {isAdmin && (
                                    <button
                                      onClick={async () => {
                                        if (!window.confirm('Delete this stay record? This cannot be undone.')) return;
                                        await supabase.from('client_stays').delete().eq('id', stay.id);
                                        setStays(prev => prev.filter(s => s.id !== stay.id));
                                      }}
                                      style={{ padding: '5px 12px', background: '#fee2e2', border: '1px solid #fecaca', borderRadius: '6px', color: '#dc2626', fontSize: '13px', cursor: 'pointer', fontWeight: '500' }}
                                    >
                                      🗑 Delete
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div style={{ padding: '12px 16px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                                <div>
                                  <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 3px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Move-in</p>
                                  <p style={{ fontSize: '14px', color: '#3f3f46', margin: 0 }}>{formatDateFull(stay.start_date)}</p>
                                </div>
                                <div>
                                  <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 3px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Discharge</p>
                                  <p style={{ fontSize: '14px', color: '#3f3f46', margin: 0 }}>{formatDateFull(stay.discharge_date)}</p>
                                </div>
                                <div>
                                  <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 3px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Reason</p>
                                  <p style={{ fontSize: '14px', color: '#3f3f46', margin: 0 }}>{stay.discharge_reason || '—'}</p>
                                </div>
                                <div>
                                  <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 3px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Balance at discharge</p>
                                  <p style={{ fontSize: '14px', fontWeight: '600', margin: 0, color: balance > 0 ? '#dc2626' : balance < 0 ? '#16a34a' : '#52525b' }}>
                                    {balance > 0 ? `$${balance.toFixed(2)} owed` : balance < 0 ? `$${Math.abs(balance).toFixed(2)} credit` : '$0.00'}
                                  </p>
                                </div>
                                {stay.discharge_notes && (
                                  <div style={{ gridColumn: 'span 2' }}>
                                    <p style={{ fontSize: '14px', color: '#52525b', margin: '0 0 3px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Notes</p>
                                    <p style={{ fontSize: '14px', color: '#52525b', margin: 0, lineHeight: 1.5 }}>{stay.discharge_notes}</p>
                                  </div>
                                )}
                                {stay.discharged_by && (
                                  <div style={{ gridColumn: 'span 2' }}>
                                    <p style={{ fontSize: '14px', color: '#4b5563', margin: 0 }}>Discharged by {stay.discharged_by}</p>
                                  </div>
                                )}
                                {(stay.not_allowed_back || stay.needs_review_before_readmit) && (
                                  <div style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px' }}>
                                    {stay.not_allowed_back && (
                                      <span style={{ padding: '4px 10px', background: '#fee2e2', border: '1px solid #fecaca', borderRadius: '6px', color: '#dc2626', fontSize: '13px', fontWeight: '600', display: 'inline-block' }}>
                                        🚫 Not allowed back
                                      </span>
                                    )}
                                    {stay.needs_review_before_readmit && (
                                      <span style={{ padding: '4px 10px', background: '#ffedd5', border: '1px solid #92400e', borderRadius: '6px', color: '#c2410c', fontSize: '13px', fontWeight: '600', display: 'inline-block' }}>
                                        ⚠️ Needs upper management review before re-admitting
                                      </span>
                                    )}
                                  </div>
                                )}
                                <StayPhotos clientId={selected.id} stayId={stay.id} />
                              </div>

                              {expandedStay === stay.id && (() => {
                                const h = stayHistory[stay.id];
                                const loading = stayHistoryLoading[stay.id];
                                if (loading) return <div style={{ padding: '16px', borderTop: '1px solid #c9c9cf', color: '#4b5563', fontSize: '14px' }}>Loading history...</div>;
                                if (!h) return null;

                                const totalCharged = h.charges.reduce((s, c) => s + parseFloat(c.amount || 0), 0);
                                const totalPaid = h.payments.reduce((s, p) => s + parseFloat(p.amount || 0), 0);

                                const noHistory = h.timeline.length === 0 && h.checkIns.length === 0 && h.overnights.length === 0 && !h.welcomePacket && h.charges.length === 0 && h.payments.length === 0;

                                return (
                                  <div style={{ borderTop: '1px solid #c9c9cf', padding: '16px', background: '#ffffff' }}>
                                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '20px' }}>
                                      {[
                                        { label: 'Timeline Entries', val: h.timeline.length, color: '#7c3aed', modal: 'timeline' },
                                        { label: 'Check-Ins', val: h.checkIns.length, color: '#2563eb', modal: 'checkins' },
                                        { label: 'Forms Submitted', val: h.overnights.length + (h.welcomePacket ? 1 : 0), color: '#c2410c', modal: 'forms' },
                                        { label: 'Balance at Discharge', val: '$' + (totalCharged - totalPaid).toFixed(2), color: (totalCharged - totalPaid) > 0 ? '#dc2626' : '#16a34a', modal: 'balance' },
                                      ].map(s => (
                                        <div key={s.label} onClick={() => setStayDetailModal({ stayId: stay.id, type: s.modal })}
                                          style={{ background: '#ffffff', border: '1px solid #d4d4da', borderRadius: '8px', padding: '8px 12px', cursor: 'pointer' }}
                                          onMouseEnter={e => e.currentTarget.style.borderColor = '#b0b0b7'}
                                          onMouseLeave={e => e.currentTarget.style.borderColor = '#d4d4da'}>
                                          <div style={{ color: s.color, fontSize: '15px', fontWeight: '700' }}>{s.val}</div>
                                          <div style={{ color: '#71717a', fontSize: '12px' }}>{s.label}</div>
                                        </div>
                                      ))}
                                    </div>

                                    {noHistory && <p style={{ color: '#71717a', fontSize: '14px', textAlign: 'center', padding: '16px 0' }}>No history found for this stay.</p>}
                                  </div>
                                );
                              })()}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </Card>
              )}

              {activeTab === 'forms' && (
                <ClientFormsTab client={selected} />
              )}

              {activeTab === 'application' && (
                <ClientApplicationView client={selected} />
              )}

              {activeTab === 'notes' && (
                <Card title="Staff notes" full>
                  <textarea defaultValue={selected.client_notes || ''} onBlur={saveNotes} placeholder="Add staff notes here..."
                    style={{ width: '100%', backgroundColor: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '12px 14px', color: '#18181b', fontSize: '14px', lineHeight: '1.6', resize: 'vertical', boxSizing: 'border-box', minHeight: '220px', outline: 'none', fontFamily: "'Inter', 'system-ui', sans-serif" }} />
                  <p style={{ color: '#52525b', fontSize: '14px', marginTop: '8px' }}>Changes save automatically when you click away.</p>
                </Card>
              )}

              {activeTab === 'payments' && (
                <Card title="Payments" full>
                  <ClientPayments client={selected} onPaymentChange={() => fetchClientBalance(selected.id)} />
                </Card>
              )}

              {activeTab === 'documents' && (
                <ClientDocumentsTab client={selected} />
              )}

              {/* Delete button at bottom — admin only */}
              {isAdmin && (
                <div style={{ padding: '20px 0 8px', display: 'flex', justifyContent: 'center' }}>
                  <button onClick={() => deleteClient(selected)}
                    style={{ background: 'transparent', border: '1px solid #fee2e2', color: '#71717a', fontSize: '12px', padding: '4px 12px', borderRadius: '6px', cursor: 'pointer', letterSpacing: '0.5px' }}>
                    🗑 Delete Client
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Photo Lightbox */}
      {lightboxUrl && (
        <div onClick={() => setLightboxUrl(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ position: 'relative', maxWidth: '90vw', maxHeight: '90vh' }}>
            <img src={lightboxUrl} alt="" style={{ maxWidth: '100%', maxHeight: '90vh', borderRadius: '10px', objectFit: 'contain' }} />
            <button onClick={() => setLightboxUrl(null)}
              style={{ position: 'absolute', top: -14, right: -14, background: '#b22222', border: 'none', color: '#18181b', borderRadius: '50%', width: 30, height: 30, fontSize: '16px', fontWeight: '700', cursor: 'pointer' }}>×</button>
          </div>
        </div>
      )}

      {moveHouseModal && (
        <MoveHouseModal
          client={moveHouseModal}
          houses={houses}
          onClose={() => setMoveHouseModal(null)}
          onSuccess={(newHouseId, newHouseName) => {
            const movedClient = moveHouseModal;
            setMoveHouseModal(null);
            fetchClients();
            if (onBackToHouses) {
              // We got to this client's profile from a house — go back there
              // (it will reopen to the same house) instead of dropping to the flat client list.
              onBackToHouses();
            } else {
              setSelected({ ...movedClient, house_id: newHouseId, house_name: newHouseName });
            }
          }}
        />
      )}

      {statusModal && (
        <div style={{ ...st.overlay, zIndex: 2000 }} onClick={() => setStatusModal(null)}>
          <div style={{ ...st.modal, maxWidth: '420px', marginTop: '120px' }} onClick={e => e.stopPropagation()}>
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #c9c9cf' }}>
              <h3 style={{ color: '#18181b', margin: 0, fontSize: '16px' }}>Move to {statusModal.newStatus}</h3>
              <p style={{ color: '#4b5563', fontSize: '14px', margin: '4px 0 0 0' }}>{statusModal.client.full_name}</p>
            </div>
            <div style={{ padding: '20px 24px' }}>
              {statusModal.newStatus === 'Waiting List' && (
                <>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Select waiting list</label>
                    <select value={statusForm.list_type} onChange={e => setStatusForm(p => ({ ...p, list_type: e.target.value }))} style={sf.input}>
                      {LISTS.map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Ready date (when are they ready to move in?)</label>
                    <input type="date" value={statusForm.ready_date || ''} onChange={e => setStatusForm(p => ({ ...p, ready_date: e.target.value }))} style={sf.input} />
                  </div>
                </>
              )}
              {statusModal.newStatus === 'Pending' && (
                <>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Assign to house</label>
                    <select value={statusForm.house_id} onChange={e => setStatusForm(p => ({ ...p, house_id: e.target.value }))} style={sf.input}>
                      <option value="">Select a house</option>
                      {houses.map(h => <option key={h.id} value={h.id}>{h.name} ({h.type})</option>)}
                    </select>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Expected move-in date (optional)</label>
                    <input type="date" value={statusForm.expected_move_in_date || ''} onChange={e => setStatusForm(p => ({ ...p, expected_move_in_date: e.target.value }))} style={sf.input} />
                  </div>
                </>
              )}
              {statusModal.newStatus === 'Active' && (
                <>
                  {!statusModal.client.house_id ? (
                    <div style={{ marginBottom: '16px' }}>
                      <label style={sf.label}>Assign to house</label>
                      <select value={statusForm.house_id} onChange={e => setStatusForm(p => ({ ...p, house_id: e.target.value }))} style={sf.input}>
                        <option value="">Select a house</option>
                        {houses.map(h => <option key={h.id} value={h.id}>{h.name} ({h.type})</option>)}
                      </select>
                    </div>
                  ) : (
                    <div style={{ marginBottom: '16px' }}>
                      <div style={{ padding: '10px 12px', background: '#dbeafe', borderRadius: '8px', border: '1px solid #bfdbfe', marginBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: '14px', color: '#2563eb' }}>🏠 Already assigned: <span style={{ color: '#3f3f46' }}>{statusModal.client.house_name || 'Assigned house'}</span></span>
                        <button
                          onClick={() => setStatusForm(p => ({ ...p, changingHouse: !p.changingHouse, house_id: p.changingHouse ? statusModal.client.house_id : '' }))}
                          style={{ fontSize: '13px', color: '#2563eb', background: 'transparent', border: '1px solid #dbeafe', borderRadius: '6px', padding: '3px 10px', cursor: 'pointer' }}>
                          {statusForm.changingHouse ? 'Keep current' : 'Change house'}
                        </button>
                      </div>
                      {statusForm.changingHouse && (
                        <select value={statusForm.house_id} onChange={e => setStatusForm(p => ({ ...p, house_id: e.target.value }))} style={sf.input}>
                          <option value="">Select a house</option>
                          {houses.map(h => <option key={h.id} value={h.id}>{h.name} ({h.type})</option>)}
                        </select>
                      )}
                    </div>
                  )}
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Room Type *</label>
                    <select value={statusForm.room_type || statusModal.client.room_type || 'Double'} onChange={e => setStatusForm(p => ({ ...p, room_type: e.target.value }))} style={sf.input}>
                      <option value="Single">Single — $160/week</option>
                      <option value="Double">Double — $135/week</option>
                      <option value="Houseperson">Houseperson — $110/week</option>
                      <option value="Live-Out">Live-Out — $35/week</option>
                    </select>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Move-in date</label>
                    <input type="date" value={statusForm.move_in_date} onChange={e => setStatusForm(p => ({ ...p, move_in_date: e.target.value }))} style={sf.input} />
                  </div>
                  <div style={{ marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <input
                      type="checkbox"
                      id="early_admission"
                      checked={statusForm.early_admission || false}
                      onChange={e => setStatusForm(p => ({ ...p, early_admission: e.target.checked }))}
                      style={{ width: '16px', height: '16px', accentColor: '#b22222', cursor: 'pointer' }}
                    />
                    <label htmlFor="early_admission" style={{ ...sf.label, margin: 0, cursor: 'pointer' }}>
                      ⭐ Early Admission
                    </label>
                  </div>
                  <div style={{ background: '#f7f7f9', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px' }}>
                    <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 6px 0' }}>This will:</p>
                    <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 4px 0' }}>✓ Set status to <strong>Active</strong> with the selected move-in date</p>
                    <p style={{ color: '#3f3f46', fontSize: '14px', margin: '0 0 4px 0' }}>✓ Create a <strong>$150 move-in fee</strong> charge</p>
                    <p style={{ color: '#3f3f46', fontSize: '14px', margin: 0 }}>✓ Weekly charges start next Sunday</p>
                  </div>
                </>
              )}
              {statusModal.newStatus === 'Discharged' && (
                <>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Reason for discharge *</label>
                    <select value={statusForm.discharge_reason} onChange={e => setStatusForm(p => ({ ...p, discharge_reason: e.target.value }))} style={sf.input}>
                      <option value="">Select reason</option>
                      <option>Move to Rent/Own Personal Home</option>
                      <option>Move to Other Recovery House</option>
                      <option>Move to Other Supportive Housing</option>
                      <option>Return to Treatment</option>
                      <option>Return to Use</option>
                      <option>Asked to Leave</option>
                      <option>Incarceration</option>
                      <option>Graduate</option>
                      <option>Unknown</option>
                      <option>Other</option>
                    </select>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Was this a successful discharge? *</label>
                    <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                      {['yes', 'no'].map(v => (
                        <button key={v} onClick={() => setStatusForm(p => ({ ...p, successful_discharge: v }))}
                          style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontSize: '14px', fontWeight: '500',
                            borderColor: statusForm.successful_discharge === v ? (v === 'yes' ? '#16a34a' : '#dc2626') : '#4b5563',
                            background: statusForm.successful_discharge === v ? (v === 'yes' ? '#dcfce7' : '#fee2e2') : 'transparent',
                            color: statusForm.successful_discharge === v ? (v === 'yes' ? '#16a34a' : '#dc2626') : '#52525b',
                          }}>
                          {v === 'yes' ? 'Yes' : 'No'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Date of discharge</label>
                    <input type="date" value={statusForm.discharge_date || ''} onChange={e => setStatusForm(p => ({ ...p, discharge_date: e.target.value }))} style={sf.input} />
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Type of discharge</label>
                    <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                      {['Complete', 'Incomplete'].map(v => (
                        <button key={v} onClick={() => setStatusForm(p => ({ ...p, discharge_type: v }))}
                          style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontSize: '14px', fontWeight: '500',
                            borderColor: statusForm.discharge_type === v ? '#2563eb' : '#4b5563',
                            background: statusForm.discharge_type === v ? '#dbeafe' : 'transparent',
                            color: statusForm.discharge_type === v ? '#2563eb' : '#52525b',
                          }}>
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>UA at discharge</label>
                    <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                      {['Positive', 'Negative', 'N/A'].map(v => (
                        <button key={v} onClick={() => setStatusForm(p => ({ ...p, ua_at_discharge: v }))}
                          style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontSize: '14px', fontWeight: '500',
                            borderColor: statusForm.ua_at_discharge === v ? '#2563eb' : '#4b5563',
                            background: statusForm.ua_at_discharge === v ? '#dbeafe' : 'transparent',
                            color: statusForm.ua_at_discharge === v ? '#2563eb' : '#52525b',
                          }}>
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Did client give two-week notice?</label>
                    <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                      {['Yes', 'No'].map(v => (
                        <button key={v} onClick={() => setStatusForm(p => ({ ...p, two_week_notice: v }))}
                          style={{ flex: 1, padding: '9px', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontSize: '14px', fontWeight: '500',
                            borderColor: statusForm.two_week_notice === v ? '#2563eb' : '#4b5563',
                            background: statusForm.two_week_notice === v ? '#dbeafe' : 'transparent',
                            color: statusForm.two_week_notice === v ? '#2563eb' : '#52525b',
                          }}>
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Discharge notes</label>
                    <textarea value={statusForm.discharge_notes} onChange={e => setStatusForm(p => ({ ...p, discharge_notes: e.target.value }))} style={{ ...sf.input, resize: 'vertical' }} rows={4} placeholder="Add any details about why the client was discharged..." />
                  </div>
                  <div style={{ marginBottom: '12px', padding: '12px 14px', background: '#ffffff', borderRadius: '8px', border: '1px solid #d4d4da' }}>
                    <p style={{ margin: '0 0 10px', fontSize: '13px', color: '#71717a', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Flags</p>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', marginBottom: '10px' }}>
                      <input type="checkbox" checked={statusForm.not_allowed_back || false}
                        onChange={e => setStatusForm(p => ({ ...p, not_allowed_back: e.target.checked }))}
                        style={{ width: '16px', height: '16px', accentColor: '#b22222', cursor: 'pointer' }} />
                      <span style={{ fontSize: '14px', color: statusForm.not_allowed_back ? '#dc2626' : '#52525b', fontWeight: statusForm.not_allowed_back ? '600' : '400' }}>
                        🚫 Not allowed back
                      </span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
                      <input type="checkbox" checked={statusForm.needs_review_before_readmit || false}
                        onChange={e => setStatusForm(p => ({ ...p, needs_review_before_readmit: e.target.checked }))}
                        style={{ width: '16px', height: '16px', accentColor: '#c2410c', cursor: 'pointer' }} />
                      <span style={{ fontSize: '14px', color: statusForm.needs_review_before_readmit ? '#c2410c' : '#52525b', fontWeight: statusForm.needs_review_before_readmit ? '600' : '400' }}>
                        ⚠️ Needs reviewed by upper management before re-admitting
                      </span>
                    </label>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={sf.label}>Discharge photos (optional)</label>
                    <input type="file" accept="image/*" multiple
                      onChange={e => {
                        const newFiles = Array.from(e.target.files);
                        setStatusForm(p => ({ ...p, discharge_photos: [...(p.discharge_photos || []), ...newFiles] }));
                        e.target.value = ''; // reset so picking the same file again still works
                      }}
                      style={{ ...sf.input, padding: '8px', cursor: 'pointer' }} />
                    <p style={{ fontSize: '12px', color: '#9ca3af', margin: '6px 0 0 0' }}>You can upload photos one at a time — each one adds to the list below instead of replacing it.</p>
                    {statusForm.discharge_photos?.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '10px' }}>
                        {statusForm.discharge_photos.map((file, i) => {
                          if (!file._previewUrl) file._previewUrl = URL.createObjectURL(file);
                          return (
                            <div key={file._previewUrl} style={{ position: 'relative', width: '84px', height: '84px' }}>
                              <img src={file._previewUrl} alt={file.name}
                                style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '6px', border: '1px solid #c9c9cf' }} />
                              <button type="button"
                                onClick={() => setStatusForm(p => ({ ...p, discharge_photos: p.discharge_photos.filter((_, idx) => idx !== i) }))}
                                title="Remove photo"
                                style={{ position: 'absolute', top: '-6px', right: '-6px', width: '20px', height: '20px', borderRadius: '50%', background: '#dc2626', color: '#fff', border: '1px solid #fff', cursor: 'pointer', fontSize: '12px', lineHeight: '18px', padding: 0 }}>
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
              {!['Waiting List', 'Pending', 'Active', 'Discharged'].includes(statusModal.newStatus) && (
                <p style={{ color: '#52525b', fontSize: '14px', margin: '0 0 16px 0' }}>This will update the client's status to {statusModal.newStatus}.</p>
              )}
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button onClick={() => setStatusModal(null)} style={sf.cancelBtn}>Cancel</button>
                <button onClick={confirmStatusChange} disabled={confirmingStatus} style={{ ...sf.confirmBtn, opacity: confirmingStatus ? 0.6 : 1, cursor: confirmingStatus ? 'not-allowed' : 'pointer' }}>
                  {confirmingStatus ? 'Saving...' : 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Card({ title, children, full, action }) {
  return (
    <div style={{ background: '#f7f7f9', border: '1px solid #c9c9cf', borderRadius: '12px', padding: '14px 16px', gridColumn: full ? '1 / -1' : undefined }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
        <p style={{ fontSize: '14px', fontWeight: '500', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em', margin: 0 }}>{title}</p>
        {action && action}
      </div>
      {children}
    </div>
  );
}

const st = {
  page: { padding: '32px', fontFamily: "'Inter', 'system-ui', sans-serif", color: '#18181b' },
  header: { marginBottom: '24px' },
  title: { fontSize: '24px', fontWeight: '700', margin: 0 },
  sub: { color: '#4b5563', fontSize: '14px', margin: '4px 0 0 0' },
  toolbar: { display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '20px' },
  search: { width: '100%', maxWidth: '360px', backgroundColor: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 14px', color: '#18181b', fontSize: '14px' },
  viewToggleWrap: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  filters: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  filterBtn: { padding: '6px 14px', borderRadius: '20px', border: '1px solid #b8b8bf', background: 'transparent', color: '#52525b', fontSize: '14px', cursor: 'pointer' },
  filterActive: { background: '#fee2e2', borderColor: '#b22222', color: '#b22222' },
  table: { background: '#f7f7f9', borderRadius: '12px', overflow: 'hidden', border: '1px solid #c9c9cf' },
  tableHeader: { display: 'flex', padding: '12px 16px', borderBottom: '2px solid #fee2e2', fontSize: '14px', color: '#4b5563', fontWeight: '500', textTransform: 'uppercase', letterSpacing: '0.05em' },
  row: { display: 'flex', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid #cfcfd4', cursor: 'pointer' },
  badge: { fontSize: '14px', padding: '3px 8px', borderRadius: '20px', fontWeight: '500' },
  overlay: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '24px 16px', zIndex: 1000, overflowY: 'auto' },
  modal: { background: '#ffffff', borderRadius: '16px', border: '1px solid #c9c9cf', width: '100%', maxWidth: '860px', overflow: 'hidden' },
  modalHeader: { display: 'flex', alignItems: 'flex-start', gap: '14px', padding: '16px 20px', borderBottom: '2px solid #fee2e2' },
  modalName: { fontSize: '18px', fontWeight: '500', margin: 0, color: '#18181b' },
  modalSub: { fontSize: '14px', color: '#4b5563', margin: '2px 0 0 0' },
  badges: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px', alignItems: 'center' },
  closeBtn: { width: '30px', height: '30px', borderRadius: '50%', border: '1px solid #b8b8bf', background: 'transparent', cursor: 'pointer', color: '#52525b', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  tabs: { display: 'flex', borderBottom: '1px solid #c9c9cf', padding: '0 20px', overflowX: 'visible' },
  tab: { padding: '10px 14px', fontSize: '14px', cursor: 'pointer', color: '#4b5563', background: 'transparent', border: 'none', borderBottom: '2px solid transparent', whiteSpace: 'nowrap', flexShrink: 0 },
  tabActive: { color: '#18181b', borderBottomColor: '#b22222' },
  modalBody: { padding: '20px', maxHeight: '520px', overflowY: 'auto' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' },
  sectionLabel: { fontSize: '14px', fontWeight: '500', color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 12px 0' },
  timelineCard: { background: '#f7f7f9', borderRadius: '10px', padding: '12px 14px', border: '1px solid #c9c9cf' },
  miniForm: { background: '#f7f7f9', borderRadius: '10px', padding: '14px 16px', marginBottom: '16px', border: '1px solid #c9c9cf' },
  smallAddBtn: { backgroundColor: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '6px 14px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' },
  pagination: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', marginTop: '20px', flexWrap: 'wrap' },
  pageBtn: { padding: '6px 12px', borderRadius: '8px', border: '1px solid #b8b8bf', background: 'transparent', color: '#52525b', fontSize: '14px', cursor: 'pointer', transition: 'all 0.15s' },
  pageBtnActive: { background: '#fee2e2', borderColor: '#b22222', color: '#b22222', fontWeight: '600' },
  pageBtnDisabled: { opacity: 0.3, cursor: 'not-allowed' },
  ellipsis: { color: '#52525b', fontSize: '14px', padding: '0 4px' },
  pageNumbers: { display: 'flex', alignItems: 'center', gap: '6px' },
};

const sf = {
  label: { display: 'block', color: '#52525b', fontSize: '14px', marginBottom: '6px' },
  input: { width: '100%', backgroundColor: '#ffffff', border: '1px solid #b8b8bf', borderRadius: '8px', padding: '10px 12px', color: '#18181b', fontSize: '14px', boxSizing: 'border-box' },
  cancelBtn: { backgroundColor: 'transparent', border: '1px solid #b8b8bf', color: '#52525b', padding: '8px 18px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' },
  confirmBtn: { backgroundColor: '#fee2e2', border: '1px solid #b22222', color: '#b22222', padding: '8px 18px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer', fontWeight: '600' },
};

export default Clients;