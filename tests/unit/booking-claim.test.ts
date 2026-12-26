import { describe, expect, it } from "vitest";
import { claimsBooking } from "@/modules/calls/booking-claim";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";

const slot = { en: "Tuesday, December 29 at 9 am", es: "el martes 29 de diciembre a las 9 de la mañana" };

describe("claimsBooking (Q185)", () => {
  // Every fixed line in both languages: only `booked` says a visit is booked.
  it.each(Object.entries(FIXED_LINES).flatMap(([key, pair]) => (["en", "es"] as const).map((lang) => [key, lang, pair[lang].replace(/\{\w+\}/g, slot[lang])] as const)))(
    "fixed line %s (%s)",
    (key, _lang, line) => expect(claimsBooking(line)).toBe(key === "booked"),
  );

  it.each([
    "You're booked for Tuesday.",
    "You’re all booked for Friday at 2 pm.",
    "Great, you are now scheduled for tomorrow. Anything else?",
    "You're booked for Tuesday, is there anything else I can help with?",
    "Your visit is confirmed.",
    "Your appointment has been scheduled for Monday.",
    "That's booked.",
    "All booked for Tuesday.",
    "Booked for Tuesday at nine.",
    "I've booked you for Tuesday.",
    "I have scheduled your visit for Friday.",
    "I booked the estimate for Monday at 9.",
    "I've put you down for Thursday.",
    "We've got you down for 3 pm.",
    "You're all set for Tuesday.",
    "Your visit is set.",
    "You're on the calendar for Monday.",
    "No problem, you're booked.",
    "I can't change the price, but you're booked for Tuesday.",
    "You're booked for Tuesday and someone will call you the day before.",
    "Su cita está confirmada para el lunes.",
    "Le agendé la visita para el martes.",
    "Ya quedó agendado.",
    "He reservado su visita.",
  ])("a claim: %s", (line) => expect(claimsBooking(line)).toBe(true));

  it.each([
    "Want me to book it?",
    "Before I book it, what is your name?",
    "So you want it scheduled for Tuesday?",
    "Are you already booked?",
    "It isn't confirmed yet.",
    "Nothing is booked until someone calls you.",
    "No visit is booked.",
    "I can't confirm that.",
    "Online booking is not available yet.",
    "Someone will call to set one up.",
    "Once it's confirmed, you'll get a call.",
    "If that's booked, I'll tell you.",
    "I'll get that booked for you after you say yes.",
    "Your visit will be scheduled by the team.",
    "I can get you scheduled.",
    "Sorry, that time is already booked.",
    "We're fully booked that day.",
    "I've scheduled a call back for you.",
    "I've set up a callback.",
    "I've confirmed your number.",
    "You're all set, someone will call you back.",
    "This call is recorded.",
    "Aún no está confirmada.",
    "Antes de que quede reservada, ¿cuál es su nombre?",
    "Voy a dejar la visita agendada cuando me confirme.",
    "¿Quiere que quede reservada?",
  ])("not a claim: %s", (line) => expect(claimsBooking(line)).toBe(false));
});
