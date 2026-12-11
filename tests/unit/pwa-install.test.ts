import { describe, expect, it } from "vitest";
import { installMode } from "@/components/pwa/install-mode";

describe("installMode", () => {
  it.each([
    [{ hasPrompt: true, isStandalone: false, isIos: false }, "prompt"],
    [{ hasPrompt: true, isStandalone: false, isIos: true }, "prompt"],
    [{ hasPrompt: false, isStandalone: false, isIos: true }, "ios-steps"],
    [{ hasPrompt: false, isStandalone: false, isIos: false }, "hidden"],
    [{ hasPrompt: true, isStandalone: true, isIos: false }, "hidden"],
    [{ hasPrompt: false, isStandalone: true, isIos: true }, "hidden"],
  ] as const)("%j -> %s", (input, mode) => expect(installMode(input)).toBe(mode));
});
