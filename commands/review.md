---
description: "Have the other agents review the current changes"
argument-hint: "[what to look at first]"
---
Have the uncommitted changes of this repository reviewed by the other agents: call the Brighella tool ask_all with role="reviewer" and a prompt that asks them to review the output of git diff HEAD and the untracked files. They have no shell: include the diff in the prompt, or name the changed files if it is long. Leave out any secret. Use the absolute path of the current project as cwd, and pick level (quick, standard or deep) from how hard the work is. Then check each problem against the code yourself, and list only the real ones, most serious first. What to look at first (may be empty):

$ARGUMENTS
