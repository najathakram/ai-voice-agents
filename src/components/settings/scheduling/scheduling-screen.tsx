"use client";

import { useRef } from "react";
import type { SchedulingSetup } from "@/modules/scheduling/types";
import { ClosedDaysSection } from "./closed-days-section";
import { HoursSection } from "./hours-section";
import type { MemberOption } from "./model";
import { PeopleSection } from "./people-section";
import { useToastHost } from "./toast-host";
import { TypesSection } from "./types-section";

/**
 * The Scheduling settings screen for owners and managers: people who do visits, visit types, opening hours and
 * closed days. One status region and toast serve all four sections (L-015); every change that can be taken back
 * offers Undo, and the ones that cannot be taken back with one click ask first.
 */
export function SchedulingScreen({
  setup,
  members,
  today,
  timezoneLabel,
}: {
  setup: SchedulingSetup;
  /** Null when the team list could not be read. */
  members: MemberOption[] | null;
  /** The business's calendar day, "2026-12-11". */
  today: string;
  timezoneLabel: string;
}) {
  const root = useRef<HTMLElement>(null);
  const toast = useToastHost(() => root.current?.focus());

  return (
    <section ref={root} tabIndex={-1} aria-labelledby="scheduling-heading" className="flex max-w-3xl flex-col gap-10 outline-none">
      <div className="flex flex-col gap-1">
        <h1 id="scheduling-heading" className="text-2xl font-semibold">Scheduling</h1>
        <p className="text-sm text-muted-foreground">Who does visits, what kinds of visit there are, and when you are open. Your receptionist books only inside these rules.</p>
      </div>
      <PeopleSection people={setup.staff} types={setup.types} staffTypes={setup.staffTypes} members={members} show={toast.show} />
      <TypesSection types={setup.types} show={toast.show} />
      <HoursSection hours={setup.hours} timezoneLabel={timezoneLabel} show={toast.show} />
      <ClosedDaysSection closedDates={setup.closedDates} today={today} show={toast.show} />
      {toast.node}
    </section>
  );
}
