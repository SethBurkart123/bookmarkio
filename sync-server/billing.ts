import type { Database } from "bun:sqlite";
import { WriteError } from "./writes";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

type Plan = "free" | "pro" | "pro_plus";
type Account = { owner: number; reference: string; customer: string | null; status: string; revision: number };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function signed(req: Request, raw: string, stripe: boolean, secret: string) {
  const parts = (req.headers.get("stripe-signature") || "").split(",");
  const timestamp = stripe ? parts.find(s => s.startsWith("t="))?.slice(2) : req.headers.get("webhook-timestamp");
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const id = req.headers.get("webhook-id");
  if (!stripe && !id) return false;
  const signatures = stripe ? parts.filter(s => s.startsWith("v1=")).map(s => s.slice(3)) :
    (req.headers.get("webhook-signature") || "").split(" ").filter(s => s.startsWith("v1,")).map(s => s.slice(3));
  const message = stripe ? `${timestamp}.${raw}` : `${id}.${timestamp}.${raw}`;
  const keys = [Buffer.from(secret)];
  // Polar's legacy endpoints use the entire secret as their HMAC key.
  if (!stripe && /^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) keys.push(Buffer.from(secret.slice(6), "base64"));
  return keys.some(key => {
    const expected = Buffer.from(createHmac("sha256", key).update(message).digest(stripe ? "hex" : "base64"));
    return signatures.some(s => s.length === expected.length && Buffer.byteLength(s) === expected.length && timingSafeEqual(Buffer.from(s), expected));
  });
}

export function createBilling(db: Database) {
  const env = process.env;
  const provider = env.BILLING_PROVIDER || "";
  const stripe = provider === "stripe";
  const token = stripe ? env.STRIPE_SECRET_KEY : env.POLAR_ACCESS_TOKEN;
  const signingSecret = stripe ? env.STRIPE_WEBHOOK_SECRET : env.POLAR_WEBHOOK_SECRET;
  const products = {
    pro: stripe ? env.STRIPE_PRO_PRICE_ID : env.POLAR_PRO_PRODUCT_ID,
    pro_plus: stripe ? env.STRIPE_PRO_PLUS_PRICE_ID : env.POLAR_PRO_PLUS_PRODUCT_ID,
  };
  const enabled = env.SYNC_BILLING === "enabled" && (stripe || provider === "polar") && !!token && !!signingSecret && !!env.SYNC_PUBLIC_ORIGIN;
  const base = stripe ? "https://api.stripe.com/v1/" : env.POLAR_SANDBOX === "1" ? "https://sandbox-api.polar.sh/v1/" : "https://api.polar.sh/v1/";
  db.exec(`CREATE TABLE IF NOT EXISTS billing_accounts (
    owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, provider TEXT NOT NULL, reference TEXT NOT NULL UNIQUE,
    customer TEXT, status TEXT NOT NULL DEFAULT 'none', revision INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,provider), UNIQUE(provider,customer));
    CREATE TABLE IF NOT EXISTS billing_closures(owner INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE)`);
  const closing = (owner: number) => !!db.query("SELECT 1 FROM billing_closures WHERE owner=?").get(owner);
  const account = (owner: number) => db.query<Account, [number, string]>("SELECT * FROM billing_accounts WHERE owner=? AND provider=?").get(owner, provider);

  async function api(path: string, data?: Record<string, string | string[]>, key?: string) {
    const headers = new Headers({ Authorization: `Bearer ${token}` });
    let body;
    if (data) {
      headers.set("Content-Type", stripe ? "application/x-www-form-urlencoded" : "application/json");
      body = stripe ? new URLSearchParams(data as Record<string, string>) : JSON.stringify(data);
    }
    if (key) headers.set("Idempotency-Key", key);
    const res = await fetch(base + path, { method: body ? "POST" : "GET", headers, body, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Billing provider returned ${res.status}`);
    return res.json() as Promise<any>;
  }

  function status(owner: number) {
    const row = account(owner);
    return { subscriptionStatus: row?.status ?? "none", checkoutEnabled: enabled && !!(products.pro || products.pro_plus), portalEnabled: enabled && !!row?.customer };
  }

  async function openSession(owner: number, action: "checkout" | "portal", plan: unknown = "pro") {
    if (!enabled) return reply({ error: "Billing is unavailable" }, 503);
    if (closing(owner)) return reply({ error: "Account deletion is in progress" }, 409);
    if (action === "checkout" && (plan !== "pro" && plan !== "pro_plus" || !products[plan])) return reply({ error: "Unavailable plan" }, 400);
    const origin = new URL("/", env.SYNC_PUBLIC_ORIGIN).href;
    db.query("INSERT OR IGNORE INTO billing_accounts(owner,provider,reference) VALUES(?,?,?)").run(owner, provider, randomUUID());
    const row = account(owner)!;
    if (action === "checkout" && ["active", "trialing"].includes(row.status)) return reply({ error: "Use the billing portal to change your subscription" }, 409);
    try {
      let result;
      if (action === "portal") {
        if (!row.customer) return reply({ error: "No billing customer" }, 409);
        result = stripe ? await api("billing_portal/sessions", { customer: row.customer, return_url: origin }) :
          await api("customer-sessions/", { customer_id: row.customer, return_url: origin });
      } else {
        const product = products[plan as "pro" | "pro_plus"]!;
        const email = db.query<{ email: string }, [number]>("SELECT email FROM users WHERE id=?").get(owner)!.email;
        let customer = row.customer;
        if (!customer) {
          const created = stripe ? await api("customers", { email }, row.reference) :
            await api("customers/", { email, external_id: row.reference }).catch(() => api("customers/external/" + row.reference));
          customer = created.id;
          if (typeof customer !== "string" || !customer) throw new Error("Missing billing customer");
          const binding = db.query("UPDATE billing_accounts SET customer=? WHERE reference=?").run(customer, row.reference);
          if (!binding.changes || closing(owner)) return reply({ error: "Account deletion is in progress" }, 409);
        }
        result = stripe ? await api("checkout/sessions", { mode: "subscription", customer, "line_items[0][price]": product,
          "line_items[0][quantity]": "1", success_url: origin, cancel_url: origin }) :
          await api("checkouts/", { customer_id: customer, products: [product], success_url: origin });
      }
      const url = action === "portal" && !stripe ? result.customer_portal_url : result.url;
      if (new URL(url).protocol !== "https:") throw new Error("Invalid billing URL");
      return reply({ url });
    } catch {
      return reply({ error: "Billing provider unavailable" }, 502);
    }
  }

  async function webhook(req: Request, raw: string) {
    if (!enabled) return reply({ error: "Billing is unavailable" }, 503);
    if (!signed(req, raw, stripe, signingSecret!)) return reply({ error: "Invalid webhook signature" }, 400);
    let event;
    try { event = JSON.parse(raw); } catch { return reply({ error: "Invalid webhook payload" }, 400); }
    const type = event?.type;
    if (stripe ? !["customer.subscription.created","customer.subscription.updated","customer.subscription.deleted","customer.subscription.paused","customer.subscription.resumed"].includes(type) :
      type !== "customer.state_changed") return reply({ received: true });
    const id = stripe ? event.data?.object?.customer : event.data?.external_id;
    if (typeof id !== "string") return reply({ received: true });
    const row = db.query<Account, [string, string]>(`UPDATE billing_accounts SET revision=revision+1
      WHERE provider=? AND ${stripe ? "customer" : "reference"}=? RETURNING *`).get(provider, id);
    if (!row) return reply({ received: true });
    try {
      let plan: Plan = "free";
      let customer = row.customer;
      let subscriptionStatus = "inactive";
      function grant(product: string, state: string) {
        if (product && (product === products.pro_plus || (product === products.pro && plan === "free"))) {
          plan = product === products.pro_plus ? "pro_plus" : "pro";
          subscriptionStatus = state;
        }
      }
      if (stripe) {
        // Look up each configured price so multiple subscriptions and out-of-order events resolve to the current entitlement.
        for (const product of [products.pro, products.pro_plus]) {
          if (!product) continue;
          for (const state of ["active", "trialing"]) {
            const query = new URLSearchParams({ customer: id, price: product, status: state, limit: "1" });
            const result = await api("subscriptions?" + query);
            if (!Array.isArray(result.data)) throw new Error("Invalid subscription list");
            if (result.data.length) { grant(product, state); break; }
          }
        }
      } else {
        const state = await api("customers/external/" + encodeURIComponent(id) + "/state");
        if (state.external_id !== id || typeof state.id !== "string") throw new Error("Invalid customer state");
        customer = state.id;
        for (const sub of state.active_subscriptions) grant(sub.product_id, sub.status || "active");
      }
      db.transaction(() => {
        const changed = db.query("UPDATE billing_accounts SET customer=?,status=? WHERE reference=? AND revision=?")
          .run(customer, subscriptionStatus, row.reference, row.revision);
        if (changed.changes) db.query("UPDATE users SET plan=? WHERE id=?").run(plan, row.owner);
      })();
      return reply({ received: true });
    } catch {
      return reply({ error: "Billing reconciliation unavailable" }, 503);
    }
  }
  const pending = new Map<number, Set<Promise<Response>>>();
  async function session(owner: number, action: "checkout" | "portal", plan?: unknown) {
    const sessions = pending.get(owner) ?? new Set();
    pending.set(owner, sessions);
    const result = openSession(owner, action, plan);
    sessions.add(result);
    try { return await result; }
    finally {
      sessions.delete(result);
      if (!sessions.size) pending.delete(owner);
    }
  }

  async function close(owner: number) {
    db.query("INSERT OR IGNORE INTO billing_closures(owner) VALUES(?)").run(owner);
    await Promise.allSettled(pending.get(owner) ?? []);
    const rows = db.query<{provider: string; customer: string; reference: string}, [number]>(
      "SELECT provider,customer,reference FROM billing_accounts WHERE owner=?").all(owner);
    for (const row of rows) {
      const isStripe = row.provider === "stripe";
      if (isStripe && !row.customer) continue;
      const credential = isStripe ? env.STRIPE_SECRET_KEY : env.POLAR_ACCESS_TOKEN;
      const host = isStripe ? "https://api.stripe.com/v1/" :
        env.POLAR_SANDBOX === "1" ? "https://sandbox-api.polar.sh/v1/" : "https://api.polar.sh/v1/";
      const path = isStripe ? "customers/" + encodeURIComponent(row.customer) :
        "customers/external/" + encodeURIComponent(row.reference) + "?anonymize=true";
      try {
        if (!credential) throw new Error("Missing provider credentials");
        const res = await fetch(host + path, { method: "DELETE", headers: { Authorization: `Bearer ${credential}` },
          redirect: "error", signal: AbortSignal.timeout(15000) });
        if (!res.ok && res.status !== 404) throw new Error("Billing cancellation failed");
      } catch {
        throw new WriteError(503, "Could not close billing. Retry account deletion.");
      }
    }
  }
  return { session, webhook, status, close };
}
