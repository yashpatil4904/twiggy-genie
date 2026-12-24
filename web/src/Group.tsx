import { useEffect, useState } from "react";
import { api } from "./api";

export function GroupPage({ code, user }: { code: string; user: any }) {
  const [group, setGroup] = useState<any>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = async () => {
    try {
      setGroup(await api(`/groups/${code}/join`, "POST"));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [code]);

  const search = async () => {
    const result = await api(`/restaurants?query=${encodeURIComponent(query)}&limit=5`);
    setHits(result.restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => ({ ...d, restaurant: r.name }))));
  };

  if (error) return <p className="error card">{error}</p>;
  if (!group) return <p className="card">Joining group order…</p>;

  return (
    <main>
      <section className="card">
        <h2>Group order</h2>
        <p className="muted">Host {group.host_name} · {group.status.toLowerCase()} · deliver to {group.delivery_address}</p>
        <p>Share this page’s link. Friends sign in and add dishes. Each dish is checked against the friend who adds it.</p>
        <p className="muted">Members: {group.members.map((m: any) => m.name).join(", ")}</p>
        {group.status === "OPEN" && (
          <form className="composer" onSubmit={(e) => { e.preventDefault(); void search(); }}>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a dish" />
            <button type="submit">Search</button>
          </form>
        )}
        <ul className="lines">
          {hits.map((d) => (
            <li key={d.dish_id}>
              <span>{d.name} · {d.restaurant} · ₹{d.price}</span>
              <button className="link" onClick={async () => {
                try {
                  setGroup(await api(`/groups/${code}/items`, "POST", { dish_id: d.dish_id }));
                  setNote(`Added ${d.name}`);
                } catch (err) {
                  setNote((err as Error).message);
                }
              }}>Add</button>
            </li>
          ))}
        </ul>
        {note && <p className="muted">{note}</p>}
      </section>
      <aside>
        <section className="card">
          <h3>{group.restaurant_name ?? "No dishes yet"}</h3>
          <ul className="lines">
            {group.items.map((i: any) => (
              <li key={`${i.added_by_id}-${i.dish_id}`}>
                <span>{i.quantity} × {i.name} · {i.added_by}</span>
                <span>₹{i.line_total}</span>
              </li>
            ))}
          </ul>
          <p className="total"><span>Total</span><span>₹{group.total}</span></p>
          {group.is_host && group.status === "OPEN" && (
            <button onClick={async () => {
              try {
                let preview = await api(`/groups/${code}/preview`, "POST", {});
                if (preview.status === "needs_high_value_acknowledgement") {
                  if (!confirm(preview.message)) return;
                  preview = await api(`/groups/${code}/preview`, "POST", { acknowledge_high_value: true });
                }
                if (!confirm(`Place this group order for ₹${preview.group.total}?`)) return;
                const order = await api(`/groups/${code}/place`, "POST", { confirmation_id: preview.confirmation_id });
                setNote(`Order ${order.order_id} placed`);
                setGroup(await api(`/groups/${code}`));
              } catch (err) {
                setNote((err as Error).message);
              }
            }}>Preview and place</button>
          )}
          {!group.is_host && <p className="muted">Only {group.host_name} can place the order. You are signed in as {user.name}.</p>}
        </section>
      </aside>
    </main>
  );
}
