const MESSAGES: Record<string, string> = {
  link_invalid:
    "This link does not work any more. It may have been used already, or it may have run out. If you need help, write to hello@oiee.io.",
  reset_invalid:
    "This reset link does not work any more. It may have been used already, or it may have run out. If you have already saved a new password, sign in with it. If not, ask for a new link.",
  try_again: "We could not open your link just now. Go back and press Continue again. If this keeps happening, write to hello@oiee.io.",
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
