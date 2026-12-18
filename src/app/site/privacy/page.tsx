import type { Metadata } from "next";
import { DraftNotice, LegalPage } from "@/components/site/legal-page";

export const metadata: Metadata = { title: "Privacy Policy | oiee" };

export default function Privacy() {
  return (
    <LegalPage title="Privacy Policy">
      <DraftNotice />
      <h2>What we collect</h2>
      <p>From you: your name, business name, email address, phone number and the business details you add. From your callers: their phone number, what they say on the call (as a transcript, and as a recording where recording is on), and the details they give, such as the job and the address.</p>
      <h2>How we use it</h2>
      <p>To answer calls for your business, to show you each call in the oiee app, to book visits, to alert you to urgent calls, and to bill you. We use a caller’s number only for the call and its follow-up for your business, not for our own sales.</p>
      <h2>Who sees it</h2>
      <p>Only the people in your business. Each business’s data is kept apart from every other business’s. We use service providers to run oiee: Supabase (database and sign-in), Phonic (voice), Twilio (phone lines and texts), Google (calendar, only if you connect it), Stripe (payments) and Resend (email). They process data for us and not for themselves.</p>
      <h2>How long we keep it</h2>
      <p>[DRAFT, owner to confirm the standard period for recordings, transcripts and call records, and where data is stored.]</p>
      <h2>Leaving and deletion</h2>
      <p>You can export your calls and customers as CSV files. You can ask us to delete your data; we delete the rest after you leave. [DRAFT, owner to confirm the process and timing.]</p>
      <h2>Your choices and contact</h2>
      <p>To ask about your data, write to us at the address at the bottom of the home page.</p>
    </LegalPage>
  );
}
