import { createClient } from "@/lib/supabase/client";

/**
 * Browser check used after a save failed without an answer: true only when Supabase says there is no
 * session any more. A network failure is not "signed out", so the caller keeps its normal failure message.
 */
export async function sessionEnded(): Promise<boolean> {
  try {
    const { data, error } = await createClient().auth.getUser();
    if (data.user) return false;
    // A dead refresh token answers 400; a network error has no such status and is not "signed out".
    return error?.status === 400 || error?.status === 401 || error?.status === 403;
  } catch {
    return false;
  }
}
