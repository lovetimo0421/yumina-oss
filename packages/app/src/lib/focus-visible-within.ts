import type { FocusEvent, KeyboardEvent } from "react";

/**
 * Spread on a card to mirror `:has(:focus-visible)` as a `data-focus-visible` attribute.
 *
 * A `:has()` rule on every card makes the browser re-check the card on each change inside it, which was half
 * the style cost of scrolling Discover on a phone. The attribute is written straight to the element, so
 * keyboard focus moving through a grid re-renders nothing.
 */
const ATTR = "data-focus-visible";

function sync(card: HTMLElement) {
  card.toggleAttribute(ATTR, card.querySelector(":focus-visible") !== null);
}

export const focusVisibleWithin = {
  onFocus: (event: FocusEvent<HTMLElement>) => sync(event.currentTarget),
  // Focus moving to another control in the same card is followed by its own focus event.
  onBlur: (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.removeAttribute(ATTR);
  },
  // A control focused with the mouse starts to show its ring once a key is pressed.
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => sync(event.currentTarget),
  onKeyUp: (event: KeyboardEvent<HTMLElement>) => sync(event.currentTarget),
};
