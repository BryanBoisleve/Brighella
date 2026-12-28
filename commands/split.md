---
description: "Split a job between the agents"
argument-hint: "<tasks>"
---
Split this work into independent tasks and call the Brighella tool ask_swarm, one agent per task, with worktree=true for those that edit files. Use the absolute path of the current project as cwd, and pick level (quick, standard or deep) from how hard the work is. Show me the split in one line per task first. When they finish, sum up each result and how to take the changes. The work:

$ARGUMENTS
