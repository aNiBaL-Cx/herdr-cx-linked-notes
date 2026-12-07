import { element } from "./gpui-kit.mjs";

export const v_flex = () => element();
export const h_flex = () => element();
export const TextView = { markdown: (_id, text) => { TextView.last = text; return element(); }, html: () => element() };
export const Editor = { new: () => element() };

// A text editor state: tests type with `type()` and fire events with `emit()`.
export const editors = [];
export const EditorState = {
  new(opts) {
    let text = opts.value, sel = { start: 0, end: 0 }, released = false;
    const handlers = {};
    const live = () => { if (released) throw new Error("editor used after release"); };
    const e = {
      opts, focused: false,
      value: () => (live(), text),
      set_value: (v) => { live(); text = v; },
      selected_range: () => (live(), sel),
      set_selected_range: (r) => { live(); sel = r; },
      on: (ev, fn) => { handlers[ev] = fn; return true; },
      focus: () => { e.focused = true; },
      release: () => { released = true; return true; },
      get released() { return released; },
      type: (v) => { live(); text = v; handlers.change?.({}, { notify() {} }); },
      emit: (ev, cx) => handlers[ev]?.({}, cx),
    };
    editors.push(e);
    return e;
  },
};

// A text input state: tests set its text with `set_value()`.
export const inputs = [];
export const InputState = {
  new(opts = {}) {
    let text = opts.value ?? "", released = false;
    const handlers = {};
    const i = { opts, handlers, focused: false, value: () => text, set_value: (v) => { text = v; },
      on: (ev, fn) => { handlers[ev] = fn; return true; },
      focus: () => { i.focused = true; handlers.focus?.({}, { notify() {} }); },
      blur: () => { i.focused = false; handlers.blur?.({}, { notify() {} }); },
      release: () => { released = true; return true; }, get released() { return released; } };
    inputs.push(i);
    return i;
  },
};
export const Input = { new: () => element() };
