/**
 * A test fake whose missing members are recorded by name instead of reading as a silent `undefined`.
 *
 * Production code that fails closed catches every provider error and answers one coded refusal, so a fake
 * that lacks a method the code now calls does not fail where it is missing: the test sees a refusal three
 * frames later, or passes on a refusal path. Wrap the fake, then assert `misses` is empty after each test;
 * the failure names the member to add (`stripe.client.checkout`).
 *
 * Nested plain objects are wrapped too (one proxy per object, so identity holds); functions, arrays and
 * values are returned as they are, so `vi.fn()` members keep their mock state.
 * Copied from RouteFlow apps/api/src/testing/strict-fake.ts; see factory/reuse-register.csv.
 */
const IGNORED = new Set([
  // read by the test runner, pretty printers, Promise resolution and the Node inspector on any object
  "then",
  "toJSON",
  "asymmetricMatch",
  "$$typeof",
  "nodeType",
  "tagName",
  "constructor",
  "inspect",
  "_isMockFunction",
  "@@__IMMUTABLE_ITERABLE__@@",
  "@@__IMMUTABLE_RECORD__@@",
]);

export function strictFake<T extends object>(target: T, name: string, misses: string[]): T {
  const cache = new WeakMap<object, object>();
  const wrap = <O extends object>(obj: O, path: string): O => {
    const hit = cache.get(obj);
    if (hit) return hit as O;
    const proxy = new Proxy(obj, {
      get(o, key, receiver) {
        const value = Reflect.get(o, key, receiver);
        if (typeof key === "symbol") return value;
        if (value === undefined && !(key in o)) {
          if (!IGNORED.has(key)) misses.push(`${path}.${key}`);
          return value;
        }
        return value !== null && typeof value === "object" && !Array.isArray(value)
          ? wrap(value as object, `${path}.${key}`)
          : value;
      },
    });
    cache.set(obj, proxy);
    return proxy;
  };
  return wrap(target, name);
}
