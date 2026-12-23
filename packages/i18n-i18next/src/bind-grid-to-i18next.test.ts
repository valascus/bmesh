import { describe, expect, it, vi } from "vitest";
import i18next from "i18next";
import {
  createGrid,
  defaultMessages,
  InMemoryAdapter,
  resolveMessage,
  type BMeshMessages,
  type GridApi,
} from "@bmesh/core";
import { bindGridToI18next, mapLanguageToLocale } from "./index";

interface Row {
  id: string;
  amount: number;
}

const makeApi = (): GridApi<Row> => {
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "0", amount: 1 }],
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: (r: Row) => r.id,
  });
  return createGrid({ adapter, getRowId: (r: Row) => r.id, enabled: false });
};

// Minimal fake i18next that satisfies the I18nextLike contract used by the bridge. `store` maps the
// resolved (already plural-suffixed) i18next key to its value; a count-bearing lookup resolves the
// CLDR category via Intl.PluralRules and reads `${key}_${category}` (i18next's plural-suffix shape).
const makeFakeI18n = (language: string | undefined, store: Record<string, string>) => {
  const listeners = new Set<(lng: string) => void>();
  return {
    language,
    t: (key: string, opts?: { defaultValue?: string; count?: number }) => {
      if (opts?.count !== undefined) {
        const locale = typeof language === "string" && language.length > 0 ? language : "en";
        const category = new Intl.PluralRules(locale).select(opts.count);
        const suffixed = store[`${key}_${category}`];
        if (suffixed !== undefined) return suffixed;
      }
      return store[key] ?? opts?.defaultValue ?? key;
    },
    on: (event: string, cb: (lng: string) => void) => {
      if (event === "languageChanged") listeners.add(cb);
    },
    off: (event: string, cb: (lng: string) => void) => {
      if (event === "languageChanged") listeners.delete(cb);
    },
    emitLanguageChanged: (lng: string) => {
      for (const cb of listeners) cb(lng);
    },
  };
};

describe("bindGridToI18next", () => {
  it("pushes messages and a mapped locale on bind", () => {
    const api = makeApi();
    const setMessages = vi.spyOn(api, "setMessages");
    const setLocale = vi.spyOn(api, "setLocale");
    const i18n = makeFakeI18n("de", { "grid.loading": "Lade Zeilen" });
    bindGridToI18next(api, i18n);
    expect(setLocale).toHaveBeenCalledWith("de-DE");
    expect(setMessages).toHaveBeenCalledTimes(1);
    const pushed = setMessages.mock.calls[0]?.[0] as Record<string, string>;
    expect(pushed["grid.loading"]).toBe("Lade Zeilen");
    api.destroy();
  });

  it("re-syncs on languageChanged", () => {
    const api = makeApi();
    const setLocale = vi.spyOn(api, "setLocale");
    const i18n = makeFakeI18n("en", {});
    bindGridToI18next(api, i18n);
    setLocale.mockClear();
    i18n.emitLanguageChanged("fr");
    expect(setLocale).toHaveBeenCalledWith("fr-FR");
    api.destroy();
  });

  it("does not call setLocale when syncLocale is false", () => {
    const api = makeApi();
    const setLocale = vi.spyOn(api, "setLocale");
    const i18n = makeFakeI18n("de", {});
    bindGridToI18next(api, i18n, { syncLocale: false });
    expect(setLocale).not.toHaveBeenCalled();
    api.destroy();
  });

  it("uses a custom mapLanguageToLocale", () => {
    const api = makeApi();
    const setLocale = vi.spyOn(api, "setLocale");
    const i18n = makeFakeI18n("pt", {});
    bindGridToI18next(api, i18n, { mapLanguageToLocale: () => "pt-BR" });
    expect(setLocale).toHaveBeenCalledWith("pt-BR");
    api.destroy();
  });

  it("the returned dispose stops further syncs", () => {
    const api = makeApi();
    const setLocale = vi.spyOn(api, "setLocale");
    const i18n = makeFakeI18n("en", {});
    const dispose = bindGridToI18next(api, i18n);
    dispose();
    setLocale.mockClear();
    i18n.emitLanguageChanged("fr");
    expect(setLocale).not.toHaveBeenCalled();
    api.destroy();
  });

  it("resolves namespace + keyPrefix when reading message keys", () => {
    const api = makeApi();
    const setMessages = vi.spyOn(api, "setMessages");
    const i18n = makeFakeI18n("en", { "bmesh:grid.loading": "Loading…" });
    bindGridToI18next(api, i18n, { namespace: "bmesh" });
    const pushed = setMessages.mock.calls[0]?.[0] as Record<string, string>;
    expect(pushed["grid.loading"]).toBe("Loading…");
    api.destroy();
  });

  it("pushes a CLDR variant record for a count-bearing key so core can pluralize", () => {
    const api = makeApi();
    const setMessages = vi.spyOn(api, "setMessages");
    // i18next plural-suffixed entries for the count key; placeholders use core's single-brace style
    // so they survive for core to interpolate downstream.
    const i18n = makeFakeI18n("en", {
      "grid.loadedRows_one": "{rowCount} Zeile geladen",
      "grid.loadedRows_other": "{rowCount} Zeilen geladen",
    });
    bindGridToI18next(api, i18n);
    const pushed = setMessages.mock.calls[0]?.[0] as BMeshMessages;
    const loaded = pushed["grid.loadedRows"];
    // It must be a variant record, NOT a flattened single string.
    expect(typeof loaded).toBe("object");
    expect((loaded as { one?: string }).one).toBe("{rowCount} Zeile geladen");
    expect((loaded as { other: string }).other).toBe("{rowCount} Zeilen geladen");
    // And core's PluralRules path stays active: count 1 vs 5 select different forms.
    expect(resolveMessage(pushed, "grid.loadedRows", "en-US", 1)).toBe("{rowCount} Zeile geladen");
    expect(resolveMessage(pushed, "grid.loadedRows", "en-US", 5)).toBe("{rowCount} Zeilen geladen");
    api.destroy();
  });

  it("builds locale-correct plural categories (Polish few/many) from per-count lookups", () => {
    const api = makeApi();
    const setMessages = vi.spyOn(api, "setMessages");
    const i18n = makeFakeI18n("pl", {
      "grid.loadedRows_one": "{rowCount} wiersz",
      "grid.loadedRows_few": "{rowCount} wiersze",
      "grid.loadedRows_many": "{rowCount} wierszy",
      "grid.loadedRows_other": "{rowCount} wiersza",
    });
    bindGridToI18next(api, i18n);
    const pushed = setMessages.mock.calls[0]?.[0] as BMeshMessages;
    expect(resolveMessage(pushed, "grid.loadedRows", "pl", 1)).toBe("{rowCount} wiersz");
    expect(resolveMessage(pushed, "grid.loadedRows", "pl", 2)).toBe("{rowCount} wiersze");
    expect(resolveMessage(pushed, "grid.loadedRows", "pl", 5)).toBe("{rowCount} wierszy");
    api.destroy();
  });

  it("preserves the core English default for keys i18next does not have (no shadowing)", () => {
    const api = makeApi();
    const setMessages = vi.spyOn(api, "setMessages");
    // Empty store: i18next has no entries. The bridge must pass the core default as defaultValue so
    // pushed values equal the catalog default, NOT the bare key string.
    const i18n = makeFakeI18n("en", {});
    bindGridToI18next(api, i18n);
    const pushed = setMessages.mock.calls[0]?.[0] as BMeshMessages;
    expect(pushed["filter.apply"]).toBe(defaultMessages["filter.apply"]);
    expect(pushed["filter.apply"]).not.toBe("filter.apply");
    // Variant-record default must also survive intact.
    expect(pushed["grid.loadedRows"]).toEqual(defaultMessages["grid.loadedRows"]);
    api.destroy();
  });

  it("does not crash when i18n.language is undefined pre-init and defaults the locale", () => {
    const api = makeApi();
    const setLocale = vi.spyOn(api, "setLocale");
    const setMessages = vi.spyOn(api, "setMessages");
    const i18n = makeFakeI18n(undefined, {});
    expect(() => bindGridToI18next(api, i18n)).not.toThrow();
    expect(setMessages).toHaveBeenCalledTimes(1);
    expect(setLocale).toHaveBeenCalledWith("en-US");
    api.destroy();
  });

  it("dispose runs the off() cleanup and detaches the listener", () => {
    const api = makeApi();
    const i18n = makeFakeI18n("en", {});
    const off = vi.spyOn(i18n, "off");
    const dispose = bindGridToI18next(api, i18n);
    dispose();
    expect(off).toHaveBeenCalledWith("languageChanged", expect.any(Function));
    api.destroy();
  });
});

describe("bindGridToI18next beside texts of other packages and of the app", () => {
  const catalog = {
    "finance.value.none": "No value",
    "finance.match.untagged": { one: "{count} untagged", other: "{count} untagged" },
  };
  const bound = (
    store: Record<string, string>,
    messages?: BMeshMessages,
    opts?: Parameters<typeof bindGridToI18next>[2],
  ) => {
    const api = makeApi();
    if (messages) api.setMessages(messages);
    const i18n = makeFakeI18n("de", store);
    const dispose = bindGridToI18next(api, i18n, opts);
    const say = (key: string, count?: number): string =>
      resolveMessage(
        api.getSnapshot().messages ?? {},
        key as Parameters<typeof resolveMessage>[1],
        "de-DE",
        count,
      );
    return { api, i18n, dispose, say };
  };

  it("translates another catalogue, with its plurals, and keeps its text for a missing key", () => {
    const { say } = bound(
      {
        "finance.match.untagged_one": "{count} offen (1)",
        "finance.match.untagged_other": "{count} offen",
      },
      undefined,
      { catalog },
    );
    expect(say("finance.match.untagged", 1)).toBe("{count} offen (1)");
    expect(say("finance.match.untagged", 5)).toBe("{count} offen");
    expect(say("finance.value.none")).toBe("No value");
  });

  it("keeps the messages of the app where i18next has none, and translates their keys", () => {
    const store: Record<string, string> = { "finance.value.none": "Kein Wert" };
    const { i18n, say } = bound(store, {
      ...catalog,
      "bmesh.state.noMatch": "Nichts da",
      "grid.loadedRows": "{rowCount} Posten",
      "app.own": { one: "ein", other: "viele" },
    });
    expect(say("bmesh.state.noMatch")).toBe("Nichts da");
    expect(say("grid.loadedRows", 1)).toBe("{rowCount} Posten");
    expect(say("app.own", 1)).toBe("ein");
    expect(say("app.own", 2)).toBe("viele");
    expect(say("finance.value.none")).toBe("Kein Wert");
    // Another language that lacks a key goes back to the text of the app, not to the last translation.
    delete store["finance.value.none"];
    i18n.emitLanguageChanged("fr");
    expect(say("finance.value.none")).toBe("No value");
    expect(say("bmesh.state.noMatch")).toBe("Nichts da");
  });

  it("keeps the messages that the app sets after the bind", () => {
    const { api, i18n, say } = bound({}, { "bmesh.state.noMatch": "Nichts da" });
    api.setMessages({ "bmesh.state.noMatch": "Leer" });
    i18n.emitLanguageChanged("fr");
    expect(say("bmesh.state.noMatch")).toBe("Leer");
  });

  it("does not take its own translations for texts of the app that adds one to them", () => {
    const store: Record<string, string> = { "bmesh.state.noMatch": "Keine Treffer" };
    const { api, i18n, say } = bound(store);
    // `setMessages` replaces: this is how an app adds a text.
    api.setMessages({ ...api.getSnapshot().messages, "app.own": "Mein Text" });
    delete store["bmesh.state.noMatch"];
    i18n.emitLanguageChanged("fr");
    expect(say("app.own")).toBe("Mein Text");
    expect(say("bmesh.state.noMatch")).toBe(defaultMessages["bmesh.state.noMatch"]);
  });

  it("does not take its own translations for texts of the app when it is bound again", () => {
    const store: Record<string, string> = { "bmesh.state.noMatch": "Keine Treffer" };
    const { api, i18n, dispose, say } = bound(store);
    dispose();
    bindGridToI18next(api, i18n);
    expect(say("bmesh.state.noMatch")).toBe("Keine Treffer");
    delete store["bmesh.state.noMatch"];
    i18n.emitLanguageChanged("fr");
    expect(say("bmesh.state.noMatch")).toBe(defaultMessages["bmesh.state.noMatch"]);
  });
});

describe("mapLanguageToLocale", () => {
  it("maps a bare language to a default region", () => {
    expect(mapLanguageToLocale("de")).toBe("de-DE");
    expect(mapLanguageToLocale("fr")).toBe("fr-FR");
    expect(mapLanguageToLocale("en")).toBe("en-US");
  });

  it("passes through an already-regioned tag", () => {
    expect(mapLanguageToLocale("pt-BR")).toBe("pt-BR");
    expect(mapLanguageToLocale("en-GB")).toBe("en-GB");
  });
});

describe("bindGridToI18next with a real i18next instance", () => {
  it("binds a live i18next instance and re-syncs across changeLanguage", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: "de",
      fallbackLng: "en",
      resources: {
        de: { translation: { "grid.loading": "Zeilen werden geladen" } },
        fr: { translation: { "grid.loading": "Chargement des lignes" } },
      },
    });

    const api = makeApi();
    const setMessages = vi.spyOn(api, "setMessages");
    const setLocale = vi.spyOn(api, "setLocale");

    // i18next's `t` is an overloaded TFunction, so wrap the live instance in the minimal
    // I18nextLike slice the bridge consumes. This is the realistic integration shape.
    const dispose = bindGridToI18next(api, {
      get language() {
        return i18n.language;
      },
      t: (key: string) => i18n.t(key),
      on: (event, handler) => {
        i18n.on(event, handler);
      },
      off: (event, handler) => {
        i18n.off(event, handler);
      },
    });

    expect(setLocale).toHaveBeenCalledWith("de-DE");
    const pushedDe = setMessages.mock.calls[0]?.[0] as Record<string, string>;
    expect(pushedDe["grid.loading"]).toBe("Zeilen werden geladen");

    setLocale.mockClear();
    await i18n.changeLanguage("fr");
    expect(setLocale).toHaveBeenCalledWith("fr-FR");

    dispose();
    api.destroy();
  });

  it("accepts a raw i18next instance directly (no wrapper needed)", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: "de",
      fallbackLng: "en",
      resources: {
        de: { translation: { "grid.loading": "Zeilen werden geladen" } },
      },
    });

    const api = makeApi();
    const setLocale = vi.spyOn(api, "setLocale");
    const setMessages = vi.spyOn(api, "setMessages");

    // The raw instance must be structurally assignable to I18nextLike (the README contract).
    const dispose = bindGridToI18next(api, i18n);

    expect(setLocale).toHaveBeenCalledWith("de-DE");
    const pushed = setMessages.mock.calls[0]?.[0] as Record<string, string>;
    expect(pushed["grid.loading"]).toBe("Zeilen werden geladen");

    dispose();
    api.destroy();
  });
});
