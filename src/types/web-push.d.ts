// web-push 4.0.0 ships no types. Only what push.ts uses.
declare module "web-push" {
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      TTL: number;
      urgency: "very-low" | "low" | "normal" | "high";
      topic: string;
      timeout: number;
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
    },
  ): Promise<{ statusCode: number }>;
}
