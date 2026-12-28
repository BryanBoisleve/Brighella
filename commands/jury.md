---
description: "The agents mark each other's answers, best one first"
argument-hint: "<question or change>"
---
Call the Brighella tool ask_team with mode="jury", background=true unless the settings refuse background jobs, then wait for it with get_job, and this request. Use the absolute path of the current project as cwd, and pick level (quick, standard or deep) from how hard the work is. Add patch=true if it asks for a code change. Give me the ranking with the marks, then the best answer, and say whether you agree with the ranking after checking it against the code.

$ARGUMENTS
