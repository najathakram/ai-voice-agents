import { APP_ORIGIN } from "@/lib/site-host";

export const SIGN_IN_URL = `${APP_ORIGIN}/auth/login`;
export const SIGN_UP_URL = `${APP_ORIGIN}/auth/sign-up`;
/** Sign-up stays dark until Terms and Privacy are approved: set SITE_SIGNUP_OPEN=true (read at build) to show "Get started". */
export const SIGNUP_OPEN = process.env.SITE_SIGNUP_OPEN === "true";
/** OWNER TO CONFIRM: the public contact address. Null shows a visible "to be confirmed" marker, never a guess. */
export const CONTACT_EMAIL: string | null = null;
export const CTA = SIGNUP_OPEN ? { label: "Get started", href: SIGN_UP_URL } : { label: "Talk to us", href: "#contact" };
