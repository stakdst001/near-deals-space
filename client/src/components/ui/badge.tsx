import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

// shadcn Badge structure; DADS chip-label colors (semantic warning / key).
export function Badge({
className,
variant = "warning",
...props
}: HTMLAttributes<HTMLSpanElement> & { variant?: "warning" | "secondary" | "ok" }) {
return (
<span
className={cn(
"inline-flex max-w-full items-center break-words rounded-full px-2 py-0.5 text-center text-xs font-bold leading-[1.5] [overflow-wrap:anywhere]",
variant === "warning"
? "bg-[var(--warn-bg)] text-[var(--warn-text)]"
: variant === "ok"
? "bg-[var(--ok-bg)] text-[var(--ok-text)]"
: "bg-[var(--accent-soft)] text-[var(--link)]",
className,
)}
{...props}
/>
);
}
