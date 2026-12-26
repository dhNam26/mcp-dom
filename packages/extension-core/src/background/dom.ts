import type { DomCommand } from "@browsermcp/protocol";

export type DomCommandResult =
  | { value: string }
  | { error: string }
  | { retry: true; error?: string };

// This function is serialized by scripting.executeScript. No page-world code or external closures.
export async function runDomCommand({
  name,
  args,
  flags,
}: DomCommand): Promise<DomCommandResult> {
  class RetryError extends Error {}
  try {
    const [first = "", second = ""] = args;
    const root = globalThis as typeof globalThis & {
      __bmRefs?: Map<string, HTMLElement>;
      __bmHide?: number;
    };
    const clean = (s: string) => s.replace(/\s+/g, " ").trim();
    const matchText = (actual: string, query: string, exact: boolean) => {
      const a = clean(actual);
      const q = clean(query);
      return exact ? a === q : a.toLowerCase().includes(q.toLowerCase());
    };
    const visible = (el: HTMLElement) => {
      if (!el.isConnected) return false;
      const style = getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse"
      )
        return false;
      return el.getClientRects().length > 0;
    };
    const labelledBy = (el: HTMLElement) => {
      const ids = el.getAttribute("aria-labelledby");
      if (!ids) return "";
      return clean(
        ids
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" "),
      );
    };
    const controlLabels = (el: HTMLElement) => {
      const labels = (el as HTMLInputElement).labels;
      if (!labels?.length) return "";
      return clean(
        Array.from(labels)
          .map((l) => l.innerText || l.textContent || "")
          .join(" "),
      );
    };
    const label = (el: HTMLElement) => {
      const buttonVal =
        el instanceof HTMLInputElement &&
        ["submit", "button", "reset"].includes(el.type)
          ? el.value
          : "";
      return clean(
        el.getAttribute("aria-label") ||
          labelledBy(el) ||
          controlLabels(el) ||
          buttonVal ||
          el.innerText ||
          el.getAttribute("placeholder") ||
          el.getAttribute("alt") ||
          el.title ||
          "",
      );
    };
    const roles: Record<string, string> = {
      button: "button,input[type=submit],input[type=button],input[type=reset]",
      link: "a[href]",
      textbox:
        'input:not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=reset]):not([type=hidden]):not([type=file]),textarea,[contenteditable=true],[contenteditable=""]',
      searchbox: "input[type=search]",
      heading: "h1,h2,h3,h4,h5,h6",
      checkbox: "input[type=checkbox]",
      radio: "input[type=radio]",
      combobox: "select",
      listbox: "select[multiple],select[size]",
      option: "option",
      img: "img",
      listitem: "li",
      switch: '[role="switch"]',
      tab: '[role="tab"]',
      menuitem: '[role="menuitem"]',
      dialog: 'dialog,[role="dialog"]',
      navigation: "nav",
      main: "main",
      form: "form",
    };
    const all = (css: string, scope: ParentNode = document): HTMLElement[] => {
      const results: HTMLElement[] = [];
      const visit = (node: ParentNode) => {
        for (const el of node.querySelectorAll<HTMLElement>(css)) {
          results.push(el);
        }
        for (const el of node.querySelectorAll<HTMLElement>("*")) {
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      };
      visit(scope);
      return results;
    };
    const globMatch = (pattern: string, url: string) => {
      if (!pattern.includes("*")) return url.includes(pattern);
      const source = pattern
        .split("**")
        .map((part) =>
          part
            .split("*")
            .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]*"),
        )
        .join(".*");
      return new RegExp("^" + source + "$").test(url);
    };
    const match = (raw: string): HTMLElement[] => {
      let selector = raw.trim();
      let indexKind: "nth" | "last" | null = null;
      let indexValue = 0;
      const tail = selector.match(
        /(?:\s*>>\s*nth=(\d+)|\.nth\((\d+)\)|\.first\(\)|\.last\(\))$/,
      );
      if (tail) {
        selector = selector.slice(0, tail.index).trim();
        if (tail[0] === ".last()") {
          indexKind = "last";
        } else {
          indexKind = "nth";
          indexValue = Number(tail[1] ?? tail[2] ?? 0);
        }
      }
      let hasTextFilter: string | null = null;
      const filterMatch = selector.match(
        /\.filter\(\{\s*hasText:\s*(['"])(.+?)\1\s*\}\)$/,
      );
      if (filterMatch) {
        hasTextFilter = filterMatch[2]!;
        selector = selector.slice(0, filterMatch.index).trim();
      }
      const locWrap = selector.match(/^locator\((['"])(.+?)\1\)$/);
      if (locWrap) {
        selector = locWrap[2]!;
      }
      const role = selector.match(
        /^getByRole\((['"])([\w-]+)\1(?:,\s*\{\s*name:\s*(['"])(.+?)\3(?:,\s*exact:\s*(true|false))?\s*\})?\)$/,
      );
      const by = selector.match(
        /^getBy(Text|Label|Placeholder|TestId)\((['"])(.+?)\2(?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)$/,
      );
      let list: HTMLElement[];
      if (/^e\d+$/.test(selector)) {
        const el = root.__bmRefs?.get(selector);
        list = el?.isConnected ? [el] : [];
      } else if (role) {
        const r = role[2]!;
        const q = role[4];
        const exact = role[5] === "true";
        list = all(
          (roles[r] ? roles[r] + "," : "") + '[role="' + r + '"]',
        ).filter(
          (el) => visible(el) && (!q || matchText(label(el), q, exact)),
        );
      } else if (by) {
        const kind = by[1]!;
        const q = by[3]!;
        const exact = by[4] === "true";
        if (kind === "TestId") {
          list = all('[data-testid="' + CSS.escape(q) + '"]').filter(visible);
        } else if (kind === "Text") {
          list = all("body *").filter(
            (el) =>
              visible(el) &&
              matchText(el.innerText || "", q, exact) &&
              !Array.from(el.children).some(
                (c) =>
                  c instanceof HTMLElement &&
                  visible(c) &&
                  matchText(c.innerText || "", q, exact),
              ),
          );
        } else if (kind === "Placeholder") {
          list = all("[placeholder]").filter(
            (el) =>
              visible(el) &&
              matchText(el.getAttribute("placeholder") ?? "", q, exact),
          );
        } else {
          list = all(
            'input,select,textarea,[role="textbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"],[contenteditable=true],[contenteditable=""]',
          ).filter((el) => {
            if (!visible(el)) return false;
            const aria = el.getAttribute("aria-label");
            if (aria && matchText(aria, q, exact)) return true;
            const lby = labelledBy(el);
            if (lby && matchText(lby, q, exact)) return true;
            const labels = (el as HTMLInputElement).labels;
            return Array.from(labels ?? []).some((l) =>
              matchText(l.innerText || l.textContent || "", q, exact),
            );
          });
        }
      } else {
        list = all(selector);
      }
      if (hasTextFilter !== null) {
        list = list.filter((el) =>
          matchText(el.innerText || label(el), hasTextFilter!, false),
        );
      }
      if (indexKind === "last") {
        return list.length ? [list[list.length - 1]!] : [];
      }
      if (indexKind === "nth") {
        return list.slice(indexValue, indexValue + 1);
      }
      return list;
    };
    const one = (selector: string) => {
      if (!selector) throw new Error("Missing <target>");
      const list = match(selector);
      if (list.length === 0)
        throw new RetryError(selector + " matched 0 elements");
      if (list.length > 1)
        throw new Error(selector + " matched " + list.length + " elements");
      return list[0]!;
    };
    const ok = (value = ""): DomCommandResult => ({ value });
    const cap = (s: string) =>
      s.slice(0, flags.max === "all" ? 200000 : Number(flags.max || 12000));
    const setNativeValue = (
      el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
      next: string,
    ) => {
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : el instanceof HTMLSelectElement
            ? HTMLSelectElement.prototype
            : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, next);
      else el.value = next;
    };
    const isEditable = (el: HTMLElement) =>
      el.isContentEditable ||
      ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
        !el.matches("[readonly],input[type=file]"));
    const isHitAllowed = (el: HTMLElement, hit: Element | null) => {
      if (!hit) return false;
      if (el.contains(hit)) return true;
      const lbl = hit.closest("label");
      return !!lbl && lbl.control === el;
    };

    if (name === "get") {
      if (first === "url") return ok(location.href);
      if (first === "title") return ok(document.title);
      if (first === "count") {
        if (!second) throw new Error("Missing <target>");
        return ok(String(match(second).length));
      }
      if (first === "attr") {
        if (!second) throw new Error("Missing <name>");
        return ok(one(args[2] ?? "").getAttribute(second) ?? "(none)");
      }
      if (first === "value") {
        const el = one(second) as HTMLInputElement;
        return ok(cap(el.value ?? ""));
      }
      if (first === "text") {
        const target = second ? one(second) : document.body;
        const text = (target?.innerText ?? "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        return ok(cap(text));
      }
      throw new Error("get takes text, value, count, attr, url or title");
    }

    if (name === "wait") {
      if (typeof flags.text === "string") {
        return (document.body?.innerText ?? "").includes(flags.text)
          ? ok()
          : { retry: true, error: `Timed out waiting for text ${JSON.stringify(flags.text)}` };
      }
      if (typeof flags.gone === "string") {
        return !(document.body?.innerText ?? "").includes(flags.gone)
          ? ok()
          : { retry: true, error: `Timed out waiting for ${JSON.stringify(flags.gone)} to go away` };
      }
      if (typeof flags.url === "string") {
        return globMatch(flags.url, location.href)
          ? ok()
          : { retry: true, error: `Timed out waiting for URL matching ${flags.url}` };
      }
      if (first) {
        return match(first).some(visible)
          ? ok()
          : { retry: true, error: `Timed out waiting for ${first}` };
      }
      throw new Error("wait takes <ms>, --text, --gone, --url or a <target>");
    }

    if (name === "snapshot" || name === "find") {
      if (name === "find" && !first) throw new Error('Missing "<text>"');
      const scope = name === "snapshot" && first ? one(first) : document.body;
      const selector =
        name === "snapshot" && flags.i
          ? 'button,a[href],input:not([type=hidden]),textarea,select,[role],h1,h2,h3,h4,h5,h6,[contenteditable=true],[contenteditable=""]'
          : 'button,a,input:not([type=hidden]),textarea,select,[role],h1,h2,h3,h4,h5,h6,p,label,li,[contenteditable=true],[contenteditable=""]';
      const refs = new Map<string, HTMLElement>();
      const lines: string[] = [];
      const queryLower = first.toLowerCase();
      for (const el of all(selector, scope)) {
        if (!visible(el)) continue;
        const text = label(el).slice(0, 350);
        const tag = el.getAttribute("role") || el.localName;
        const extras: string[] = [];
        if (el instanceof HTMLInputElement) {
          if (el.type === "checkbox" || el.type === "radio") {
            if (el.checked) extras.push("[checked]");
          } else if (el.type !== "password" && el.value) {
            extras.push("value=" + JSON.stringify(el.value.slice(0, 120)));
          }
        } else if (
          (el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement) &&
          el.value
        ) {
          extras.push("value=" + JSON.stringify(el.value.slice(0, 120)));
        }
        if (el.matches(":disabled,[aria-disabled=true]"))
          extras.push("[disabled]");
        const href = el instanceof HTMLAnchorElement ? el.getAttribute("href") : null;
        if (href && href.length <= 120 && !href.startsWith("javascript:")) {
          extras.push("href=" + JSON.stringify(href));
        }
        const suffix = extras.length ? " " + extras.join(" ") : "";
        if (
          name === "find" &&
          !text.toLowerCase().includes(queryLower) &&
          !suffix.toLowerCase().includes(queryLower)
        ) {
          continue;
        }
        const id = "e" + (refs.size + 1);
        refs.set(id, el);
        lines.push(id + " " + tag + " " + JSON.stringify(text) + suffix);
      }
      root.__bmRefs = refs;
      if (!lines.length) {
        return ok(
          name === "find"
            ? `No matches for ${JSON.stringify(first)}`
            : flags.i
              ? "(nothing interactive)"
              : "(empty)",
        );
      }
      return ok(cap(lines.join("\n")));
    }

    if (name === "scroll") {
      if (!first)
        throw new Error("Missing down, up, top, bottom or <target>");
      const dir = first.toLowerCase();
      if (["top", "bottom", "up", "down"].includes(dir)) {
        const scrollRoot =
          document.scrollingElement ?? document.documentElement;
        const scrolls = (node: Element) =>
          /auto|scroll|overlay/.test(getComputedStyle(node).overflowY) &&
          node.scrollHeight > node.clientHeight;
        let box: Element = scrollRoot;
        if (typeof flags.in === "string") {
          for (
            let node: Element | null = one(flags.in);
            node && node !== scrollRoot;
            node =
              node.parentElement ??
              ((node.getRootNode() as ShadowRoot).host || null)
          ) {
            if (scrolls(node)) {
              box = node;
              break;
            }
          }
        } else if (scrollRoot.scrollHeight <= scrollRoot.clientHeight) {
          let largest = 0;
          for (const node of document.body?.querySelectorAll("*") ?? []) {
            if (!scrolls(node)) continue;
            const r = node.getBoundingClientRect();
            const area =
              Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) *
              Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
            if (area > largest) {
              largest = area;
              box = node;
            }
          }
        }
        const end = box.scrollHeight - box.clientHeight;
        const step = Number(
          second ||
            Math.round((box === scrollRoot ? innerHeight : box.clientHeight) * 0.8),
        );
        box.scrollTo({
          top:
            dir === "top"
              ? 0
              : dir === "bottom"
                ? end
                : box.scrollTop + (dir === "up" ? -step : step),
          behavior: "instant",
        });
        return ok();
      }
      one(first).scrollIntoView({ block: "center", behavior: "instant" });
      return ok();
    }

    if (
      ![
        "click",
        "hover",
        "fill",
        "check",
        "uncheck",
        "select",
        "type",
        "press",
      ].includes(name)
    ) {
      throw new Error(name + " unavailable in DOM mode");
    }

    if (name === "fill" && args.length < 2) {
      throw new Error('fill takes a target and the text: fill <target> "<text>"');
    }
    if (name === "select" && args.length < 2) {
      throw new Error('Missing "<value>"');
    }
    if (name === "type" && args.length < 1) {
      throw new Error('Missing "<text>"');
    }
    if (name === "press" && args.length < 1) {
      throw new Error("Missing <key>");
    }

    const activeDeep = () => {
      let el = document.activeElement;
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      return el as HTMLElement | null;
    };

    const el =
      name === "type" || name === "press" ? activeDeep() : one(first);
    if (name === "type") {
      if (!el || el === document.body || el === document.documentElement) {
        throw new Error(
          'Nothing is focused. Click a field first, or use `fill <target> "<text>"`',
        );
      }
    }
    if (name !== "press") {
      if (!el) throw new RetryError("Element unavailable");
      if (el.matches(":disabled,[aria-disabled=true]"))
        throw new Error("Element is disabled");
      if (!visible(el)) throw new RetryError("Element is not visible");
    }

    const targetEl = el ?? document.body;
    const rect = targetEl.getBoundingClientRect();
    if (
      name !== "press" &&
      name !== "type" &&
      (rect.top < 90 ||
        rect.bottom > innerHeight ||
        rect.left < 0 ||
        rect.right > innerWidth)
    ) {
      targetEl.scrollIntoView({ block: "center", behavior: "instant" });
    }
    const b = targetEl.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;

    if (name !== "press" && name !== "type") {
      const hit = document.elementFromPoint(x, y);
      if (!isHitAllowed(targetEl, hit))
        throw new RetryError("Target covered or offscreen");
      const id = "__browsermcp_cursor";
      let host = document.getElementById(id);
      if (!host) {
        host = document.createElement("browsermcp-cursor");
        host.id = id;
        host.setAttribute("aria-hidden", "true");
        host.style.cssText =
          "position:fixed;left:0;top:0;width:32px;height:32px;z-index:2147483647;pointer-events:none;transition:transform 120ms ease-out;background-size:contain;background-repeat:no-repeat;";
        document.documentElement.appendChild(host);
      }
      const pointerTarget = document.elementFromPoint(x, y);
      const hand =
        pointerTarget && getComputedStyle(pointerTarget).cursor === "pointer";
      const image = hand
        ? "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABr0lEQVR4nGNgwAKERNRCgHgvEG8EYg9samgKQJYfPHj8/7Zte/6DHDEQDvgDBP9//vz1X1xKG+QINno74D8MgNh0tXxQOgCIlwLxfCA2A2JjIDagqwNWrd70f+mytSD2fAfnwP92Dv4gdgXIITRxDLoDkNnfv3////jxMxD7IcghUMdU08UB8krGKOJfvnz9/+zZCxD7Cd0dgO4YmjkAVA7AgKmFO+0cgFzYIDsAFMQw8PHjJzh73/4j1HEAUHMgEO+ClnjtIIcgO4AYQKkDdoF8A/JdRVXLfxFxzf/0dsCBw0dOwQ0DVUJGpi50dUC4lq7t/5cvX8MNRGbT3AFQR9R5ekeCaz9SAUgPUP9PihwAdcSE4pJ6kh0AKxUpdgDUEXMWLV5FkgNA9QSosqKWA4wlZfT+37hxm2gHuHmEgRxgQxUHQB2RA6pgkAsdXGDOvKUgy6dRzXIkR7QbGDn9v3DhClaLQc21to6JsDJDl+oOgDoiGRQdoMLp+Ikz/69euwkuI6ZMnfsf1CYAyk8GYlGaWI7kCE4gzgfiw0B8CdpU7wWlFZpaPApGwSgYUQAAmTw5vMtJ8rQAAAAASUVORK5CYII="
        : "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA50lEQVR4nO3RvQrCMBQF4CTatT+CP/gWTj6Fr+hLmLEu3QQXEWrX4mBxKlhQcdDc2NZS2upgbpYcKFy6nI8TQqh9YtZoTrRFAChz1/oQAvAU0YfIAfoQFYAeRA2Aj2gA4CJaAHiIDsDt/kBAdAAgaXpRjPgCgCTJWSHiBwAkjo8SoRyQZdfyhsL6pxQA5YTY2Yr7BcBn/eHi/6UNgKIc3plSZ1/OLm7lgGq5/MU8HgSbfAWPK13h/a6fcoi8qXMAQBhGsMJOGaAd5nEolytQd4sO6FmTKaxA2WDJrPEMHWBiYmJiYoKVF5sQX2cscfU1AAAAAElFTkSuQmCC";
      host.style.backgroundImage = "url(data:image/png;base64," + image + ")";
      host.style.transform = `translate(${hand ? x - 6 : x}px, ${y}px)`;
      host.style.visibility = "visible";
      clearTimeout(root.__bmHide);
      root.__bmHide = window.setTimeout(() => host?.remove(), 1800);
      for (const event of ["mouseover", "mousemove"]) {
        targetEl.dispatchEvent(
          new MouseEvent(event, { bubbles: true, clientX: x, clientY: y }),
        );
      }
      await new Promise((r) => setTimeout(r, 125));
      if (
        !targetEl.isConnected ||
        !isHitAllowed(targetEl, document.elementFromPoint(x, y))
      ) {
        throw new RetryError("Target moved");
      }
    }

    if (name === "hover") return ok();

    if (name === "click") {
      const btnName = typeof flags.button === "string" ? flags.button : "left";
      const button = btnName === "right" ? 2 : btnName === "middle" ? 1 : 0;
      const modList =
        typeof flags.modifiers === "string"
          ? flags.modifiers.split(",").map((m) => m.trim())
          : [];
      const eventInit: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button,
        shiftKey: modList.includes("Shift"),
        ctrlKey:
          modList.includes("Control") || modList.includes("ControlOrMeta"),
        altKey: modList.includes("Alt"),
        metaKey: modList.includes("Meta"),
      };
      targetEl.focus({ preventScroll: true });
      const clicks = flags.double ? 2 : 1;
      for (let i = 0; i < clicks; i++) {
        targetEl.dispatchEvent(new MouseEvent("mousedown", eventInit));
        targetEl.dispatchEvent(new MouseEvent("mouseup", eventInit));
        if (button === 0 && modList.length === 0) {
          targetEl.click();
        } else if (button === 2) {
          targetEl.dispatchEvent(new MouseEvent("contextmenu", eventInit));
        } else {
          targetEl.dispatchEvent(new MouseEvent("click", eventInit));
        }
      }
      if (flags.double) {
        targetEl.dispatchEvent(new MouseEvent("dblclick", eventInit));
      }
      return ok();
    }

    if (name === "check" || name === "uncheck") {
      const want = name === "check";
      const role = targetEl.getAttribute("role");
      const isInput =
        targetEl instanceof HTMLInputElement &&
        (targetEl.type === "checkbox" || targetEl.type === "radio");
      const isAria = role === "checkbox" || role === "switch";
      if (!isInput && !isAria) {
        throw new Error(`${first} isn't a checkbox, radio or switch`);
      }
      if (isInput && targetEl.type === "radio" && !want) {
        throw new Error(`Can't uncheck radio button ${first}`);
      }
      const checked = isInput
        ? targetEl.checked
        : targetEl.getAttribute("aria-checked") === "true";
      if (checked !== want) {
        targetEl.focus({ preventScroll: true });
        targetEl.click();
      }
      return ok();
    }

    if (name === "select") {
      if (!(targetEl instanceof HTMLSelectElement)) {
        throw new Error(`${first} isn't a <select>`);
      }
      const wanted = args.slice(1);
      const options = Array.from(targetEl.options);
      const matched = options.filter((opt) =>
        wanted.some((w) => opt.value === w || clean(opt.text) === clean(w)),
      );
      if (!matched.length) {
        throw new Error(`No option of ${first} matches`);
      }
      targetEl.focus({ preventScroll: true });
      if (targetEl.multiple) {
        for (const opt of options) opt.selected = matched.includes(opt);
      } else {
        setNativeValue(targetEl, matched[0]!.value);
      }
      targetEl.dispatchEvent(new Event("input", { bubbles: true }));
      targetEl.dispatchEvent(new Event("change", { bubbles: true }));
      return ok();
    }

    if (name === "press") {
      const parts = first.split("+");
      const key = parts.pop()!;
      const init: KeyboardEventInit = {
        key,
        bubbles: true,
        cancelable: true,
        shiftKey: parts.includes("Shift"),
        ctrlKey: parts.includes("Control") || parts.includes("ControlOrMeta"),
        altKey: parts.includes("Alt"),
        metaKey: parts.includes("Meta"),
      };
      if (
        key === "Enter" &&
        parts.length === 0 &&
        targetEl instanceof HTMLInputElement &&
        targetEl.form
      ) {
        targetEl.dispatchEvent(new KeyboardEvent("keydown", init));
        targetEl.form.requestSubmit();
        targetEl.dispatchEvent(new KeyboardEvent("keyup", init));
      } else if (
        ["Enter", " ", "Space"].includes(key) &&
        parts.length === 0 &&
        targetEl.matches("button,a,input[type=checkbox],input[type=radio]")
      ) {
        targetEl.dispatchEvent(new KeyboardEvent("keydown", init));
        targetEl.click();
        targetEl.dispatchEvent(new KeyboardEvent("keyup", init));
      } else {
        targetEl.dispatchEvent(new KeyboardEvent("keydown", init));
        targetEl.dispatchEvent(new KeyboardEvent("keyup", init));
      }
      return ok();
    }

    // fill or type
    if (!isEditable(targetEl)) {
      throw new Error("Expected editable field");
    }
    targetEl.focus({ preventScroll: true });
    if (targetEl.isContentEditable) {
      targetEl.textContent =
        name === "type" ? (targetEl.textContent ?? "") + first : second;
    } else {
      const field = targetEl as HTMLInputElement | HTMLTextAreaElement;
      const next = name === "type" ? field.value + first : second;
      setNativeValue(field, next);
    }
    targetEl.dispatchEvent(
      typeof InputEvent === "function"
        ? new InputEvent("input", { bubbles: true, inputType: "insertText" })
        : new Event("input", { bubbles: true }),
    );
    targetEl.dispatchEvent(new Event("change", { bubbles: true }));
    if (flags.submit) {
      targetEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      if (
        targetEl instanceof HTMLInputElement ||
        targetEl instanceof HTMLTextAreaElement
      ) {
        targetEl.form?.requestSubmit();
      }
      targetEl.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Enter", bubbles: true }),
      );
    }
    return ok();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof RetryError) return { retry: true, error: message };
    return { error: message };
  }
}
