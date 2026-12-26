import { createElement, useEffect, useRef, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from "react";
import type { CheckoutReceipt } from "../checkout/types.js";
import { openCheckout } from "./dialog.js";

export interface Pq402CheckoutButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  /** ID of a payment link, `pl_…`, or of a checkout session, `cs_…`. */
  linkId: string;
  /** Where the checkout is served. Defaults to https://pq402.com. */
  origin?: string;
  /**
   * Called once, when the checkout reports a payment. For the interface only: whoever uses the browser can call it with
   * anything. Deliver when your server gets the signed webhook, or after `verifyCheckoutReceipt` on your server.
   */
  onSuccess?: (receipt: CheckoutReceipt) => void;
  onClose?: () => void;
  children?: ReactNode;
}

/**
 * A button that opens a PQ402 checkout in a dialog. It is unstyled, takes every attribute of a button, and renders on a
 * server. Cancel its `onClick` event to keep the dialog closed.
 */
export function Pq402CheckoutButton({ linkId, origin, onSuccess, onClose, onClick, children = "Pay", ...rest }: Pq402CheckoutButtonProps): ReactElement {
  // The dialog can stay open while the page renders again, and has to call the newest functions.
  const latest = useRef({ onSuccess, onClose });
  useEffect(() => {
    latest.current = { onSuccess, onClose };
  });
  return createElement<ButtonHTMLAttributes<HTMLButtonElement>, HTMLButtonElement>(
    "button",
    {
      ...rest,
      type: "button",
      "aria-haspopup": "dialog",
      onClick: (event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        openCheckout(
          linkId,
          { origin, onSuccess: (receipt) => latest.current.onSuccess?.(receipt), onClose: () => latest.current.onClose?.() },
          event.currentTarget,
        );
      },
    },
    children,
  );
}

export { openCheckout, type CheckoutDialog, type CheckoutDialogOptions } from "./dialog.js";
export type { CheckoutReceipt } from "../checkout/types.js";
