"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { EditDetailsDialog, type EditTarget } from "./edit-details-dialog";
import { ADD_CUSTOMER_BUTTON_ID } from "./focus";
import { customersHref } from "./href";

const BLANK: EditTarget = { id: "", name: null, phoneE164: null, phone: null, email: null, address: null, version: 0, canMerge: false };

/** "Add customer": the edit form with nothing filled in. Every role that can change a customer can add one. Opens the new customer on save. */
export function AddCustomer() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button id={ADD_CUSTOMER_BUTTON_ID} type="button" className="min-h-11" onClick={() => setOpen(true)}>
        Add customer
      </Button>
      <EditDetailsDialog
        open={open}
        onOpenChange={setOpen}
        d={BLANK}
        draft={null}
        onMerge={() => {}}
        creating
        onCreated={(id) => router.push(customersHref({ filter: "all", c: id }))}
      />
    </>
  );
}
