(() => {
  if (window.homeward) return;
  const ids = new WeakMap();
  const elements = new Map();
  const control =
    "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=option],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=combobox],[contenteditable=true],[onclick]";
  const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
  const short = (text, limit = 140) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

  function reference(element) {
    if (!ids.has(element)) {
      ids.set(element, elements.size + 1);
      elements.set(elements.size + 1, element);
    }
    return ids.get(element);
  }

  function labelText(element) {
    const copy = element.labels?.[0]?.cloneNode(true);
    for (const nested of copy?.querySelectorAll(control) ?? []) nested.remove();
    return copy?.textContent;
  }

  function label(element) {
    const labelled = element.getAttribute("aria-labelledby");
    return short(
      clean(
        element.getAttribute("aria-label") ||
          (labelled && document.getElementById(labelled)?.innerText) ||
          labelText(element) ||
          element.innerText ||
          element.placeholder ||
          element.title ||
          element.querySelector?.("img[alt]")?.alt ||
          element.name ||
          (element.type === "submit" ? element.value : ""),
      ),
    );
  }

  function isField(element) {
    if (element.tagName === "TEXTAREA") return true;
    return element.tagName === "INPUT" && !/^(submit|button|reset)$/.test(element.type);
  }

  function describeField(element) {
    const secret = element.type === "password";
    const value = secret && element.value ? "••••" : element.value;
    return `${secret ? "password field" : "field"} "${label(element)}" = "${short(value)}"`;
  }

  function describeSelect(element) {
    const options = [
      ...element.options,
    ]
      .map((option) => clean(option.text))
      .join(", ");
    const chosen = clean(element.selectedOptions[0]?.text);
    return `select "${label(element)}" = "${chosen}" options: ${short(options, 300)}`;
  }

  function describeOther(element) {
    const role = element.getAttribute("role") ?? (element.tagName === "A" ? "link" : "button");
    return `${role} "${label(element)}"${element.ariaSelected === "true" ? " (selected)" : ""}`;
  }

  function details(element) {
    if (element.tagName === "SELECT") return describeSelect(element);
    if (/^(checkbox|radio)$/.test(element.type))
      return `${element.type} "${label(element)}" ${element.checked ? "on" : "off"}`;
    return isField(element) ? describeField(element) : describeOther(element);
  }

  function describe(element) {
    const off = element.disabled || element.ariaDisabled === "true" ? " (disabled)" : "";
    return `[${reference(element)}] ${details(element)}${off}`;
  }

  function isHidden(element) {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|HEAD)$/i.test(element.tagName)) return true;
    if (getComputedStyle(element).display === "contents") return false;
    return !element.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
    });
  }

  function ending(element) {
    if (/^T[DH]$/.test(element.tagName)) return "cell";
    if (/^H[1-6]$/.test(element.tagName)) return "heading";
    return /^inline/.test(getComputedStyle(element).display) ? "inline" : "block";
  }

  function outline() {
    const lines = [];
    let text = "";

    function flush(prefix = "") {
      const line = clean(text);
      if (line) lines.push(prefix + line);
      text = "";
    }

    function visitAll(nodes) {
      for (const node of nodes) visit(node);
    }

    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) text += node.data;
      if (node.nodeType !== Node.ELEMENT_NODE || isHidden(node)) return;
      if (node.matches(control)) {
        flush();
        lines.push(describe(node));
        return;
      }
      if (node.tagName === "LABEL" && node.control) {
        visitAll(node.querySelectorAll(control));
        return;
      }

      const end = ending(node);
      if (end === "block" || end === "heading") flush();
      visitAll((node.shadowRoot ?? node).childNodes);
      if (end === "cell") text += " | ";
      if (end === "heading") flush("# ");
      if (end === "block") flush();
    }

    visit(document.body);
    flush();
    return lines;
  }

  function target(id) {
    const element = elements.get(id);
    if (!element?.isConnected) throw new Error(`[${id}] is not on the page now`);
    element.scrollIntoView({
      block: "center",
      behavior: "instant",
    });
    const box = element.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const top = document.elementFromPoint(x, y);
    if (
      top &&
      !element.contains(top) &&
      !top.contains(element) &&
      top.closest("label")?.control !== element
    )
      throw new Error(`[${id}] is covered by "${short(clean(top.innerText) || top.tagName, 60)}"`);
    return {
      x,
      y,
    };
  }

  function choose(id, option) {
    const element = id === null ? document.activeElement : elements.get(id);
    if (element?.tagName !== "SELECT") throw new Error(`[${id}] is not a select`);
    const found = [
      ...element.options,
    ].find((item) => clean(item.text).toLowerCase() === option.toLowerCase());
    if (!found) throw new Error(`[${id}] has no option "${option}"`);
    element.value = found.value;
    element.dispatchEvent(
      new Event("input", {
        bubbles: true,
      }),
    );
    element.dispatchEvent(
      new Event("change", {
        bubbles: true,
      }),
    );
  }

  function clear(id) {
    const element = elements.get(id);
    if (element?.value === undefined && !element?.isContentEditable)
      throw new Error(`[${id}] is not a field`);
    element.focus();
    element.select?.();
  }

  let changed = performance.now();
  new MutationObserver(() => {
    changed = performance.now();
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });

  async function settle(quiet, limit) {
    const end = performance.now() + limit;
    while (
      performance.now() < end &&
      (document.readyState !== "complete" || performance.now() - changed < quiet)
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
  }

  window.homeward = {
    outline,
    target,
    choose,
    clear,
    settle,
  };
})();
