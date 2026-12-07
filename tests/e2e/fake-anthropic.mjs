// A local stand-in for the Claude Messages API (Plan P13.4): e2e never calls the real API, needs no
// key and costs nothing. Playwright starts it as a second webServer and points the dev server's
// ANTHROPIC_BASE_URL here. It answers every message with the same two drafts, suggests the first
// project listed in the request for the message and the first draft and the second listed project
// (if any) for the second draft, and counts requests so a test can prove nothing was sent. For
// "Merge tasks" (recognised by its system prompt) it combines the headings it was given; for focus
// notes it writes one line naming the task.
import http from "node:http"

const port = Number(process.env.FAKE_ANTHROPIC_PORT ?? 3999)
let count = 0

const isoDay = (d) => d.toISOString().slice(0, 10)

/** "Merge tasks" (Plan P14.4): one combined task from the headings it was given. */
function mergeReply(text) {
  const headings = [...text.matchAll(/^Heading: (.+)$/gm)].map((m) => m[1])
  return {
    title: "Ship the sign-in work",
    summary: `Everything needed to finish sign-in, combined from ${headings.length} tasks.`,
    checklist: headings.map((h, i) => ({ text: h, done: i === headings.length - 1 })),
    next_action: "Start with the Google button",
  }
}

function reply(body) {
  const first = body?.messages?.[0]?.content ?? ""
  const text = typeof first === "string" ? first : first.map((b) => b.text ?? "").join("\n")
  const system = typeof body?.system === "string" ? body.system : JSON.stringify(body?.system ?? "")
  if (system.includes("combine several tasks")) {
    return message(body, mergeReply(text))
  }
  // Work summary (Plan P18.5): finished tasks labelled "bug" are fixed, other finished ones added,
  // moved ones in progress; one section per project it was given.
  if (system.includes("update for a client")) {
    const sections = [...text.matchAll(/<project name="([^"]+)">([\s\S]*?)<\/project>/g)].map(
      ([, project, body]) => {
        const part = (head) =>
          (new RegExp(`${head}:\\n([\\s\\S]*?)(?:\\n[A-Z][^\\n]*:\\n|$)`).exec(body)?.[1] ?? "")
            .split("\n")
            .filter((l) => l.startsWith("- "))
            .map((l) => l.slice(2))
        const finished = part("Finished")
        const title = (l) => l.replace(/ \(part of:.*$/, "").replace(/ \[labels:.*$/, "")
        return {
          project,
          fixed: finished
            .filter((l) => /labels:.*\bbug\b/.test(l))
            .map((l) => `Fixed: ${title(l)}`),
          added: finished
            .filter((l) => !/labels:.*\bbug\b/.test(l))
            .map((l) => `Added: ${title(l)}`),
          improved: [],
          in_progress: part("Moved forward \\(not finished\\)").map((l) => l.split(":")[0]),
        }
      },
    )
    return message(body, { sections })
  }
  // Focus notes (Plan P17.5): a line naming the task it was given.
  if (system.includes("notes for one focus period")) {
    const task = /^Task: (.+)$/m.exec(text)?.[1] ?? "the task"
    const now = /^Status now: (.+)$/m.exec(text)?.[1] ?? "unknown"
    return message(body, { notes: `- Worked on ${task}; it is ${now} now.` })
  }
  const listed = [
    ...(/Active projects:\n((?:- .+\n?)+)/.exec(text)?.[1] ?? "").matchAll(/^- (.+)$/gm),
  ].map((m) => m[1])
  const project = listed[0] ?? null
  const output = {
    project,
    tasks: [
      {
        title: "Add Google sign-in to the portal",
        summary: "The client wants people to sign in to the portal with Google.",
        checklist: ["Google button on the sign-in page", "Email sign-in keeps working"],
        priority: "urgent",
        due_date: isoDay(new Date(Date.now() + 4 * 86_400_000)),
        next_action: "Create the Google OAuth client",
        project,
      },
      {
        title: "Fix the invoice PDF total",
        summary: "The total is cut off at the bottom of the invoice PDF.",
        checklist: ["Total fully visible on A4"],
        priority: "high",
        due_date: null,
        next_action: null,
        project: listed[1] ?? null,
      },
    ],
  }
  return message(body, output)
}

/** A Messages API reply whose text is the structured output. */
function message(body, output) {
  return {
    id: `msg_fake_${count}`,
    type: "message",
    role: "assistant",
    model: body?.model ?? "claude-opus-5-5",
    content: [{ type: "text", text: JSON.stringify(output) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 100 },
  }
}

http
  .createServer((req, res) => {
    const send = (status, obj) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(obj))
    }
    if (req.method === "GET" && req.url === "/health") return send(200, { ok: true })
    if (req.method === "GET" && req.url === "/count") return send(200, { count })
    if (req.method === "POST" && req.url === "/reset") {
      count = 0
      return send(200, { count })
    }
    if (req.method === "POST" && req.url?.startsWith("/v1/messages")) {
      let raw = ""
      req.on("data", (chunk) => (raw += chunk))
      req.on("end", () => {
        count += 1
        let body = null
        try {
          body = JSON.parse(raw)
        } catch {
          return send(400, { type: "error", error: { type: "invalid_request_error" } })
        }
        send(200, reply(body))
      })
      return
    }
    send(404, { type: "error", error: { type: "not_found_error" } })
  })
  .listen(port, "127.0.0.1", () => console.log(`Fake Claude API on http://127.0.0.1:${port}`))
