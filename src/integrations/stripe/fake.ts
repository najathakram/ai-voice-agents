import type { StripeBilling } from "./billing";

/**
 * A strict fake for unit tests (L-409). Every operation not given by the test throws, so code that starts calling an
 * outside service it was not expected to call fails loudly instead of passing on an implicit default. Every call is
 * recorded as { op, args } in order. Nothing here touches the network.
 */
type Ops = {
  [G in keyof StripeBilling]: StripeBilling[G];
};
type Implementation = { [G in keyof Ops]?: Partial<Ops[G]> };

export interface RecordedCall {
  op: string;
  args: unknown[];
}

export interface StrictStripeFake {
  stripe: StripeBilling;
  calls: RecordedCall[];
  /** Calls of one operation, e.g. callsOf("refunds.create"). */
  callsOf(op: string): RecordedCall[];
}

export class StrictFakeError extends Error {
  constructor(op: string) {
    super(`strict fake: ${op} was called but the test did not implement it`);
    this.name = "StrictFakeError";
  }
}

export function createStrictStripeFake(impl: Implementation = {}): StrictStripeFake {
  const calls: RecordedCall[] = [];
  const groups = new Proxy({} as Record<string, unknown>, {
    get(_target, group: string) {
      const implemented = (impl as Record<string, Record<string, unknown> | undefined>)[group] ?? {};
      return new Proxy(
        {},
        {
          get(_t, method: string) {
            const op = `${group}.${method}`;
            return async (...args: unknown[]) => {
              calls.push({ op, args });
              const fn = implemented[method];
              if (typeof fn !== "function") throw new StrictFakeError(op);
              return (fn as (...a: unknown[]) => unknown)(...args);
            };
          },
        },
      );
    },
  });
  return {
    stripe: groups as unknown as StripeBilling,
    calls,
    callsOf: (op) => calls.filter((c) => c.op === op),
  };
}
