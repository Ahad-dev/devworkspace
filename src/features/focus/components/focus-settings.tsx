"use client"

import * as React from "react"
import { Settings2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { saveFocusSettings } from "../actions"
import { ensureNotificationPermission, notificationsSupported } from "../alerts"
import { FOCUS_LIMITS, type FocusSettings } from "../utils"

type NumberKey = keyof typeof FOCUS_LIMITS
type BoolKey = Exclude<keyof FocusSettings, NumberKey>

const NUMBERS: { key: NumberKey; label: string; unit: string }[] = [
  { key: "focusMinutes", label: "Focus", unit: "min" },
  { key: "shortBreakMinutes", label: "Short break", unit: "min" },
  { key: "longBreakMinutes", label: "Long break", unit: "min" },
  { key: "longBreakEvery", label: "Long break after", unit: "focus periods" },
  { key: "dailyGoal", label: "Daily goal", unit: "focus periods" },
]

const SWITCHES: { key: BoolKey; label: string; hint?: string }[] = [
  { key: "autoStartBreaks", label: "Start breaks on their own" },
  { key: "autoStartFocus", label: "Start the next focus period on its own" },
  { key: "sound", label: "Play a chime when a period ends" },
  {
    key: "notifications",
    label: "Show a desktop notification",
    hint: "When DevWorkspace isn't the window you're in.",
  },
  { key: "tabTitle", label: "Show the time left in the tab title" },
  {
    key: "claudeNotes",
    label: "Draft notes with Claude",
    hint: "When a focus period on a task ends, Claude gets the task's title, status, next action, subtasks and recorded changes (never its description or comments) and drafts the notes. You save them.",
  },
]

/** Timer settings (Plan P17.4), saved in your profile so every device uses them. */
export function FocusSettingsSheet({ settings }: { settings: FocusSettings }) {
  const [open, setOpen] = React.useState(false)
  const [values, setValues] = React.useState(settings)
  const [errors, setErrors] = React.useState<Record<string, string[]>>({})
  const [pending, startTransition] = React.useTransition()
  const [blocked, setBlocked] = React.useState(false)

  function onOpenChange(next: boolean) {
    if (next) {
      setValues(settings)
      setErrors({})
      setBlocked(notificationsSupported() && Notification.permission === "denied")
    }
    setOpen(next)
  }

  function save(e: React.FormEvent) {
    e.preventDefault()
    if (values.notifications) {
      // Saving is a click, so the browser lets us ask for permission now.
      void ensureNotificationPermission().then((p) => setBlocked(p === "denied"))
    }
    startTransition(async () => {
      const result = await whenOnline(() => saveFocusSettings(values), offlineResult)
      if (!result.ok) {
        setErrors("fieldErrors" in result && result.fieldErrors ? result.fieldErrors : {})
        toast.error(result.error)
        return
      }
      toast.success("Timer settings saved.")
      setOpen(false)
    })
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <Button variant="outline" className="w-fit">
          <Settings2 />
          Timer settings
        </Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto">
        <form onSubmit={save} className="flex h-full flex-col">
          <SheetHeader>
            <SheetTitle>Timer settings</SheetTitle>
            <SheetDescription>Lengths, the daily goal, alerts and notes.</SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-5 px-4">
            <fieldset className="grid grid-cols-2 gap-3">
              <legend className="mb-2 text-sm font-medium">Lengths and goal</legend>
              {NUMBERS.map(({ key, label, unit }) => {
                const [min, max] = FOCUS_LIMITS[key]
                const id = `focus-${key}`
                return (
                  <div key={key} className="flex flex-col gap-1.5">
                    <Label htmlFor={id}>{label}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id={id}
                        type="number"
                        inputMode="numeric"
                        min={min}
                        max={max}
                        value={values[key]}
                        aria-invalid={errors[key] ? true : undefined}
                        aria-describedby={errors[key] ? `${id}-error` : undefined}
                        className="w-20"
                        onChange={(e) =>
                          setValues((v) => ({ ...v, [key]: e.target.valueAsNumber || 0 }))
                        }
                      />
                      <span className="text-xs text-muted-foreground">{unit}</span>
                    </div>
                    {errors[key] ? (
                      <p id={`${id}-error`} className="text-xs text-destructive">
                        {errors[key]![0]}
                      </p>
                    ) : null}
                  </div>
                )
              })}
            </fieldset>
            <fieldset className="flex flex-col gap-3">
              <legend className="mb-2 text-sm font-medium">Behaviour</legend>
              {SWITCHES.map(({ key, label, hint }) => (
                <div key={key} className="flex items-start gap-2.5">
                  <Checkbox
                    id={`focus-${key}`}
                    checked={values[key]}
                    onCheckedChange={(checked) =>
                      setValues((v) => ({ ...v, [key]: checked === true }))
                    }
                    className="mt-0.5"
                  />
                  <div className="flex flex-col gap-0.5">
                    <Label htmlFor={`focus-${key}`} className="font-normal">
                      {label}
                    </Label>
                    {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
                    {key === "notifications" && values.notifications && blocked ? (
                      <p className="text-xs text-destructive">
                        This browser blocks notifications for DevWorkspace. Allow them in the site
                        settings.
                      </p>
                    ) : null}
                  </div>
                </div>
              ))}
            </fieldset>
          </div>
          <SheetFooter>
            <Button type="submit" disabled={pending}>
              Save settings
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
