---
description: "Plan, code, review: one agent after another"
argument-hint: "<task>"
---
Call the Brighella tool ask_team with mode="relay", background=true unless the settings refuse background jobs, then wait for it with get_job, and this task. Use the absolute path of the current project as cwd, and pick level (quick, standard or deep) from how hard the work is. The work is done in a separate worktree. If I want to approve the plan first, add approve_plan=true, show me the plan, and go on (resume, with what I said as note) only after my answer. When it is finished, tell me what the review says, show me the changes in short, and how to take them. Do not merge anything without my yes. The task:

$ARGUMENTS
