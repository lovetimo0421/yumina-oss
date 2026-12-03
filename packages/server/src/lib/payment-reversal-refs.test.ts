import assert from "node:assert/strict";
import { test } from "node:test";
import type Stripe from "stripe";
import { paymentReferencesOf, type PaymentRefsClient } from "./payment-reversal-refs.js";

/**
 * A fake Stripe with the current shapes: the checkout session found by its PaymentIntent or its subscription, and
 * the invoice reached through an InvoicePayment (expanded), its subscription under parent.subscription_details.
 */
function fake(world: { sessionsByPi?: Record<string, string>; sessionsBySub?: Record<string, string>; invoicesByPi?: Record<string, Partial<Stripe.Invoice> | string> }) {
  const calls: string[] = [];
  const client: PaymentRefsClient = {
    checkout: {
      sessions: {
        async list(params) {
          calls.push(`sessions:${JSON.stringify(params)}`);
          const id = params.payment_intent ? world.sessionsByPi?.[params.payment_intent] : params.subscription ? world.sessionsBySub?.[params.subscription] : undefined;
          return { data: id ? [{ id }] : [] };
        },
      },
    },
    invoicePayments: {
      async list(params) {
        calls.push(`invoicePayments:${JSON.stringify(params)}`);
        const pi = params.payment.payment_intent;
        const invoice = pi ? world.invoicesByPi?.[pi] : undefined;
        return { data: invoice ? [{ invoice: invoice as Stripe.Invoice | string }] : [] };
      },
    },
  };
  return { client, calls };
}

test("a mushie pack or plan bought at checkout is its checkout session", async () => {
  const { client } = fake({ sessionsByPi: { pi_pack: "cs_pack" } });
  assert.deepEqual(await paymentReferencesOf(client, "pi_pack"), ["checkout:cs_pack"]);
});

test("a renewal is its invoice, found through the InvoicePayment with the invoice expanded", async () => {
  const { client, calls } = fake({ invoicesByPi: { pi_renew: { id: "in_renew", billing_reason: "subscription_cycle", parent: { type: "subscription_details", quote_details: null, subscription_details: { subscription: "sub_1", metadata: {} } } as Stripe.Invoice.Parent } } });
  assert.deepEqual(await paymentReferencesOf(client, "pi_renew"), ["invoice:in_renew"]);
  assert.ok(calls.some((call) => call.startsWith("invoicePayments:") && call.includes('"type":"payment_intent"') && call.includes('"data.invoice"')));
});

test("a subscription's first invoice is also the checkout that began it, by the subscription under parent", async () => {
  const { client } = fake({
    sessionsBySub: { sub_new: "cs_sub" },
    invoicesByPi: { pi_first: { id: "in_first", billing_reason: "subscription_create", parent: { type: "subscription_details", quote_details: null, subscription_details: { subscription: "sub_new", metadata: {} } } as Stripe.Invoice.Parent } },
  });
  assert.deepEqual(await paymentReferencesOf(client, "pi_first"), ["invoice:in_first", "checkout:cs_sub"]);
});

test("an invoice left unexpanded still names itself; a PaymentIntent of nothing of ours names nothing", async () => {
  assert.deepEqual(await paymentReferencesOf(fake({ invoicesByPi: { pi_x: "in_bare" } }).client, "pi_x"), ["invoice:in_bare"]);
  assert.deepEqual(await paymentReferencesOf(fake({}).client, "pi_club"), []);
});
