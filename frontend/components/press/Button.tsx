import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "default" | "primary" | "fans";
const cls = (variant: Variant, extra?: string) => ["btn", variant !== "default" ? variant : "", extra ?? ""].filter(Boolean).join(" ");

/** The test-pressing button: mono caps, ink outline. `pressed` → red (or blue for fans) while its window plays. */
export function Button({
  variant = "default",
  pressed,
  className,
  children,
  ...rest
}: { variant?: Variant; pressed?: boolean; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cls(variant, className)} aria-pressed={pressed === undefined ? undefined : pressed} {...rest}>
      {children}
    </button>
  );
}

export function ButtonLink({ href, variant = "default", children, className }: { href: string; variant?: Variant; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cls(variant, className)}>
      {children}
    </Link>
  );
}
