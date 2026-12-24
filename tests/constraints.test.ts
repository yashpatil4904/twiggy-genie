import { describe, expect, it } from "vitest";
import { clarifyingQuestion, isNo, isYes, parseConstraints, quantityEdit } from "../src/agent/constraints.ts";

const parse = (text: string) => parseConstraints(text).constraints;

describe("reading constraints from text", () => {
  it("reads the headline request", () => {
    expect(parse("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian")).toEqual({
      allergens: ["peanut"], diet: "veg", max_total: 300, max_eta_minutes: 30,
    });
  });

  it.each([
    ["a vegetarian dinner without dairy under 350", ["dairy"]],
    ["chinese food, I am allergic to soy", ["soy"]],
    ["jain food, gluten free", ["gluten"]],
    ["no nuts please", ["peanut", "tree_nut"]],
    ["nothing with nuts", ["peanut", "tree_nut"]],
    ["I can't eat gluten", ["gluten"]],
    ["no peanuts or dairy", ["peanut", "dairy"]],
    ["I'm allergic to tree nuts and shellfish", ["tree_nut", "shellfish"]],
    ["mujhe peanut se allergy hai", ["peanut"]],
    ["bina anda wala kuch", ["egg"]],
  ])("finds allergens in %s", (text, allergens) => {
    expect(parse(text).allergens).toEqual(allergens);
  });

  it("does not treat a requested food as an allergen", () => {
    expect(parse("egg fried rice please").allergens).toEqual([]);
    expect(parse("I want prawn curry").allergens).toEqual([]);
    expect(parse("chicken biryani for two").diet).toBeUndefined();
  });

  it("keeps minutes and rupees apart", () => {
    expect(parse("something within 25 minutes")).toMatchObject({ max_eta_minutes: 25, max_total: undefined });
    expect(parse("teekha khana 300 ke andar").max_total).toBe(300);
  });

  it("flags allergies we cannot check", () => {
    expect(parseConstraints("I am allergic to sesame").unverifiable).toEqual(["sesame"]);
  });

  it("only accepts a plain yes", () => {
    for (const yes of ["yes", "Yes.", "yes please", "haan", "place the order", "go ahead", "ok place it"]) expect(isYes(yes), yes).toBe(true);
    for (const no of ["yes but make it two", "ok", "yesterday's order", "no", "is it yes?"]) expect(isYes(no), no).toBe(false);
    expect(isNo("no thanks")).toBe(true);
  });

  it("asks only when there is nothing to act on", () => {
    const fresh = { hasCart: false, hasHistory: false };
    expect(clarifyingQuestion("something nice", fresh)).toBeTruthy();
    expect(clarifyingQuestion("make it two", fresh)).toBeTruthy();
    expect(clarifyingQuestion("get me a light jain lunch", fresh)).toBeNull();
    expect(clarifyingQuestion("a dessert under 150", fresh)).toBeNull();
    expect(clarifyingQuestion("make it two", { hasCart: true, hasHistory: true })).toBeNull();
  });

  it("reads plain quantity edits", () => {
    expect(quantityEdit("make it two")).toEqual({ kind: "set", quantity: 2 });
    expect(quantityEdit("Make it 3.")).toEqual({ kind: "set", quantity: 3 });
    expect(quantityEdit("one more")).toEqual({ kind: "more" });
    expect(quantityEdit("double it")).toEqual({ kind: "double" });
    expect(quantityEdit("yes but make it two")).toBeNull();
  });
});
