import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "./button";

// shadcn Sheet (side drawer) structure: slides in from the right
// (the settings gear sits at the header's top right), dimmed overlay
// behind, closes on overlay click or Escape.
export function Sheet({
open,
onOpenChange,
title,
children,
}: {
open: boolean;
onOpenChange: (open: boolean) => void;
title: string;
children: ReactNode;
}) {
useEffect(() => {
if (!open) return;
const onKey = (event: KeyboardEvent) => {
if (event.key === "Escape") onOpenChange(false);
};
document.addEventListener("keydown", onKey);
return () => document.removeEventListener("keydown", onKey);
}, [open, onOpenChange]);

// Focus the dialog once when it opens. An inline ref callback
// (ref={(node) => node?.focus()}) is re-invoked on every render, so
// each keystroke in a settings input moved focus back to the dialog,
// blurred the input, and closed the keyboard.
const dialogRef = useRef<HTMLDivElement>(null);
useEffect(() => {
if (open) dialogRef.current?.focus();
}, [open]);

if (!open) return null;
return (
<div className="fixed inset-0 z-50">
<button
type="button"
aria-label="設定を閉じる"
className="absolute inset-0 h-full w-full cursor-default bg-[var(--overlay)]"
onClick={() => onOpenChange(false)}
/>
<div
role="dialog"
aria-modal="true"
aria-label={title}
tabIndex={-1}
ref={dialogRef}
className={cn(
// Fixed px width and the settings-fixed scope (theme.css): the
// font-size setting scales the list behind the panel, never the
// panel itself, so the slider thumb cannot flee the finger.
"settings-fixed absolute inset-y-0 right-0 flex w-[min(320px,88vw)] flex-col overflow-y-auto bg-[var(--surface)] pb-safe pt-safe shadow-xl",
"animate-[sheet-in_200ms_ease-out]",
)}
>
<style>{"@keyframes sheet-in{from{transform:translateX(100%)}to{transform:translateX(0)}}@media (prefers-reduced-motion: reduce){[role=dialog]{animation:none!important}}"}</style>
<div className="flex items-center justify-between px-4 py-2">
<h2 className="text-lg font-bold leading-[1.5]">{title}</h2>
<Button variant="ghost" size="icon" aria-label="閉じる" onClick={() => onOpenChange(false)}>
<X aria-hidden />
</Button>
</div>
{children}
</div>
</div>
);
}
