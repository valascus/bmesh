import type { Adapter } from "./adapter";

const tokens = /* @__PURE__ */ new WeakMap<object, string>();

/** The source of an adapter: the name it gives, else one that holds as long as the object lives. */
export const sourceOf = (adapter: Pick<Adapter<never>, "sourceId">): string => {
  if (adapter.sourceId !== undefined) return adapter.sourceId;
  let token = tokens.get(adapter);
  if (token === undefined) {
    token = `session:${Math.random()}:${Math.random()}`;
    tokens.set(adapter, token);
  }
  return token;
};
