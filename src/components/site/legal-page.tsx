export function DraftNotice() {
  return <p role="note" className="rounded-xl bg-[#FBF0D9] p-4 font-semibold text-[#8A5300]">DRAFT, not yet approved by the owner or a lawyer. Do not treat this as final.</p>;
}

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <article className="mx-auto max-w-3xl px-5 pb-20 pt-8 [&_h2]:mt-8 [&_h2]:text-2xl [&_h2]:font-bold [&_p]:mt-3 [&_p]:text-muted-foreground">
      <h1 className="mb-6 text-4xl font-bold tracking-tight">{title}</h1>
      {children}
    </article>
  );
}
