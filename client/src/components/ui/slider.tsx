import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

// shadcn Slider API on a native range input (keyboard and touch accessible).
export interface SliderProps
extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
value: number;
onValueChange: (value: number) => void;
}

export const Slider = forwardRef<HTMLInputElement, SliderProps>(
({ className, value, onValueChange, ...props }, ref) => (
<input
ref={ref}
type="range"
value={value}
onChange={(event) => onValueChange(Number(event.target.value))}
className={cn("min-h-[max(2.75rem,44px)] w-full cursor-pointer", className)}
{...props}
/>
),
);
Slider.displayName = "Slider";
