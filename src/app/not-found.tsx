import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <Card>
          <CardHeader>
            <CardTitle as="h1" className="text-2xl">Page not found</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">This page does not exist, or the link is out of date.</p>
            <Button asChild className="min-h-11 w-full"><Link href="/">Go to Today</Link></Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
