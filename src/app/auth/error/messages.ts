const MESSAGES: Record<string, string> = {
  link_invalid:
    "This sign-in link is invalid or has expired. Ask your administrator to send a new invitation, or reset your password.",
  link_missing: "This sign-in link is incomplete. Open the link from your email again.",
  no_membership:
    "Your account is not linked to an active business. Ask the person who invited you, or contact us if you think this is a mistake.",
};

/** The words on the sign-in error page. `suspended`: the signed-in person belongs to a business that is suspended. */
export function errorMessage(reason: string | undefined, suspended: boolean): string {
  if (reason === "no_membership" && suspended) {
    return "Your business is suspended, so you cannot sign in to it right now. Contact us to find out why and how to get it back.";
  }
  return (reason && MESSAGES[reason]) ?? "Something went wrong while signing you in.";
}
