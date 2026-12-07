import type { ApprovalDecision } from "./approvals";
import type { TaskRecord } from "./memory";
import { routineDue } from "./routines";

/**
 * The desktop scheduler only starts rows whose runner is "local", and only
 * while this app (including the tray) is open. A future server-side runner on
 * the cloud computer would claim rows with runner "cloud" and write status
 * back into the same table. This process does not start those rows.
 */
export function taskDue(
  task: Pick<TaskRecord, "kind" | "status" | "enabled" | "cron" | "runAt" | "lastRunAt" | "runner">,
  now: Date,
): boolean {
  if (!task.enabled) return false;
  if (task.runner !== "local") return false;
  if (task.status === "running" || task.status === "waiting") return false;
  if (task.kind === "background") return task.status === "queued";
  if (task.kind === "once") {
    if (task.status !== "queued") return false;
    return task.runAt == null || task.runAt <= now.getTime();
  }
  if (task.kind === "cron") {
    if (!task.cron) return false;
    try {
      return routineDue({ cron: task.cron, lastRunAt: task.lastRunAt, enabled: true }, now);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Background and scheduled runs use the same approval gate as chat.
 * Reads pass. Anything that needs approval waits in the dialog queue.
 * Nothing is pre-approved for a task.
 */
export function taskToolPolicy(decision: Pick<ApprovalDecision, "requiresApproval">): "allow" | "wait" {
  return decision.requiresApproval ? "wait" : "allow";
}
