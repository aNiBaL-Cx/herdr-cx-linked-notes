// Element builders that accept any chain, recording each element's id, click handler, text, tooltip and size handler.
export const UI = { clicks: new Map(), labels: new Map(), keys: new Map(), tooltips: new Map(), sizes: new Map() };

export function element() {
  let id = null;
  const proxy = new Proxy(function () {}, {
    get(_t, name) {
      if (name === "then") return undefined;
      return (...args) => {
        if (name === "id") id = args[0];
        else if (name === "on_click" && id) UI.clicks.set(id, args[0]);
        else if (name === "on_key_down" && id) UI.keys.set(id, args[0]);
        else if (name === "tooltip" && id) UI.tooltips.set(id, args[0]);
        else if (name === "on_size_change" && id) UI.sizes.set(id, args[0]);
        else if (name === "child" && id && typeof args[0] === "string") UI.labels.set(id, args[0]);
        else if (name === "when" && args[0]) args[1](proxy);
        return proxy;
      };
    },
  });
  return proxy;
}

export const div = () => element();
export const svg = () => element();
export const image = (path) => { image.shown.push(path); return element(); };
image.shown = [];
export class View {}
