"use client"

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "@/components/icons"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      closeButton
      icons={{
        success: <CircleCheckIcon className="size-5 shrink-0 text-[var(--s-a33f27,#174C3C)]" />,
        info: <InfoIcon className="size-5 shrink-0 text-[var(--s-a33f27,#174C3C)]" />,
        warning: <TriangleAlertIcon className="size-5 shrink-0 text-amber-600" />,
        error: <OctagonXIcon className="size-5 shrink-0 text-rose-600" />,
        loading: <Loader2Icon className="size-5 shrink-0 animate-spin text-[var(--s-a33f27,#174C3C)]" />,
      }}
      toastOptions={{
        classNames: {
          toast:
            "group toast !rounded-2xl !border !border-[var(--s-ebd596,#E8EDE8)] !bg-white/95 !px-4 !py-3.5 !text-[var(--s-1e1f1a,#202923)] !shadow-[0_14px_38px_var(--s-rgba21951010p16,rgba(23,76,60,0.16))] backdrop-blur-md",
          title: "!text-sm !font-extrabold !tracking-[-0.01em] !text-[var(--s-1e1f1a,#202923)]",
          description: "!text-xs !font-medium !leading-relaxed !text-[var(--s-565b50,#69756E)]",
          success: "!border-emerald-200 !bg-[var(--s-fcf1c8,#EAEAEA)]/95",
          error: "!border-rose-200 !bg-rose-50/95",
          warning: "!border-amber-200 !bg-amber-50/95",
          info: "!border-[var(--s-ebd596,#E8EDE8)] !bg-white/95",
          closeButton:
            "!border !border-stone-200 !bg-white !text-stone-500 hover:!bg-stone-100 hover:!text-stone-800",
          actionButton:
            "!rounded-full !bg-[var(--s-cc3a1e,#174C3C)] !px-3 !py-1.5 !text-xs !font-bold !text-white",
          cancelButton:
            "!rounded-full !bg-stone-100 !px-3 !py-1.5 !text-xs !font-bold !text-stone-700",
        },
      }}
      style={
        {
          "--normal-bg": "#ffffff",
          "--normal-text": "var(--s-1e1f1a,#202923)",
          "--normal-border": "var(--s-ebd596,#EAEAEA)",
          "--border-radius": "1rem",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
