---
description: "Have the agents debate a decision"
argument-hint: "<question>"
---
Call the Brighella tool ask_team with mode="debate", background=true unless the settings refuse background jobs, then wait for it with get_job, and this question. Use the absolute path of the current project as cwd, and pick level (quick, standard or deep) from how hard the work is. Then tell me what they agree on, what they still disagree on, and which side the code supports.

$ARGUMENTS
