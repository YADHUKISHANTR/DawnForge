import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright";

export interface Issue {
  kind: "accessibility" | "overflow" | "clipped-text" | "broken-navigation" | "runtime";
  severity: "minor" | "moderate" | "serious" | "critical";
  selector: string | null;
  detail: string;
  action: string;
  rule?: string;
  target?: string;
}

export async function accessibility(page: Page): Promise<Issue[]> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.flatMap(rule => rule.nodes.map((node): Issue => ({
    kind: "accessibility",
    severity: node.impact ?? rule.impact ?? "moderate",
    rule: rule.id,
    selector: node.target.flat().join(" >> "),
    detail: node.failureSummary ?? rule.help,
    action: `Run axe and check the ${rule.id} rule: ${rule.help}.`,
  })));
}

// This function is serialized by Playwright. All DOM helpers must live inside it.
export async function readDocument() {
  await document.fonts.ready;
  const links: { href: string; selector: string }[] = [];
  const anchors: string[] = [];
  const issues: Issue[] = [];
  const width = document.documentElement.clientWidth;

  function selectorFor(element: Element) {
    const parts: string[] = [];
    for (let el: Element | null = element; el; el = el.parentElement) {
      if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(el.id)}`);
        break;
      }
      let index = 1;
      for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.localName === el.localName) index++;
      }
      parts.unshift(`${CSS.escape(el.localName)}:nth-of-type(${index})`);
    }
    return parts.join(" > ");
  }

  function escapesViewport(el: HTMLElement) {
    const rect = el.getBoundingClientRect();
    if (rect.left >= -1 && rect.right <= width + 1) return false;
    // Don't blame descendants of the overflowing box, or content inside a scroller.
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const outer = p.getBoundingClientRect();
      if (getComputedStyle(p).overflowX !== "visible" || outer.left < -1 || outer.right > width + 1) return false;
    }
    return true;
  }

  for (const el of document.querySelectorAll("*")) {
    if (el.id) anchors.push(el.id);
    if (el instanceof HTMLAnchorElement && el.name) anchors.push(el.name);
    if (!(el instanceof HTMLElement) || !document.body.contains(el) || el === document.body) continue;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!rect.width || !rect.height || style.visibility !== "visible" || style.opacity === "0") continue;
    if (el instanceof HTMLAnchorElement && el.hasAttribute("href") && !el.hasAttribute("download")) {
      links.push({ href: el.href, selector: selectorFor(el) });
    }
    if (escapesViewport(el)) {
      issues.push({
        kind: "overflow", severity: "moderate", selector: selectorFor(el),
        detail: `Horizontal bounds ${Math.round(rect.left)}…${Math.round(rect.right)}px exceed the ${width}px viewport.`,
        action: "Compare the element's horizontal bounds with both viewport edges.",
      });
    }
    const clipsX = ["hidden", "clip"].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
    const clipsY = ["hidden", "clip"].includes(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
    if (!(clipsX || clipsY) || !el.innerText.trim() || style.textOverflow === "ellipsis") continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    if ((clipsX && (text.right > rect.right + 1 || text.left < rect.left - 1)) ||
        (clipsY && (text.bottom > rect.bottom + 1 || text.top < rect.top - 1))) {
      issues.push({
        kind: "clipped-text", severity: "moderate", selector: selectorFor(el),
        detail: `Content ${el.scrollWidth}×${el.scrollHeight}px is clipped by a ${el.clientWidth}×${el.clientHeight}px box.`,
        action: "Compare the visible text with the element's full text in DevTools.",
      });
    }
  }
  return { issues, links, anchors };
}
