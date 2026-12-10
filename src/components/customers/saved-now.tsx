/** What is saved now, shown beside a refused save so the person can compare it with what they typed. */
export function SavedNow({ rows }: { rows: readonly { label: string; value: string | null }[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-2 text-sm" data-testid="saved-now">
      <p className="font-medium">Saved now</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd className="break-words whitespace-pre-wrap">{r.value && r.value.trim() ? r.value : "Not known"}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
