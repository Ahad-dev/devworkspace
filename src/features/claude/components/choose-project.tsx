"use client"

import * as React from "react"
import { toast } from "sonner"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { linkFolderToProject } from "../actions"

/** Links an unlinked folder to a project, remembered for later Claude sessions (Plan P15.3). */
export function ChooseProject({
  sessionId,
  folderName,
  projects,
}: {
  sessionId: string
  folderName: string
  projects: { id: string; name: string }[]
}) {
  const [pending, startTransition] = React.useTransition()
  return (
    <Select
      value=""
      disabled={pending || projects.length === 0}
      onValueChange={(projectId) =>
        startTransition(async () => {
          const r = await whenOnline(
            () => linkFolderToProject({ sessionId, projectId }),
            offlineResult,
          )
          if (r.ok) toast.success(`${folderName} linked`)
          else toast.error(r.error)
        })
      }
    >
      <SelectTrigger size="sm" className="w-44" aria-label={`Choose the project for ${folderName}`}>
        <SelectValue placeholder={pending ? "Linking…" : "Choose project"} />
      </SelectTrigger>
      <SelectContent>
        {projects.map((p) => (
          <SelectItem key={p.id} value={p.id}>
            {p.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
