export const EDIT_DETAILS_BUTTON_ID = "customer-edit-details";
export const ADD_CUSTOMER_BUTTON_ID = "customers-add";
export const MERGE_BUTTON_ID = "customer-merge";
export const NEW_JOB_BUTTON_ID = "customer-new-job";
export const DELETE_BUTTON_ID = "customer-delete";

/**
 * Radix returns focus after a dialog closes only to a Trigger. These dialogs open from state, so without this the
 * focus would drop to the page body. Put it back on the button that opened the dialog, unless another dialog has
 * just opened (the edit dialog hands over to the merge dialog).
 */
export function restoreFocusTo(id: string) {
  return (event: Event) => {
    event.preventDefault();
    if (document.querySelector('[role="dialog"]')) return;
    document.getElementById(id)?.focus();
  };
}
