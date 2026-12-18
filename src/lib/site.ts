import { APP_ORIGIN } from "@/lib/site-host";

export const SIGN_IN_URL = `${APP_ORIGIN}/auth/login`;
export const SIGN_UP_URL = `${APP_ORIGIN}/auth/sign-up`;
/** The one sign-up flag, read on the server only: set SITE_SIGNUP_OPEN=true (and redeploy) to show "Get started" and the sign-up links and screen. Off, /auth/sign-up shows a closed card. */
export const SIGNUP_OPEN = process.env.SITE_SIGNUP_OPEN === "true";
export const CONTACT_EMAIL: string | null = "hello@oiee.io";
export const CTA = SIGNUP_OPEN ? { label: "Get started", href: SIGN_UP_URL } : { label: "Talk to us", href: "#contact" };
