import { useState } from "react";
import { api } from "./api";

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"];
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

export interface Profile {
  name: string;
  city: string;
  address: string;
  diet: string;
  allergens: string[];
  budget: number;
}

export function ProfileFields({ value, onChange }: { value: Profile; onChange: (p: Profile) => void }) {
  const set = (patch: Partial<Profile>) => onChange({ ...value, ...patch });
  return (
    <>
      <label>Name<input value={value.name} onChange={(e) => set({ name: e.target.value })} required /></label>
      <div className="row">
        <label>City
          <select value={value.city} onChange={(e) => set({ city: e.target.value })}>
            {CITIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label>Diet
          <select value={value.diet} onChange={(e) => set({ diet: e.target.value })}>
            {DIETS.map((d) => <option key={d}>{d}</option>)}
          </select>
        </label>
        <label>Budget ₹
          <input type="number" min={1} value={value.budget} onChange={(e) => set({ budget: Number(e.target.value) })} />
        </label>
      </div>
      <label>Delivery address<input value={value.address} onChange={(e) => set({ address: e.target.value })} placeholder="Flat, street, area" /></label>
      <fieldset>
        <legend>Allergies</legend>
        {ALLERGENS.map((a) => (
          <label key={a} className="check">
            <input
              type="checkbox"
              checked={value.allergens.includes(a)}
              onChange={(e) => set({ allergens: e.target.checked ? [...value.allergens, a] : value.allergens.filter((x) => x !== a) })}
            />
            {a.replace("_", " ")}
          </label>
        ))}
      </fieldset>
    </>
  );
}

export function Auth({ onDone }: { onDone: (user: any) => void }) {
  const [signup, setSignup] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState<Profile>({ name: "", city: "Bengaluru", address: "", diet: "veg", allergens: [], budget: 500 });
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const body = signup ? { email, password, ...profile } : { email, password };
      onDone((await api(signup ? "/auth/signup" : "/auth/login", "POST", body)).user);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form className="card auth" onSubmit={submit}>
      <h1>Genie <span>by Twiggy</span></h1>
      <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></label>
      <label>Password
        <input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={signup ? "new-password" : "current-password"} />
      </label>
      {signup && <ProfileFields value={profile} onChange={setProfile} />}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit">{signup ? "Create account" : "Log in"}</button>
      <button type="button" className="link" onClick={() => setSignup(!signup)}>
        {signup ? "I already have an account" : "Create a new account"}
      </button>
    </form>
  );
}
