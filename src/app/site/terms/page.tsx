import type { Metadata } from "next";
import { DraftNotice, LegalPage } from "@/components/site/legal-page";

export const metadata: Metadata = { title: "Terms of Service" };

export default function Terms() {
  return (
    <LegalPage title="Terms of Service">
      <DraftNotice />
      <h2>1. The service</h2>
      <p>oiee is software that answers your business phone when you cannot, takes the details of the call, and, where you have connected your Google Calendar, books visits. It tells the caller it is a virtual receptionist. It speaks only from the information and prices you have approved.</p>
      <h2>2. Your account</h2>
      <p>You create an account with a business name, an email address and a password. You are responsible for what happens under your account and for the people you invite to it.</p>
      <h2>3. Price and payment</h2>
      <p>You pay nothing until you go live. Then you pay a one-time setup fee of $599 and a monthly fee of $299, which includes 1,000 minutes a month. We do not charge for extra minutes today; if that changes, we tell you first. Payment is by card through Stripe. We do not see or store your card number.</p>
      <h2>4. Refund of the setup fee</h2>
      <p>If we have not answered a real customer call for you within 14 days of your payment, we refund the setup fee in full. A person reviews each case. If we already answered a real customer call before you paid, the refund does not apply.</p>
      <h2>5. Cancelling</h2>
      <p>You can cancel at any time in the oiee app (billing) or by emailing hello@oiee.io. No notice is needed. The service continues until the end of the month you have paid for. We do not refund the month already paid.</p>
      <h2>6. Recording and calls</h2>
      <p>You are responsible for telling callers about recording and for following the laws that apply to your calls. [DRAFT, a lawyer to check.]</p>
      <h2>7. What oiee does not do</h2>
      <p>oiee does not give repair, medical, legal or financial advice, and it does not promise a booking until your calendar has saved it. It is software and can make mistakes; review your calls in the oiee app.</p>
      <h2>8. Limits of our responsibility and governing law</h2>
      <p>oiee is run by Maznah Media Group LLC. These terms are governed by the law of the State of Wyoming, USA. To the extent the law allows, our total liability to you is limited to the fees you paid us in the 12 months before the claim, and we are not liable for indirect damages or lost profits.</p>
      <h2>9. Contact</h2>
      <p>Email hello@oiee.io.</p>
    </LegalPage>
  );
}
