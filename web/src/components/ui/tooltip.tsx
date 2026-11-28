import * as React from "react"
import { cn } from "@/lib/utils"
import { Popover as PopoverPrimitive, Tooltip as TooltipPrimitive } from "radix-ui"

const tooltipSurface = "z-50 w-fit rounded-xl bg-foreground px-3 py-1.5 text-xs text-balance text-background"
const tooltipArrow = "z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground"

function subscribeToTouchPointer(onChange: () => void) {
  const query = window.matchMedia("(pointer: coarse)")
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

function hasTouchPointer() {
  return window.matchMedia("(pointer: coarse)").matches
}

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          tooltipSurface,
          "origin-(--radix-tooltip-content-transform-origin) animate-in fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className={tooltipArrow} />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

// Explanations have their own trigger. Action buttons still perform their action on a tap.
function InfoTooltip({
  trigger,
  label,
  children,
  className,
}: {
  trigger: React.ReactElement
  label: string
  children: React.ReactNode
  className?: string
}) {
  const touch = React.useSyncExternalStore(subscribeToTouchPointer, hasTouchPointer, () => false)

  if (touch) {
    return (
      <PopoverPrimitive.Root>
        <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            data-slot="info-popover"
            aria-label={label}
            side="top"
            sideOffset={6}
            collisionPadding={12}
            onOpenAutoFocus={(event) => event.preventDefault()}
            className={cn(tooltipSurface, "max-w-[min(18rem,calc(100vw-24px))]", className)}
          >
            {children}
            <PopoverPrimitive.Arrow className={tooltipArrow} />
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="top" className={className}>{children}</TooltipContent>
    </Tooltip>
  )
}

export { InfoTooltip, Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
