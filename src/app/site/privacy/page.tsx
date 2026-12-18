import type { Metadata } from "next";
import { LegalPage } from "@/components/site/legal-page";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function Privacy() {
  return (
    <LegalPage title="Privacy Policy">
      <h2>What we collect</h2>
      <p>From you: your name, business name, email address, phone number and the business details you add. From your callers: their phone number, what they say on the call (as a transcript, and as a recording where recording is on), and the details they give, such as the job and the address.</p>
      <h2>How we use it</h2>
      <p>To answer calls for your business, to show you each call in the oiee app, to book visits, to alert you to urgent calls, and to bill you. We use a caller’s number only for the call and its follow-up for your business, not for our own sales.</p>
      <h2>Who sees it</h2>
      <p>The people in your business, and oiee staff when needed to run and support the service. Each business’s data is kept apart from every other business’s. We use service providers to run oiee: Supabase (database and sign-in), Vercel (hosting), Phonic (voice), Twilio (phone lines and texts), Google (calendar, only if you connect it), Stripe (payments) and Resend (email). They process data for us and not for themselves.</p>
      <h2>How long we keep it</h2>
      <p>We keep call records, transcripts and recordings while your account is active. We delete them within 30 days after your account closes, or sooner if you ask us in writing at hello@oiee.io. Data is stored in the United States.</p>
      <h2>Leaving and deletion</h2>
      <p>You can export your calls and customers as CSV files. To have your data deleted sooner, write to us at hello@oiee.io. Otherwise we delete it within 30 days after your account closes.</p>
      <h2>Google Calendar</h2>
      <p>If you connect a Google Calendar, oiee uses Google user data only to check when you are free and to add, move or cancel the appointments your callers book. We read free/busy times, the id and time zone of your main calendar, and your Google account email address; we create and change only the events oiee booked. We do not read the contents of your other events, do not sell Google user data, do not use it for advertising, and do not use it to train AI models. Tokens are stored encrypted and you can disconnect at any time in Settings, which deletes our stored access. oiee’s use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.</p>
      <h2>Your choices and contact</h2>
      <p>To ask about your data, write to us at hello@oiee.io.</p>
    </LegalPage>
  );
}
