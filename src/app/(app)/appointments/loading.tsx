import { AppointmentsSkeleton } from "@/components/appointments/screen-states";
import { SCREEN } from "@/components/appointments/words";

export default function Loading() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">{SCREEN.title}</h1>
      <AppointmentsSkeleton />
    </div>
  );
}
