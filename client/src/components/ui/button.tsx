import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

// shadcn Button structure; colors, corners, and target size from DADS tokens.
type Variant = "default" | "secondary" | "outline" | "ghost";
type Size = "default" | "sm" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
variant?: Variant;
size?: Size;
}

const variants: Record<Variant, string> = {
default:
"bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] border border-transparent",
secondary:
"bg-[var(--surface-alt)] text-[var(--text)] hover:bg-[var(--accent-soft)] border border-transparent",
outline:
"bg-[var(--surface)] text-[var(--text)] border border-[var(--border-strong)] hover:bg-[var(--surface-alt)]",
ghost: "bg-transparent text-[var(--text)] border border-transparent hover:bg-[var(--surface-alt)]",
};

const sizes: Record<Size, string> = {
default: "min-h-[max(2.75rem,44px)] px-4 py-2 text-base",
sm: "min-h-[max(2.75rem,44px)] px-3 py-1.5 text-sm",
icon: "h-11 w-11 shrink-0",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
({ className, variant = "default", size = "default", type = "button", ...props }, ref) => (
<button
ref={ref}
type={type}
className={cn(
"inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[var(--radius)] font-bold leading-[1.5] transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-5 [&_svg]:shrink-0",
variants[variant],
sizes[size],
className,
)}
{...props}
/>
),
);
Button.displayName = "Button";
