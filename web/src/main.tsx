import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { Auth, ProfileFields, type Profile } from "./Auth";
import { Chat } from "./Chat";
import { GroupPage } from "./Group";
import "./styles.css";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

function Cart({ cart, onChange, onGroup }: { cart: any; onChange: (cart: any) => void; onGroup: () => void }) {
  return (
    <section className="card">
      <h3>Cart</h3>
      {!cart?.items.length ? (
        <p className="muted">Empty</p>
      ) : (
        <>
          <p className="muted">{cart.restaurant_name} · ~{cart.eta_minutes} min</p>
          <ul className="lines">
            {cart.items.map((i: any) => (
              <li key={i.dish_id}>
                <span>{i.quantity} × {i.name}</span>
                <span>₹{i.line_total}</span>
                <button className="link" aria-label={`Remove ${i.name}`} onClick={async () => onChange(await api(`/cart/items/${i.dish_id}`, "DELETE"))}>remove</button>
              </li>
            ))}
          </ul>
          <p className="total"><span>Total</span><span>₹{cart.total}</span></p>
          {cart.warnings.map((w: string) => <p key={w} className="warning">{w}</p>)}
        </>
      )}
      <button className="ghost" onClick={onGroup}>Start group order</button>
    </section>
  );
}

function Orders({ orders, refresh }: { orders: any[]; refresh: () => void }) {
  return (
    <section className="card">
      <h3>Orders</h3>
      {!orders.length && <p className="muted">No orders yet</p>}
      {orders.slice(0, 3).map((o) => (
        <div key={o.order_id} className="order">
          <p><strong>{o.restaurant_name}</strong> · ₹{o.total}</p>
          <p className="muted">{o.items.map((i: any) => `${i.quantity} × ${i.name}`).join(", ")}</p>
          {o.status === "CANCELLED" ? (
            <p className="error">Cancelled</p>
          ) : (
            <>
              <progress value={STEPS.indexOf(o.status) + 1} max={STEPS.length} />
              <p className="muted">{o.status.replaceAll("_", " ").toLowerCase()}</p>
            </>
          )}
          {o.can_cancel && (
            <button className="link" onClick={() => api(`/orders/${o.order_id}/cancel`, "POST").catch((e) => alert(e.message)).then(refresh)}>Cancel order</button>
          )}
        </div>
      ))}
    </section>
  );
}

function Settings({ user, onSaved }: { user: any; onSaved: (user: any) => void }) {
  const [profile, setProfile] = useState<Profile>(user);
  const [note, setNote] = useState("");
  const [token, setToken] = useState("");
  return (
    <details className="card">
      <summary>Profile and MCP access</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const { name, city, address, diet, allergens, budget } = profile;
            // Let the server pick a new default address when the city changes.
            const patch = { name, city, diet, allergens, budget, ...(city === user.city ? { address } : {}) };
            const saved = (await api("/me", "PUT", patch)).user;
            setProfile(saved);
            onSaved(saved);
            setNote("Saved");
          } catch (err) {
            setNote((err as Error).message);
          }
        }}
      >
        <ProfileFields value={profile} onChange={setProfile} />
        <button type="submit">Save</button> <span className="muted">{note}</span>
      </form>
      <p className="muted">Use Twiggy from Claude, Cursor or MCP Inspector at <code>{location.origin}/mcp</code>.</p>
      <button className="ghost" onClick={async () => setToken((await api("/me/mcp-token", "POST")).token)}>Create MCP token</button>
      {token && <p><code className="token">{token}</code><br /><span className="muted">Shown once. Keep it private.</span></p>}
    </details>
  );
}

function App() {
  const [user, setUser] = useState<any>(undefined);
  const [cart, setCart] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [tracking, setTracking] = useState<{ order_id: string; status: string }>();
  const [weather, setWeather] = useState<string>();

  const refresh = useCallback(async () => {
    const [c, o] = await Promise.all([api("/cart"), api("/orders")]);
    setCart(c);
    setOrders(o.orders);
  }, []);

  useEffect(() => {
    api("/me").then((r) => setUser(r.user), () => setUser(null));
  }, []);

  useEffect(() => {
    if (!user) return;
    void refresh();
    api("/suggestions").then((s) => setWeather(`${s.suggestion} (${s.summary}, ${Math.round(s.temperature_c)}°C)`), () => {});
    const stream = new EventSource("/api/orders/stream"); // live order tracking
    stream.onmessage = (e) => {
      const event = JSON.parse(e.data);
      if (!event.order_id) return;
      setTracking(event);
      void refresh();
    };
    return () => stream.close();
  }, [user?.id, refresh]);

  const groupCode = location.pathname.match(/^\/g\/([^/]+)/)?.[1];

  if (user === undefined) return null;
  if (!user) return <Auth onDone={setUser} />;
  if (groupCode) {
    return (
      <>
        <header>
          <h1>Genie <span>by Twiggy</span></h1>
          <a className="link" href="/">Back to chat</a>
        </header>
        <GroupPage code={groupCode} user={user} />
      </>
    );
  }
  const last = orders.find((o) => o.status !== "CANCELLED");
  return (
    <>
      <header>
        <h1>Genie <span>by Twiggy</span></h1>
        <span className="muted">{user.name} · {user.city} · {user.diet}{user.allergens.length ? ` · no ${user.allergens.join(", ")}` : ""}</span>
        <button className="link" onClick={async () => { await api("/auth/logout", "POST"); location.reload(); }}>Log out</button>
      </header>
      <main>
        <Chat weather={weather} tracking={tracking} onCart={setCart} onOrder={() => void refresh()} usual={last && `my usual from ${last.restaurant_name}`} />
        <aside>
          <Cart
            cart={cart}
            onChange={setCart}
            onGroup={async () => {
              const group = await api("/groups", "POST");
              location.href = `/g/${group.code}`;
            }}
          />
          <Orders orders={orders} refresh={() => void refresh()} />
          <Settings user={user} onSaved={(u) => { setUser(u); void refresh(); }} />
        </aside>
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
