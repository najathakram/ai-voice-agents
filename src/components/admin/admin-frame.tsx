import Link from "next/link";
import { AuthSignOut } from "@/components/auth-sign-out";

/**
 * The frame of every platform admin page. It sits outside the business shell (an admin need not belong to any business).
 * It is rendered only after the guard has passed or for an admin who must finish the code check, never for anyone else.
 */
export function AdminFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-svh bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 md:px-8">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Platform admin</p>
            <p className="text-xs text-muted-foreground">Everything you open here is recorded.</p>
          </div>
          <nav aria-label="Platform admin" className="flex items-center gap-4 text-sm">
            <Link href="/admin" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
              Businesses
            </Link>
            <Link href="/admin/keys" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
              Provider keys
            </Link>
            <Link href="/account/security" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
              Security
            </Link>
          </nav>
          <div className="ml-auto w-32">
            <AuthSignOut variant="outline" />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl min-w-0 px-4 py-6 md:px-8">{children}</main>
    </div>
  );
}
