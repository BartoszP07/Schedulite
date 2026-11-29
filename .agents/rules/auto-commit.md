# Schedulite Auto-Commit & Push Protocol

After **every** code, config, or documentation change that **you** (the assistant) specifically make and verify in this repository:

1. **Delegate to `git-auto-committer`**:
   - Invoke the `git-auto-committer` subagent using `invoke_subagent` (`TypeName: "git-auto-committer"`, `Role: "Git Auto-Committer"`).
   - Provide:
     - The exact list of files **you** created, modified, or deleted in this change.
     - A brief summary of what changed so it can write an accurate commit message.
2. **Scope & Safety**:
   - Only commit and push changes **you** specifically made (never stage unrelated manual edits by the user unless explicitly requested).
   - Never commit `.env`, `schedulite.db`, or any secrets/runtime databases.
   - Skip auto-committing if the user explicitly asks not to commit/push, or if the task was purely read-only / no files changed.
3. **Wait & Report**:
   - Wait for `git-auto-committer` to finish before your final reply, and include the resulting commit hash and message in your response.
