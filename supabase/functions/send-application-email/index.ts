import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const FROM = 'admissions@kingdomlivingia.com';
const LOGO_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co/storage/v1/object/public/assets/kingdom-living-logo.jpg';

// Service account credentials for archiving a copy of each sent email into
// admissions@kingdomlivingia.com's own Gmail Sent folder (Google Workspace).
// If these aren't configured, the archive step is silently skipped and the
// real email to the applicant still goes out normally.
const GOOGLE_SA_EMAIL = Deno.env.get('GOOGLE_SA_EMAIL');
const GOOGLE_SA_PRIVATE_KEY = Deno.env.get('GOOGLE_SA_PRIVATE_KEY');
const GMAIL_IMPERSONATE = 'admissions@kingdomlivingia.com';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function wrap(body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/></head>
<body style="margin:0;padding:0;background-color:#f4f4f4;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f4;padding:30px 0;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <tr><td style="background-color:#1a1a1a;padding:28px 40px;text-align:center;">
          <img src="${LOGO_URL}" alt="Kingdom Living Iowa" width="160" style="display:block;margin:0 auto 12px auto;border-radius:6px;"/>
          <p style="margin:0;color:#b22222;font-size:13px;letter-spacing:2px;text-transform:uppercase;font-weight:600;">Non-Profit Recovery Community</p>
        </td></tr>
        <tr><td style="background-color:#b22222;height:4px;font-size:0;line-height:0;">&nbsp;</td></tr>
        <tr><td style="padding:36px 40px;color:#333333;font-size:15px;line-height:1.7;">${body}</td></tr>
        <tr><td style="background-color:#f9f9f9;border-top:1px solid #eeeeee;padding:20px 40px;text-align:center;">
          <p style="margin:0 0 4px 0;font-size:13px;color:#666666;font-weight:600;">Kingdom Living Iowa</p>
          <p style="margin:0 0 4px 0;font-size:12px;color:#999999;">Rise Recovery Center · 3120 SW 9th St. · Des Moines, IA 50009</p>
          <p style="margin:8px 0 0 0;font-size:12px;color:#999999;"><a href="https://www.kingdomlivingia.com" style="color:#b22222;text-decoration:none;">www.kingdomlivingia.com</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// ── Gmail "insert into Sent" archiving ──────────────────────────────────────

function base64url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const pemBody = pem
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s/g, '');
  const binary = atob(pemBody);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return crypto.subtle.importKey(
    'pkcs8',
    bytes.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function getGmailAccessToken(): Promise<string | null> {
  if (!GOOGLE_SA_EMAIL || !GOOGLE_SA_PRIVATE_KEY) {
    console.error('Skipping Sent-folder archive: GOOGLE_SA_EMAIL / GOOGLE_SA_PRIVATE_KEY not configured.');
    return null;
  }
  try {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: GOOGLE_SA_EMAIL,
      scope: 'https://www.googleapis.com/auth/gmail.insert',
      aud: 'https://oauth2.googleapis.com/token',
      sub: GMAIL_IMPERSONATE,
      iat: now,
      exp: now + 3600,
    };
    const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
    const key = await importPrivateKey(GOOGLE_SA_PRIVATE_KEY.replace(/\\n/g, '\n'));
    const sigBuf = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
    const jwt = `${unsigned}.${base64url(new Uint8Array(sigBuf))}`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
    });
    const text = await res.text();
    console.log('Google token response status:', res.status, 'body:', text.slice(0, 500));
    if (!res.ok) {
      return null;
    }
    const data = JSON.parse(text);
    return data.access_token;
  } catch (err) {
    console.error('getGmailAccessToken error:', err);
    return null;
  }
}

async function insertIntoSentFolder(to: string[], subject: string, html: string) {
  try {
    const accessToken = await getGmailAccessToken();
    if (!accessToken) return;

    const rawMessage =
      `From: Kingdom Living Iowa Admissions <${FROM}>\r\n` +
      `To: ${to.join(', ')}\r\n` +
      `Subject: ${subject}\r\n` +
      `Date: ${new Date().toUTCString()}\r\n` +
      `MIME-Version: 1.0\r\n` +
      `Content-Type: text/html; charset="UTF-8"\r\n` +
      `Content-Transfer-Encoding: 7bit\r\n\r\n` +
      html;

    const raw = base64url(rawMessage);

    const insertUrl = `https://www.googleapis.com/gmail/v1/users/me/messages/import`;
    console.log('Gmail insert request URL:', insertUrl, 'token prefix:', accessToken.slice(0, 15));
    const res = await fetch(
      insertUrl,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw, labelIds: ['SENT'], internalDateSource: 'dateHeader' }),
      },
    );
    const text = await res.text();
    console.log('Gmail insert response status:', res.status, 'content-type:', res.headers.get('content-type'), 'body:', text.slice(0, 1500));
    if (res.ok) {
      const data = JSON.parse(text);
      console.log('Archived to Sent folder, Gmail message id:', data.id);
    }
  } catch (err) {
    console.error('insertIntoSentFolder error:', err);
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { type, email, emails, full_name, disability_walking, disability_dressing, balance, recipient_type } = await req.json();

    // Accept either a single `email` string (older callers) or an `emails`
    // array (current Admissions.js, which can send to both the applicant's
    // "Correspondence Contact" and their own "Email" field when they differ).
    const recipientList: string[] = Array.isArray(emails) && emails.length
      ? emails
      : (email ? [email] : []);

    // 'client' = addressed directly to the applicant ("you"/"your").
    // 'third_party' = addressed to someone writing on the applicant's behalf,
    // e.g. a case manager or parole officer (uses the applicant's name instead).
    const toThirdParty = recipient_type === 'third_party';

    let subject = '';
    let html = '';

    if (type === 'deny_sex_offender') {
      subject = `Kingdom Living Iowa — Application Status: ${full_name}`;
      html = toThirdParty ? `<p>Thank you for your interest in Kingdom Living Iowa on ${full_name}'s behalf, and for taking the time to help submit their application. After a thorough review, we regret to inform you that we are unable to accept ${full_name}'s application at this time.</p>
<p>As part of our admissions policy, we are not able to accept individuals who have been convicted of a sex crime or are listed on the sex offender registry. Unfortunately, this policy prevents us from moving forward with ${full_name}'s application.</p>
<p>We understand this may be disappointing, and we encourage you to help ${full_name} seek out other programs that may better align with their needs. We wish ${full_name} all the best in their journey ahead.</p>` : `<p>Thank you for your interest in Kingdom Living Iowa and for taking the time to submit your application. After a thorough review, we regret to inform you that we are unable to accept your application at this time.</p>
<p>As part of our admissions policy, we are not able to accept individuals who have been convicted of a sex crime or are listed on the sex offender registry. Unfortunately, this policy prevents us from moving forward with your application.</p>
<p>We understand this may be disappointing, and we encourage you to seek out other programs that may better align with your needs. We wish you all the best in your journey ahead.</p>`;

    } else if (type === 'deny_disability') {
      const walkingLine = disability_walking ? `"Do you have serious difficulty walking or climbing stairs?"` : '';
      const dressingLine = disability_dressing ? `"Do you have difficulty dressing or bathing?"` : '';
      const questions = [walkingLine, dressingLine].filter(Boolean).join(' and ');
      const plural = questions.includes(' and ') ? 's' : '';
      subject = `Kingdom Living Iowa — Application Status: ${full_name}`;
      html = toThirdParty ? `<p>Thank you for your interest in Kingdom Living on ${full_name}'s behalf, and for taking the time to help complete an application with us. After reviewing the responses, we are unfortunately unable to move forward with ${full_name}'s application at this time.</p>
<p>Based on the response${plural} of "yes" to the question${plural} ${questions}, we are unable to accommodate these needs within our current housing environment. Our homes are not equipped to provide accessibility features or assistance with activities of daily living, and we want to ensure that all residents are placed in housing that can safely meet their needs.</p>
<p>We appreciate your understanding and wish ${full_name} the very best moving forward.</p>` : `<p>Thank you for your interest in Kingdom Living and for taking the time to complete an application with us. After reviewing your responses, we are unfortunately unable to move forward with your application at this time.</p>
<p>Based on your responses of "yes" to the question${plural} ${questions}, we are unable to accommodate these needs within our current housing environment. Our homes are not equipped to provide accessibility features or assistance with activities of daily living, and we want to ensure that all residents are placed in housing that can safely meet their needs.</p>
<p>We appreciate your understanding and wish you the very best moving forward.</p>`;

    } else if (type === 'deny_general') {
      subject = `Kingdom Living Iowa — Application Status: ${full_name}`;
      html = toThirdParty ? `<p>Thank you for your interest in Kingdom Living Iowa on ${full_name}'s behalf, and for taking the time to help submit their application. After careful review, we regret to inform you that we are unable to move forward with ${full_name}'s application at this time.</p>
<p>We encourage ${full_name} to continue pursuing recovery support and hope they find a program that is the right fit for their needs. We wish ${full_name} all the best on their journey.</p>
<p>If you have any questions, please don't hesitate to reach out.</p>` : `<p>Thank you for your interest in Kingdom Living Iowa and for taking the time to submit your application. After careful review, we regret to inform you that we are unable to move forward with your application at this time.</p>
<p>We encourage you to continue pursuing recovery support and hope you find a program that is the right fit for your needs. We wish you all the best on your journey.</p>
<p>If you have any questions, please don't hesitate to reach out.</p>`;

    } else if (type === 'accept_doc') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = toThirdParty ? `<p>I am happy to inform you that ${full_name}'s application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Once you receive confirmation of ${full_name}'s parole, please let me know so that I can add them to the waiting list. This will allow us to prepare for their potential move-in once a spot becomes available.</p>
<p>If you have any questions or need further assistance, please don't hesitate to reach out.</p>` : `<p>I am happy to inform you that your application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Once you receive confirmation of your parole, please let us know so that we can add you to the waiting list. This will allow us to prepare for your potential move-in once a spot becomes available.</p>
<p>If you have any questions or need further assistance, please don't hesitate to reach out.</p>`;

    } else if (type === 'accept_tx') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = toThirdParty ? `<p>I am pleased to inform you that ${full_name}'s application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Currently, we are at full capacity; however, we would like to know when ${full_name} would be ready to move in once a spot becomes available. Please provide an estimated move-in date, and we will keep you informed as soon as an opening arises.</p>
<p>If you have any further questions or need additional information, feel free to reach out.</p>` : `<p>I am pleased to inform you that your application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Currently, we are at full capacity; however, we would like to know when you would be ready to move in once a spot becomes available. Please provide an estimated move-in date, and we will keep you informed as soon as an opening arises.</p>
<p>If you have any further questions or need additional information, feel free to reach out.</p>`;

    } else if (type === 'accept_comm') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = toThirdParty ? `<p>I am pleased to inform you that ${full_name}'s application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Currently, we are at full capacity; however, we would like to know when ${full_name} would be ready to move in once a spot becomes available. Please provide an estimated move-in date, and we will keep you informed as soon as an opening arises.</p>
<p>If you have any further questions or need additional information, feel free to reach out.</p>` : `<p>I am pleased to inform you that your application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Currently, we are at full capacity; however, we would like to know when you would be ready to move in once a spot becomes available. Please provide an estimated move-in date, and we will keep you informed as soon as an opening arises.</p>
<p>If you have any further questions or need additional information, feel free to reach out.</p>`;

    } else if (type === 'accept_liveouts') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = toThirdParty ? `<p>We're pleased to let you know that ${full_name} has been accepted into our Live-Outs Program. Congratulations to ${full_name} on taking this next step!</p>
<p>We'd like to get ${full_name} started as soon as possible and wanted to ask if ${full_name} is able to begin the program this weekend. Please let us know if that works, or if another time would be better.</p>
<p>If you have any questions before ${full_name} starts, don't hesitate to reach out.</p>` : `<p>We're pleased to let you know that you've been accepted into our Live-Outs Program. Congratulations on taking this next step!</p>
<p>We'd like to get you started as soon as possible and wanted to ask if you're able to begin the program this weekend. Please let us know if that works for you, or if another time would be better.</p>
<p>If you have any questions before starting, don't hesitate to reach out.</p>`;

    } else if (type === 'accept_owes') {
      const balanceStr = balance ? `$${parseFloat(balance).toFixed(2)}` : '$0.00';
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = toThirdParty ? `<p>Thank you for submitting ${full_name}'s application. Before we can add ${full_name} to the waiting list, their outstanding balance of ${balanceStr} will need to be paid in full.</p>
<p>You have the following payment options:</p>
<ol>
  <li><strong>Mail a Check:</strong><br/>Payable to Kingdom Living IA<br/>Address: Rise Recovery Center, 3120 SW 9th St., Des Moines, IA 50009</li>
  <li><strong>Online Payment:</strong><br/>Use the Donate button on our website: <a href="https://www.kingdomlivingia.com" style="color:#b22222;">www.kingdomlivingia.com</a><br/>Be sure to include ${full_name}'s name and indicate that the payment is for their outstanding balance in the notes section.</li>
  <li><strong>In-Person Payment:</strong><br/>Payments can be made on Thursdays at 6 PM at Rise Recovery Center.</li>
</ol>
<p>Please let us know once the payment has been made on ${full_name}'s behalf, or if you have any questions. We appreciate your prompt attention to this matter.</p>` : `<p>Thank you for submitting your application. Before I can add you to the waiting list, your outstanding balance of ${balanceStr} will need to be paid in full.</p>
<p>You have the following payment options:</p>
<ol>
  <li><strong>Mail a Check:</strong><br/>Payable to Kingdom Living IA<br/>Address: Rise Recovery Center, 3120 SW 9th St., Des Moines, IA 50009</li>
  <li><strong>Online Payment:</strong><br/>Use the Donate button on our website: <a href="https://www.kingdomlivingia.com" style="color:#b22222;">www.kingdomlivingia.com</a><br/>Be sure to include your name and indicate that the payment is for your outstanding balance in the notes section.</li>
  <li><strong>In-Person Payment:</strong><br/>Payments can be made on Thursdays at 6 PM at Rise Recovery Center.</li>
</ol>
<p>Please let me know once the payment has been made or if you have any questions. I appreciate your prompt attention to this matter.</p>`;
    }

    if (!subject) {
      return new Response(JSON.stringify({ error: 'Unknown email type: ' + type }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!recipientList.length) {
      return new Response(JSON.stringify({ error: 'No valid recipient email provided.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const wrappedHtml = wrap(html);

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: recipientList, subject, html: wrappedHtml }),
    });

    const data = await res.json();
    console.log('Resend response:', JSON.stringify(data));

    // Archive a copy into admissions@kingdomlivingia.com's own Gmail Sent
    // folder. This never blocks or fails the actual send to the applicant.
    if (res.ok) {
      await insertIntoSentFolder(recipientList, subject, wrappedHtml);
    }

    return new Response(JSON.stringify(data), {
      status: res.ok ? 200 : 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (err) {
    console.error('send-application-email error:', err);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});