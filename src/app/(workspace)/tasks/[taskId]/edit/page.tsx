import type { Metadata } from "next"
import { Suspense } from "react"
import Link from "next/link"
import { redirect } from "next/navigation"
import { ChevronLeft } from "lucide-react"

import { PageContainer, PageHeader } from "@/components/shared/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { getMyProfile } from "@/features/profile/queries"
import { updateTask } from "@/features/tasks/actions"
import { TaskForm } from "@/features/tasks/components/task-form"
import {
  countSubtasks,
  getTask,
  listProjectOptions,
  listRepositoryOptions,
  listTaskOptions,
} from "@/features/tasks/queries"
import { toZonedDateInput } from "@/lib/timezones"

export const metadata: Metadata = { title: "Edit task" }

/**
 * Full task edit (Plan P3.9/P3.10). Choosing another project (Plan P19.2) reloads the repository and
 * parent choices through ?project=, keeping the typed fields; saving moves the task first.
 */
export default function EditTaskPage({ params, searchParams }: PageProps<"/tasks/[taskId]/edit">) {
  return (
    <PageContainer>
      <Suspense fallback={<Skeleton className="h-[36rem] w-full max-w-3xl" />}>
        <EditTask params={params} searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  )
}

async function EditTask({
  params,
  searchParams,
}: {
  params: PageProps<"/tasks/[taskId]/edit">["params"]
  searchParams: PageProps<"/tasks/[taskId]/edit">["searchParams"]
}) {
  const [{ taskId }, sp] = await Promise.all([params, searchParams])
  const task = await getTask(taskId)
  if (task.archived_at) redirect(`/tasks/${task.id}`)

  const active = await listProjectOptions()
  // The task's own project stays a choice even when it is archived.
  const projects = active.some((p) => p.id === task.project_id)
    ? active
    : [{ id: task.project_id, name: task.project.name }, ...active]
  const requested = typeof sp.project === "string" ? sp.project : null
  const projectId =
    requested && projects.some((p) => p.id === requested) ? requested : task.project_id
  const moving = projectId !== task.project_id

  const [repositories, tasks, profile, subtaskCount] = await Promise.all([
    listRepositoryOptions(projectId),
    listTaskOptions(projectId, task.id),
    getMyProfile(),
    countSubtasks(task.id),
  ])

  return (
    <>
      <Link
        href={`/tasks/${task.id}`}
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" aria-hidden />
        Back to task
      </Link>
      <PageHeader title="Edit task" description={`In ${task.project.name}`} />
      <TaskForm
        action={updateTask.bind(null, task.id)}
        defaults={{
          title: task.title,
          status: task.status,
          priority: task.priority,
          description: task.description ?? "",
          next_action: task.next_action ?? "",
          blocker_details: task.blocker_details ?? "",
          due_date: toZonedDateInput(task.due_at, profile.timezone),
          // Repositories and parents belong to a project: none carry over to another one.
          repository_id: moving ? null : task.repository_id,
          parent_task_id: moving ? null : task.parent_task_id,
          external_reference_url: task.external_reference_url ?? "",
        }}
        projects={projects}
        projectId={projectId}
        move={{
          fromProjectId: task.project_id,
          fromProjectName: task.project.name,
          subtaskCount,
        }}
        repositories={repositories}
        parentOptions={tasks.map((t) => ({ id: t.id, name: t.title }))}
        submitLabel="Save task"
        cancelHref={`/tasks/${task.id}`}
      />
    </>
  )
}
