/** Rows asked for per request: under PostgREST's own 1,000-row answer limit, so a short page always means the end. */
const PAGE = 500;

/**
 * Reads one filter in id order, page after page, up to `cap` rows (`build` adds `id > afterId` and `limit(size)`).
 * `capped` is true when more than `cap` rows matched; null means a page failed to read (the caller fails closed).
 */
export async function readPagesById<T extends { id: string }>(
  build: (afterId: string | null, size: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  cap: number,
): Promise<{ rows: T[]; capped: boolean } | null> {
  const rows: T[] = [];
  let after: string | null = null;
  for (;;) {
    const size = Math.min(PAGE, cap + 1 - rows.length);
    const { data, error } = await build(after, size);
    if (error || !data) return null;
    rows.push(...data);
    if (rows.length > cap) return { rows: rows.slice(0, cap), capped: true };
    if (data.length < size) return { rows, capped: false };
    after = data[data.length - 1]!.id;
  }
}
