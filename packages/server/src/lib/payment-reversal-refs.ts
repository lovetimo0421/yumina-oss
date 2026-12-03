/**
 * Which recorded payments (economy_payments.reference) a refunded or disputed Stripe payment is, so it stops paying
 * experience (lib/economy.ts markPaymentReversed). Recorded references: checkout:<session> for a mushie pack or a
 * plan bought at checkout (a subscription's first invoice is recorded as its checkout), invoice:<id> for a renewal
 * or a paid plan change. Yume purchases (yume:<id>) are marked by lib/yume.ts reverseCharge.
 *
 * Read the way the current Stripe API shapes them (as analytics/payments.ts does): a charge no longer names its
 * invoice and an invoice no longer names its subscription at the top level. Invoices are found through the
 * InvoicePayment that links them to the PaymentIntent, and the subscription through invoice.parent.
 */
import type Stripe from "stripe";

/** The parts of the Stripe client this reads; a test hands in its own. */
export interface PaymentRefsClient {
  checkout: { sessions: { list(params: { payment_intent?: string; subscription?: string; limit?: number }): Promise<{ data: { id: string }[] }> } };
  invoicePayments: { list(params: { payment: { type: "payment_intent"; payment_intent: string }; limit?: number; expand?: string[] }): Promise<{ data: { invoice: string | Stripe.Invoice | Stripe.DeletedInvoice | null }[] }> };
}

/** The references a PaymentIntent may have been recorded under. Empty when it is none of ours. */
export async function paymentReferencesOf(stripe: PaymentRefsClient, paymentIntentId: string): Promise<string[]> {
  const refs = new Set<string>();
  // a mushie pack or a plan paid in one go at checkout (and WeChat plans)
  const sessions = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  for (const session of sessions.data) refs.add(`checkout:${session.id}`);
  // a subscription invoice: its renewal is recorded as the invoice, its first payment as the checkout that began it
  const payments = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: paymentIntentId }, limit: 5, expand: ["data.invoice"] });
  for (const payment of payments.data) {
    const invoice = payment.invoice;
    if (!invoice || typeof invoice === "string" || ("deleted" in invoice && invoice.deleted)) {
      if (typeof invoice === "string") refs.add(`invoice:${invoice}`);
      continue;
    }
    const live = invoice as Stripe.Invoice;
    if (live.id) refs.add(`invoice:${live.id}`);
    const subscription = live.parent?.subscription_details?.subscription;
    const subscriptionId = typeof subscription === "string" ? subscription : subscription?.id;
    if (live.billing_reason === "subscription_create" && subscriptionId) {
      const first = await stripe.checkout.sessions.list({ subscription: subscriptionId, limit: 1 });
      for (const session of first.data) refs.add(`checkout:${session.id}`);
    }
  }
  return [...refs];
}
