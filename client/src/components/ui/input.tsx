import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

// shadcn Input structure; DADS tokens for border, corners, and type.
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
({ className, type = "text", ...props }, ref) => (
<input
ref={ref}
type={type}
className={cn(
"flex min-h-[max(2.75rem,44px)] w-full rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-base leading-[1.5] text-[var(--text)] placeholder:text-[var(--dim)] disabled:cursor-not-allowed disabled:opacity-50",
className,
)}
{...props}
/>
),
);
Input.displayName = "Input";
