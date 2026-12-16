import { cn } from "../../lib/utils";

// shadcn Tabs list/trigger structure; DADS tab underline for the active tab.
export function TabsList({
children,
label,
}: {
children: React.ReactNode;
label: string;
}) {
return (
<div
role="tablist"
aria-label={label}
className="flex border-b border-[var(--border)]"
>
{children}
</div>
);
}

export function TabsTrigger({
active,
onClick,
children,
}: {
active: boolean;
onClick: () => void;
children: React.ReactNode;
}) {
return (
<button
type="button"
role="tab"
aria-selected={active}
onClick={onClick}
className={cn(
// No background change on tap/press/hover: the active tab is shown
// by the underline and bold text only. Keyboard focus keeps the
// outline from the base styles.
"min-h-[max(2.75rem,44px)] min-w-0 flex-1 basis-0 whitespace-nowrap border-b-4 bg-transparent px-1 py-2 text-center text-[min(1.0625rem,21px)] leading-[1.5] [-webkit-tap-highlight-color:transparent] hover:bg-transparent focus:bg-transparent active:bg-transparent",
active
? "border-[var(--accent)] font-bold text-[var(--text)]"
: "border-transparent text-[var(--dim)] hover:text-[var(--text)]",
)}
>
{children}
</button>
);
}
