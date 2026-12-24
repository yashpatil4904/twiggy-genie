import { useEffect, useRef, useState } from "react";
import { streamChat } from "./api";

interface Trace {
  id: string;
  name: string;
  args: unknown;
  ok?: boolean;
  result?: any;
  ms?: number;
}
interface Message {
  role: "user" | "genie" | "update";
  text: string;
  trace: Trace[];
}

const Recognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

function summary(t: Trace) {
  if (t.ok === undefined) return "running…";
  if (!t.ok) return t.result?.error ?? "error";
  const r = t.result;
  if (r.restaurants) return `${r.total_matches} restaurants`;
  if (r.dishes) return `${r.dishes.length} safe dishes`;
  if (r.order_id) return r.status;
  if (r.orders) return `${r.orders.length} past orders`;
  if (r.cart) return r.status === "ready" ? `preview ₹${r.cart.total}` : "needs confirmation";
  if (r.items) return `cart ₹${r.total}`;
  return "done";
}

function suggestions(usual?: string, weather?: string) {
  const hour = new Date().getHours();
  const meal = hour < 11 ? "a South Indian breakfast" : hour < 16 ? "something for lunch under ₹300" : hour < 19 ? "a street food snack under ₹200" : "a spicy dinner that arrives in 30 minutes";
  return [...(usual ? [usual] : []), ...(weather ? [weather] : []), meal, "a dessert under ₹150", "kuch teekha mangao, 300 ke andar"];
}

export function Chat({ onCart, onOrder, usual, tracking, weather }: { onCart: (cart: any) => void; onOrder: () => void; usual?: string; tracking?: { order_id: string; status: string }; weather?: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const conversation = useRef(crypto.randomUUID());
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" }); // returns a Promise in new browsers, so don't return it
  }, [messages]);

  // Live order status, pushed into the conversation.
  useEffect(() => {
    if (tracking)
      setMessages((all) => [...all, { role: "update", text: `Order update: ${tracking.status.replaceAll("_", " ").toLowerCase()}`, trace: [] }]);
  }, [tracking]);

  // Streamed events belong to the latest reply, which is not necessarily the last line.
  const update = (change: (m: Message) => Message) =>
    setMessages((all) => {
      const at = all.map((m) => m.role).lastIndexOf("genie");
      return all.map((m, i) => (i === at ? change(m) : m));
    });

  const send = async (text: string, spoken = false) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setDraft("");
    setMessages((all) => [...all, { role: "user", text, trace: [] }, { role: "genie", text: "", trace: [] }]);
    let reply = "";
    try {
      await streamChat(text, conversation.current, (e) => {
        if (e.type === "text") {
          reply += e.delta;
          update((m) => ({ ...m, text: m.text + e.delta }));
        } else if (e.type === "tool_call") update((m) => ({ ...m, trace: [...m.trace, { id: e.id, name: e.name, args: e.args }] }));
        else if (e.type === "tool_result")
          update((m) => ({ ...m, trace: m.trace.map((t) => (t.id === e.id ? { ...t, ok: e.ok, result: e.result, ms: e.ms } : t)) }));
        else if (e.type === "cart") onCart(e.cart);
        else if (e.type === "order") onOrder();
        else if (e.type === "error") update((m) => ({ ...m, text: `${m.text}\n\n${e.message}`.trim() }));
      });
    } catch (error) {
      update((m) => ({ ...m, text: (error as Error).message }));
    }
    setBusy(false);
    if (reply && (speak || spoken) && "speechSynthesis" in window) {
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(reply.replace(/[•*]/g, "").replace(/ord_[\w-]+/g, "")));
    }
  };

  const listen = () => {
    const recognition = new Recognition();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.continuous = false;
    let spoken = "";
    recognition.onresult = (e: any) => {
      // Chrome can fire onresult more than once. Keep only the latest final transcript.
      const last = e.results[e.results.length - 1];
      if (last?.isFinal) spoken = last[0].transcript;
    };
    recognition.onend = () => {
      setListening(false);
      if (spoken.trim()) void send(spoken, true);
    };
    recognition.onerror = () => setListening(false);
    speechSynthesis?.cancel();
    setListening(true);
    recognition.start();
  };

  return (
    <section className="chat card">
      <div className="messages" aria-live="polite">
        {messages.length === 0 && (
          <div className="empty">
            <h2>What should I order?</h2>
            {suggestions(usual, weather).map((s) => <button key={s} className="chip" onClick={() => void send(s)}>{s}</button>)}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`message ${m.role}`}>
            {m.trace.length > 0 && (
              <ul className="trace">
                {m.trace.map((t) => (
                  <li key={t.id}>
                    <details>
                      <summary>
                        <code>{t.name}</code> <span className={t.ok === false ? "error" : "muted"}>{summary(t)}{t.ms !== undefined && ` · ${t.ms} ms`}</span>
                      </summary>
                      <pre>{JSON.stringify({ arguments: t.args, result: t.result }, null, 2)}</pre>
                    </details>
                  </li>
                ))}
              </ul>
            )}
            <div className="bubble">{m.text || (busy && m.role === "genie" ? "…" : "")}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Something spicy under ₹300, no peanuts…" aria-label="Message" maxLength={1000} />
        {Recognition && <button type="button" className="ghost" onClick={listen} disabled={busy || listening}>{listening ? "Listening…" : "Speak"}</button>}
        <button type="submit" disabled={busy || !draft.trim()}>Send</button>
      </form>
      <label className="check muted"><input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} />Read replies aloud</label>
    </section>
  );
}
