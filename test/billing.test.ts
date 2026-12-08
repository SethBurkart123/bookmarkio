import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { createBilling } from "../sync-server/billing";

for (const provider of ["stripe", "polar"]) {
  test(provider + " checkout, signed entitlement changes, and customer portal", async () => {
    const stripe = provider === "stripe";
    const secret = "whsec_" + Buffer.from("a billing test secret").toString("base64");
    const env = {
      SYNC_BILLING: "enabled", BILLING_PROVIDER: provider, SYNC_PUBLIC_ORIGIN: "https://bookmarks.example",
      STRIPE_SECRET_KEY: "test-token", POLAR_ACCESS_TOKEN: "test-token",
      STRIPE_WEBHOOK_SECRET: secret, POLAR_WEBHOOK_SECRET: secret,
      STRIPE_PRO_PRICE_ID: "basic", POLAR_PRO_PRODUCT_ID: "basic",
      STRIPE_PRO_PLUS_PRICE_ID: "premium", POLAR_PRO_PLUS_PRODUCT_ID: "premium",
    };
    const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const db = new Database(":memory:");
    db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY, email TEXT, plan TEXT); INSERT INTO users VALUES(1,'a@example.com','free'),(2,'b@example.com','free')");
    const billing = createBilling(db);
    let active = true;
    let failedClose = true;
    let closed = false;
    let reference = "";
    const providerRequest = async (input: RequestInfo | URL, opts?: RequestInit) => {
      const url = new URL(String(input));
      const form = new URLSearchParams(String(opts?.body));
      if (opts?.method === "DELETE") {
        expect(url.pathname).toBe(stripe ? "/v1/customers/cus_1" : "/v1/customers/external/" + reference);
        if (failedClose) return new Response(null, { status: 503 });
        closed = true;
        return new Response(null, { status: 204 });
      }
      switch (url.pathname) {
        case "/v1/customers/":
          reference = JSON.parse(String(opts?.body)).external_id;
          return Response.json({ id: "cus_1" });
        case "/v1/customers": return Response.json({ id: "cus_1" });
        case "/v1/checkout/sessions":
          expect(form.get("customer")).toBe("cus_1");
          expect(form.get("line_items[0][price]")).toBe("premium");
          return Response.json({ url: "https://pay.example/checkout" });
        case "/v1/checkouts/": {
          const data = JSON.parse(String(opts?.body));
          expect(data.products).toEqual(["premium"]);
          expect(data.customer_id).toBe("cus_1");
          return Response.json({ url: "https://pay.example/checkout" });
        }
        case "/v1/subscriptions":
          expect(url.searchParams.get("customer")).toBe("cus_1");
          return Response.json({ data: active && url.searchParams.get("price") === "premium" && url.searchParams.get("status") === "active" ? [{ id: "sub_id" }] : [] });
        case "/v1/customers/external/" + reference + "/state":
          return Response.json({ external_id: reference, id: "cus_1", active_subscriptions: active ? [{ product_id: "premium", status: "active" }] : [] });
        case "/v1/billing_portal/sessions":
          expect(form.get("customer")).toBe("cus_1");
          return Response.json({ url: "https://pay.example/portal" });
        case "/v1/customer-sessions/":
          expect(JSON.parse(String(opts?.body)).customer_id).toBe("cus_1");
          return Response.json({ customer_portal_url: "https://pay.example/portal" });
        default: throw new Error("Unexpected request " + url);
      }
    };
    const mock = spyOn(globalThis, "fetch").mockImplementation(Object.assign(providerRequest, { preconnect: fetch.preconnect }));
    try {
      expect(await (await billing.session(1, "checkout", "pro_plus")).json()).toEqual({ url: "https://pay.example/checkout" });
      const raw = JSON.stringify(stripe ? { type: "customer.subscription.created", data: { object: { customer: "cus_1" } } } :
        { type: "customer.state_changed", data: { external_id: reference } });
      const ts = Math.floor(Date.now() / 1000);
      const sig = stripe ? createHmac("sha256", secret).update(ts + "." + raw).digest("hex") :
        createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update("msg_id." + ts + "." + raw).digest("base64");
      const headers = new Headers(stripe ? { "stripe-signature": `t=${ts},v1=${sig}` } :
        { "webhook-id": "msg_id", "webhook-timestamp": String(ts), "webhook-signature": "v1," + sig });
      const deliver = (body: string) => billing.webhook(new Request("https://bookmarks.example/v1/billing/webhook", { method: "POST", headers, body }), body);
      const plans = () => db.query("SELECT plan FROM users ORDER BY id").values().flat();
      expect((await deliver(raw + " ")).status).toBe(400);
      expect(plans()).toEqual(["free", "free"]);
      expect((await deliver(raw)).status).toBe(200);
      expect(plans()).toEqual(["pro_plus", "free"]);
      expect((await billing.session(1, "checkout")).status).toBe(409);
      expect(await (await billing.session(1, "portal")).json()).toEqual({ url: "https://pay.example/portal" });
      expect((await billing.session(2, "portal")).status).toBe(409);
      active = false;
      expect((await deliver(raw)).status).toBe(200);
      expect(plans()).toEqual(["free", "free"]);
      await expect(billing.close(1)).rejects.toThrow("Retry account deletion");
      expect((await billing.session(1, "checkout")).status).toBe(409);
      failedClose = false;
      await billing.close(1);
      expect(closed).toBe(true);
    } finally {
      mock.mockRestore();
      db.close();
      for (const [key, val] of Object.entries(original)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
  });
}
