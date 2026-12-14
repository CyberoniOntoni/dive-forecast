/** The history page is one narrow column: its own skeleton, so the site page's wide forecast one does not flash first. */
export default function Loading() {
  return (
    <main
      className="mx-auto flex min-h-0 w-full max-w-3xl min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8"
      aria-busy="true"
    >
      <p className="sr-only">Loading</p>
      <header className="flex min-w-0 flex-col gap-2" aria-hidden="true">
        <p className="eyebrow">Site texts</p>
        <div className="h-8 w-2/3 max-w-sm animate-pulse rounded-xl bg-foam/15 sm:h-9" />
      </header>
      {[0, 1, 2].map((row) => (
        <div key={row} className="surface flex flex-col gap-3 p-5 sm:p-6" aria-hidden="true">
          <div className="h-4 w-40 animate-pulse rounded-lg bg-foam/15" />
          <div className="h-16 w-full animate-pulse rounded-xl bg-foam/10" />
        </div>
      ))}
    </main>
  );
}
