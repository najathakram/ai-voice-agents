export type InstallMode = "prompt" | "ios-steps" | "hidden";

/** What the "Install app" menu item does: run the browser prompt, show the iPhone steps, or not appear. */
export function installMode(input: { hasPrompt: boolean; isStandalone: boolean; isIos: boolean }): InstallMode {
  if (input.isStandalone) return "hidden";
  if (input.hasPrompt) return "prompt";
  if (input.isIos) return "ios-steps";
  return "hidden";
}
