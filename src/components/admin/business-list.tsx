"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { STATUS_LABEL, filterTenants, type TenantFilter, type TenantStatus } from "@/modules/platform/model";

export interface BusinessRow {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  created: string;
  activeMembers: number;
  openInvitations: number;
  answered7d: number;
}

const FILTERS: { value: TenantFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "onboarding", label: "Setting up" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
];

/** The businesses table. A list longer than eight gets a search field and a status filter. */
export function BusinessList({ rows }: { rows: BusinessRow[] }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<TenantFilter>("all");
  const filterable = rows.length > 8;
  const shown = filterable ? filterTenants(rows, query, status) : rows;
  return (
    <div className="mt-6 min-w-0">
      {filterable && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <div className="w-full max-w-sm">
            <Label htmlFor="business-search" className="sr-only">
              Search businesses
            </Label>
            <Input
              id="business-search"
              type="search"
              placeholder="Search by name"
              className="min-h-11"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div role="group" aria-label="Status" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <Button
                key={f.value}
                type="button"
                variant={status === f.value ? "secondary" : "outline"}
                aria-pressed={status === f.value}
                className="min-h-11"
                onClick={() => setStatus(f.value)}
              >
                {f.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      {shown.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-muted-foreground">
            No business matches.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              setQuery("");
              setStatus("all");
            }}
          >
            Clear
          </Button>
        </div>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-lg border">
          <Table data-testid="admin-tenants">
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Active people</TableHead>
                <TableHead className="text-right">Open invitations</TableHead>
                <TableHead className="text-right">Calls answered, 7 days</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-medium">
                    <Link href={`/admin/tenants/${t.id}`} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
                      {t.name}
                    </Link>
                  </TableCell>
                  <TableCell>{STATUS_LABEL[t.status]}</TableCell>
                  <TableCell>{t.created}</TableCell>
                  <TableCell className="text-right">{t.activeMembers}</TableCell>
                  <TableCell className="text-right">{t.openInvitations}</TableCell>
                  <TableCell className="text-right">{t.answered7d}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
