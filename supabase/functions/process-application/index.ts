import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const resendApiKey = Deno.env.get('RESEND_API_KEY');
const FROM_EMAIL = 'admissions@kingdomlivingia.com';

async function notifyAdmins(supabase, message, type) {
  const { data: managers } = await supabase
    .from('user_profiles')
    .select('id')
    .in('role', ['admin', 'upper_management']);
  if (managers?.length) {
    await supabase.from('notifications').insert(
      managers.map(m => ({ user_id: m.id, type, message, read: false }))
    );
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const respond = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  try {
    const { application_id } = await req.json();
    if (!application_id) return respond({ error: 'Missing application_id' }, 400);

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Fetch the application
    const { data: app, error: appErr } = await supabase
      .from('applications')
      .select('*')
      .eq('id', application_id)
      .single();
    if (appErr || !app) return respond({ error: 'Application not found' }, 404);

    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();

    // Notify new_application recipients
    const { data: newAppRecipients } = await supabase
      .from('email_notification_settings')
      .select('user_id').eq('notification_type', 'new_application');
    const newAppUserIds = (newAppRecipients || []).map(r => r.user_id);
    if (newAppUserIds.length) {
      const { data: recipientProfiles } = await supabase
        .from('user_profiles').select('email').in('id', newAppUserIds);
      const recipientEmails = (recipientProfiles || []).map(p => p.email).filter(Boolean);
      if (recipientEmails.length) {
        const submitted = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: FROM_EMAIL,
            to: recipientEmails,
            subject: `New Application — ${fullName}`,
            html: `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;background:#f4f4f4;padding:30px;">
              <table width="600" style="background:#fff;border-radius:10px;padding:32px;margin:0 auto;">
                <tr><td style="background:#1a1a1a;padding:20px;border-radius:8px 8px 0 0;text-align:center;">
                  <p style="margin:0;color:#b22222;font-size:13px;letter-spacing:2px;text-transform:uppercase;font-weight:600;">New Application Received</p>
                </td></tr>
                <tr><td style="background:#b22222;height:4px;"></td></tr>
                <tr><td style="padding:28px;">
                  <p style="font-size:16px;font-weight:600;color:#1a1a1a;margin:0 0 6px;">${fullName}</p>
                  <p style="color:#888;font-size:13px;margin:0 0 20px;">${submitted}</p>
                  <table width="100%" style="border:1px solid #eee;border-radius:8px;overflow:hidden;">
                    <tr><td style="padding:10px 16px;border-bottom:1px solid #f0f0f0;color:#666;">Email</td><td style="padding:10px 16px;border-bottom:1px solid #f0f0f0;">${app.email || '—'}</td></tr>
                    <tr><td style="padding:10px 16px;border-bottom:1px solid #f0f0f0;color:#666;">Phone</td><td style="padding:10px 16px;border-bottom:1px solid #f0f0f0;">${app.phone || '—'}</td></tr>
                    <tr><td style="padding:10px 16px;border-bottom:1px solid #f0f0f0;color:#666;">Program</td><td style="padding:10px 16px;border-bottom:1px solid #f0f0f0;">${app.program || '—'}</td></tr>
                    <tr><td style="padding:10px 16px;color:#666;">Current Situation</td><td style="padding:10px 16px;">${app.current_situation || '—'}</td></tr>
                  </table>
                  <p style="margin:20px 0 0;color:#888;font-size:13px;">Log in to KL Hub to review this application.</p>
                </td></tr>
                <tr><td style="background:#f9f9f9;border-top:1px solid #eee;padding:16px;text-align:center;">
                  <p style="margin:0;font-size:13px;color:#666;font-weight:600;">Kingdom Living Iowa</p>
                </td></tr>
              </table>
            </body></html>`,
          }),
        });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // NOTHING is accepted or denied automatically, and NO emails go to the
    // applicant from here. Every application stays PENDING in Admissions.
    // This only adds review flags so staff can see what needs attention,
    // then staff choose Accept / Deny (and which email) in Admissions.
    // ─────────────────────────────────────────────────────────────────────────
    const flags = [];
    const flagReasons = [];
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const digits = (s) => String(s || '').replace(/\D/g, '');

    // Sex offender → flag for review (staff decide; use the deny email if needed)
    if (app.sex_offender === 'Yes') {
      flags.push('Needs review: reported registered sex offender');
      flagReasons.push('Applicant answered Yes to registered sex offender — review before accepting.');
    }

    // Disability
    if (app.on_disability === 'Yes') {
      flags.push('disability_review');
      flagReasons.push('Needs review: applicant reported a disability.');
    }

    // Returning client — always check, regardless of the "lived here before" answer.
    // Match: same SSN, OR same name + email, OR same name + birthday,
    // OR same name for someone who has been Discharged/Archived before.
    {
      const allClients = [];
      for (let from = 0; from < 200000; from += 1000) {
        const { data: page, error: pageErr } = await supabase
          .from('clients')
          .select('id, full_name, first_name, last_name, email, date_of_birth, ssn, balance, status, not_allowed_back, needs_review_before_readmit')
          .order('id')
          .range(from, from + 999);
        if (pageErr) { console.error('clients page error:', pageErr); break; }
        allClients.push(...(page || []));
        if (!page || page.length < 1000) break;
      }

      const appName = norm(fullName);
      const appSsn = digits(app.ssn);
      const matches = allClients.filter(c => {
        const cName = norm(c.full_name || `${c.first_name || ''} ${c.last_name || ''}`);
        const nameMatch = !!appName && cName === appName;
        const emailMatch = !!app.email && norm(c.email) === norm(app.email);
        const dobMatch = !!app.date_of_birth && String(c.date_of_birth || '') === String(app.date_of_birth);
        const ssnMatch = appSsn.length >= 4 && digits(c.ssn) === appSsn;
        const pastClientName = nameMatch && ['Discharged', 'Archived'].includes(c.status);
        return ssnMatch || (nameMatch && emailMatch) || (nameMatch && dobMatch) || pastClientName;
      });

      if (matches.length > 0) {
        // Prefer the strongest / most relevant match
        const existingClient = matches.find(c => appSsn.length >= 4 && digits(c.ssn) === appSsn) || matches[0];

        if (existingClient.not_allowed_back) {
          flags.push('Needs review: client is flagged NOT ALLOWED BACK');
          flagReasons.push(`Existing client ${existingClient.full_name} is flagged as not allowed back — review before accepting.`);
        }

        if (existingClient.needs_review_before_readmit) {
          flags.push('needs_review_before_readmit');
          flagReasons.push('Needs review by upper management before re-admitting — flagged from previous stay.');
        }

        const { data: charges } = await supabase.from('charges').select('amount').eq('client_id', existingClient.id);
        const { data: payments } = await supabase.from('payments').select('amount').eq('client_id', existingClient.id);
        const totalCharged = (charges || []).reduce((sum, c) => sum + (parseFloat(c.amount) || 0), 0);
        const totalPaid = (payments || []).reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
        // Owed on the Payments tab (charges minus payments), or an old balance carried over
        // from Sobriety Hub / Airtable in clients.balance (NEGATIVE there = owes).
        // Use the larger of the two so old debt isn't counted twice.
        const paymentsTabOwed = Math.max(0, totalCharged - totalPaid);
        const oldBalanceOwed = Math.max(0, -(parseFloat(existingClient.balance) || 0));
        const totalPastBalance = Math.max(paymentsTabOwed, oldBalanceOwed);

        if (totalPastBalance > 0) {
          flags.push('past_balance');
          flagReasons.push(`Needs review: returning client with outstanding balance of $${totalPastBalance.toFixed(2)}.`);
        } else {
          flags.push('returning_merge');
          flagReasons.push(`Returning client — no past balance. Please merge with existing profile for ${existingClient.full_name}.`);
        }
      }
    }

    // Always PENDING — with flags if any
    await supabase.from('applications').update({
      status: 'pending',
      auto_flag: flags.length ? flags.join(',') : null,
      flag_reason: flagReasons.length ? flagReasons.join(' | ') : null,
      auto_processed: flags.length > 0,
    }).eq('id', application_id);

    if (flagReasons.length) {
      for (const reason of flagReasons) {
        await notifyAdmins(supabase, `Application from ${fullName} needs review — ${reason}`, 'new_application');
      }
    } else {
      await notifyAdmins(supabase, `New application from ${fullName} is waiting in Admissions.`, 'new_application');
    }

    return respond({ result: 'pending', flags });

  } catch (err) {
    console.error('process-application error:', err);
    return respond({ error: err.message }, 500);
  }
});