import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const FROM = 'admissions@kingdomlivingia.com';
const LOGO_URL = 'https://pmvxnetpbxuzkrxitioc.supabase.co/storage/v1/object/public/assets/kingdom-living-logo.jpg';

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

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { type, email, full_name, disability_walking, disability_dressing, balance } = await req.json();

    let subject = '';
    let html = '';

    if (type === 'deny_sex_offender') {
            subject = `Kingdom Living Iowa — Application Status: ${full_name}`;
      html = `<p>Thank you for your interest in Kingdom Living Iowa and for taking the time to submit your application. After a thorough review, we regret to inform you that we are unable to accept your application at this time.</p>
<p>As part of our admissions policy, we are not able to accept individuals who have been convicted of a sex crime or are listed on the sex offender registry. Unfortunately, this policy prevents us from moving forward with your application.</p>
<p>We understand this may be disappointing, and we encourage you to seek out other programs that may better align with your needs. We wish you all the best in your journey ahead.</p>`;

    } else if (type === 'deny_disability') {
      const walkingLine = disability_walking ? `"Do you have serious difficulty walking or climbing stairs?"` : '';
      const dressingLine = disability_dressing ? `"Do you have difficulty dressing or bathing?"` : '';
      const questions = [walkingLine, dressingLine].filter(Boolean).join(' and ');
      subject = `Kingdom Living Iowa — Application Status: ${full_name}`;
      html = `<p>Thank you for your interest in Kingdom Living and for taking the time to complete an application with us. After reviewing your responses, we are unfortunately unable to move forward with your application at this time.</p>
<p>Based on your responses of "yes" to the question${questions.includes(' and ') ? 's' : ''} ${questions}, we are unable to accommodate these needs within our current housing environment. Our homes are not equipped to provide accessibility features or assistance with activities of daily living, and we want to ensure that all residents are placed in housing that can safely meet their needs.</p>
<p>We appreciate your understanding and wish you the very best moving forward.</p>`;

    } else if (type === 'deny_general') {
      subject = `Kingdom Living Iowa — Application Status: ${full_name}`;
      html = `<p>Thank you for your interest in Kingdom Living Iowa and for taking the time to submit your application. After careful review, we regret to inform you that we are unable to move forward with your application at this time.</p>
<p>We encourage you to continue pursuing recovery support and hope you find a program that is the right fit for your needs. We wish you all the best on your journey.</p>
<p>If you have any questions, please don't hesitate to reach out.</p>`;

    } else if (type === 'accept_doc') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = `<p>I am happy to inform you that ${full_name}'s application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Once you receive confirmation of ${full_name}'s parole, please let me know so that I can add them to the waiting list. This will allow us to prepare for their potential move-in once a spot becomes available.</p>
<p>If you have any questions or need further assistance, please don't hesitate to reach out.</p>`;

    } else if (type === 'accept_tx') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = `<p>I am pleased to inform you that ${full_name}'s application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Currently, we are at full capacity; however, we would like to know when ${full_name} would be ready to move in once a spot becomes available. Please provide an estimated move-in date, and we will keep you informed as soon as an opening arises.</p>
<p>If you have any further questions or need additional information, feel free to reach out.</p>`;

    } else if (type === 'accept_comm') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = `<p>I am pleased to inform you that your application has been accepted into our program at Kingdom Living Iowa.</p>
<p>Currently, we are at full capacity; however, we would like to know when you would be ready to move in once a spot becomes available. Please provide an estimated move-in date, and we will keep you informed as soon as an opening arises.</p>
<p>If you have any further questions or need additional information, feel free to reach out.</p>`;

    } else if (type === 'accept_liveouts') {
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = `<p>We're pleased to let you know that you've been accepted into our Live-Outs Program. Congratulations on taking this next step!</p>
<p>We'd like to get you started as soon as possible and wanted to ask if you're able to begin the program this weekend. Please let us know if that works for you, or if another time would be better.</p>
<p>If you have any questions before starting, don't hesitate to reach out.</p>`;

    } else if (type === 'accept_owes') {
      const balanceStr = balance ? `$${parseFloat(balance).toFixed(2)}` : '$0.00';
      subject = `Kingdom Living Iowa — Application Accepted: ${full_name}`;
      html = `<p>Thank you for submitting your application. Before I can add you to the waiting list, your outstanding balance of ${balanceStr} will need to be paid in full.</p>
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

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [email], subject, html: wrap(html) }),
    });

    const data = await res.json();
    console.log('Resend response:', JSON.stringify(data));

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