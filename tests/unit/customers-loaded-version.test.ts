import { describe, expect, it } from "vitest";
import { afterOwnSave, reconcile, startState } from "@/components/customers/loaded-version";

/** C1: a form adopts a version only from its own save, or from a refresh where what it edits is unchanged. */
describe("the version a form loaded", () => {
  const loaded = { version: 5, saved: "Call Sam" };

  it("keeps its version when another person changed what the form edits, even after the person's own change on the screen", () => {
    // Bob saves another next step (v6), then Alice changes the stage (v7): the page arrives at v7 with Bob's text.
    expect(reconcile(loaded, { version: 6, saved: "Bob's step" })).toEqual(loaded);
    expect(reconcile(loaded, { version: 7, saved: "Bob's step" })).toEqual(loaded);
  });

  it("moves on when only other fields changed (a stage, an owner): what the form edits is as it loaded it", () => {
    expect(reconcile(loaded, { version: 7, saved: "Call Sam" })).toEqual({ version: 7, saved: "Call Sam" });
  });

  it("never goes back to an older version", () => {
    expect(reconcile({ version: 6, saved: "Call Sam" }, { version: 5, saved: "Call Sam" })).toEqual({ version: 6, saved: "Call Sam" });
  });

  it("takes the version its own save returned, without waiting for a refresh", () => {
    const after = afterOwnSave(6, "New step");
    expect(after).toEqual({ version: 6, saved: "New step" });
    // The page has not refreshed yet and still shows the old row: nothing changes.
    expect(reconcile(after, { version: 5, saved: "Call Sam" })).toEqual(after);
  });

  it("re-reads what is saved once the refresh shows the version it holds (the server trims, the form may not have)", () => {
    expect(reconcile(afterOwnSave(6, " New step "), { version: 6, saved: "New step" })).toEqual({ version: 6, saved: "New step" });
  });

  it("after its own save, still refuses to adopt someone else's later change to the same fields", () => {
    const after = afterOwnSave(6, "New step");
    expect(reconcile(after, { version: 7, saved: "Bob's step" })).toEqual(after);
    expect(reconcile(after, { version: 8, saved: "New step" })).toEqual({ version: 8, saved: "New step" });
  });

  it("takes the versions the person's own changes to this job returned (Done, then its Undo), one step at a time", () => {
    expect(reconcile(loaded, { version: 5, saved: "Call Sam" }, new Set([6])).version).toBe(6);
    expect(reconcile(loaded, { version: 7, saved: "" }, new Set([6, 7])).version).toBe(7);
    // The refresh shows exactly the version the form holds: in step with the cleared step.
    expect(reconcile({ version: 6, saved: "Call Sam" }, { version: 6, saved: "" })).toEqual({ version: 6, saved: "" });
  });

  it("never jumps over a version someone else wrote: Bob's v6, then the person's own v7", () => {
    expect(reconcile(loaded, { version: 7, saved: "Bob's details" }, new Set([7]))).toEqual(loaded);
    expect(reconcile(loaded, { version: 7, saved: "Bob's step" }, new Set())).toEqual(loaded);
    expect(reconcile(loaded, { version: 7, saved: "Bob's step" }, undefined)).toEqual(loaded);
    // Own v6 and v8 with Bob's v7 between: moves to v6 and stops.
    expect(reconcile(loaded, { version: 8, saved: "Bob's step" }, new Set([6, 8])).version).toBe(6);
  });
});

/** F2: a form that comes back from another screen with the text typed before it left starts from the version that text was typed against. */
describe("a form that returns with a draft", () => {
  const typedAgainst = { version: 5, saved: "1 Old Road" };
  const nowSaved = { version: 6, saved: "9 New Road" };

  it("starts at the page's version when it carries nothing", () => {
    expect(startState(nowSaved)).toEqual(nowSaved);
    expect(startState(nowSaved, null)).toEqual(nowSaved);
  });

  it("starts at the version the draft was typed against, not the newer one on the page", () => {
    expect(startState(nowSaved, typedAgainst)).toEqual(typedAgainst);
  });

  it("then keeps that version through the refresh that shows Bob's change, so Save is refused", () => {
    const state = startState(nowSaved, typedAgainst);
    expect(reconcile(state, nowSaved).version).toBe(5);
  });

  it("still follows a refresh that changed only what the form does not edit", () => {
    const state = startState({ version: 6, saved: "1 Old Road" }, typedAgainst);
    expect(reconcile(state, { version: 7, saved: "1 Old Road" })).toEqual({ version: 7, saved: "1 Old Road" });
  });
});
