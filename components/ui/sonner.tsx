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
        success: <CircleCheckIcon className="size-5 shrink-0 text-[#155F65]" />,
        info: <InfoIcon className="size-5 shrink-0 text-[#155F65]" />,
        warning: <TriangleAlertIcon className="size-5 shrink-0 text-amber-600" />,
        error: <OctagonXIcon className="size-5 shrink-0 text-rose-600" />,
        loading: <Loader2Icon className="size-5 shrink-0 animate-spin text-[#155F65]" />,
      }}
      toastOptions={{
        classNames: {
          toast:
            "group toast !rounded-2xl !border !border-[#C5E3E4] !bg-white/95 !px-4 !py-3.5 !text-[#202827] !shadow-[0_14px_38px_rgba(21,95,101,0.16)] backdrop-blur-md",
          title: "!text-sm !font-extrabold !tracking-[-0.01em] !text-[#202827]",
          description: "!text-xs !font-medium !leading-relaxed !text-[#55656A]",
          success: "!border-emerald-200 !bg-[#EAF4F2]/95",
          error: "!border-rose-200 !bg-rose-50/95",
          warning: "!border-amber-200 !bg-amber-50/95",
          info: "!border-[#C5E3E4] !bg-white/95",
          closeButton:
            "!border !border-stone-200 !bg-white !text-stone-500 hover:!bg-stone-100 hover:!text-stone-800",
          actionButton:
            "!rounded-full !bg-[#155F65] !px-3 !py-1.5 !text-xs !font-bold !text-white",
          cancelButton:
            "!rounded-full !bg-stone-100 !px-3 !py-1.5 !text-xs !font-bold !text-stone-700",
        },
      }}
      style={
        {
          "--normal-bg": "#ffffff",
          "--normal-text": "#202827",
          "--normal-border": "#C5E3E4",
          "--border-radius": "1rem",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
