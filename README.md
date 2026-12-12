> Read-only mirror of the published `babli` CLI. Source lives in the monorepo (infi-pc/babli). Install with `npm i -g babli`.

# Babli CLI

To archive keys that are no longer in your configured local translation files:

```bash
babli push --prune --dry-run --json
babli push --prune --no-interaction
```

`push --prune` also uploads local changes but does not start AI translation. It supports `--key` and `--namespace` filters and handles deletion-only changes. Keys present in any configured local language file are kept; this does not scan application code for usage. Archives preserve translations and can be restored with `babli key unarchive`.

Use `sync-and-translate --prune --json` to include archiving in the full translation workflow. Without `--prune`, noninteractive commands keep server-only keys; interactive sync offers a choice even when there is nothing to upload.

Both commands refuse to archive keys when no configured local files are found. Check your file paths, or add `--allow-empty-prune` when this is intentional. This flag does not enable pruning by itself. Existing files containing no keys are valid inputs. Archiving runs after all upload batches succeed; a failed upload keeps the old keys active.


Use Babli.ai from your commandline. Sync your project with Babli.

## Use

Agents must prepare descriptions for the selected keys before starting translation.
Add new keys and source text to your translation files, then push and export:

```bash
babli push --json --no-interaction
babli key export --language en --output keys.json --json --no-interaction
```

Use the project's source language in place of `en`. Inspect the selected keys' code
usages and keep useful existing descriptions. Draft missing or outdated descriptions
with their UI role, intended meaning, and placeholder meanings, then save them:

```bash
babli key update --file descriptions.json --dry-run --json --no-interaction
babli key update --file descriptions.json --json --no-interaction
```

See [Write key descriptions from code context](#write-key-descriptions-from-code-context)
for the file format and guards. Resolve upload conflicts before translating. Record
unclear keys as unresolved, and leave them out of translation until clarified;
use `translate --key-id <id>` for a resolved subset. Do not invent context to fill
missing descriptions.

Once descriptions are saved, estimate, translate, and pull the same prepared scope:

```bash
babli translate --namespace speech --estimate --json
babli translate --namespace speech --max-credits 7.00 --wait --json
babli pull --namespace speech --json --no-interaction
```

The example uses the `speech` namespace; choose your prepared keys with `--namespace`,
`--key`, or `--key-id`. Use `sync-and-translate` only when descriptions cover all
selected keys and their current source text. It pushes, waits for translation, and
pulls results without pausing to prepare descriptions. After source or usage changes,
push first and revisit the affected descriptions before using it.

This is required agent guidance; the CLI does not automatically enforce description
coverage. Push new local keys before requesting an exact estimate. If waiting times
out, use the returned job id with `babli job <job_id> --wait`; do not dispatch
`translate` again.

Use `babli job list --json` to find recent translation submissions in the configured
project, newest first. Each job shows its ID, creation time, status, process counts,
and the requested key count and target languages when available. The default page has 20 jobs.
Set `--limit` (1–100) and pass `next_offset` to `--offset` for the next page.

Use `babli job <job_id> --processes --json` to see each batch’s ID, status, and
timestamps. Add `--processes` to `job list` to include those batches under every
job on the page. Both commands also support human-readable output.

With `translate --wait --json`, the submitted job ID is printed immediately to
stderr; stdout remains one final JSON object. `result_counts` counts unique
key/language pairs: `saved` includes `changed`, `unchanged`, `unapplied` (stored
candidates), and `unknown` (legacy results without application evidence).
Unsaved pairs are `pending`, `failed`, or `missing` (finished processes with no
stored result). Identical translations reuse their existing version and remain
billable; an old version timestamp does not mean the result was lost. Do not
retry unchanged results merely to obtain a new version.

`failed_keys` lists one `{ "key_id": "...", "language_code": "es" }` per failed
key/language pair. Its length equals `result_counts.failed`. For a scoped retry,
group these IDs by language and pass each group to `translate --key-ids` with
its matching `--languages` value. Keep the original strategy (including
`--strategy replace` for replacements), source language, and source-approval
settings. Pass the remaining budget to `--max-credits` for each retry.
An empty list means zero failed pairs. Older servers and jobs with
unidentifiable scope may omit the field.

`credits_charged` is the original debit, `credits_refunded` is the cumulative
refund, and `credits_net` is the remaining charge. Waited commands report the
latest observed amounts, including on timeout. Older servers may omit the new
fields; legacy jobs without identifiable scope may omit `result_counts`.

`translate --wait`, `job`, and `sync-and-translate` return `follow_up`. Generation
completion does not mean questions are resolved or linguistic review happened.
Question discovery also runs when generation is skipped. A `pending` result tells
you to resume the existing job; `unavailable` means inspection must be retried.

For every question, check repository evidence and the supplied context. Save
supported answers; ask the user about unknown product facts. Questions marked
`earlier` came from previous jobs and need a relevance check. Do not invent answers
to clear the list. Answering requires `babli login`; project API keys can inspect
questions only.

After saving answers, inspect current wording. Use returned exact-pair actions to
estimate any required regeneration, then pass the remaining authorized budget with
`--max-credits` before spending. Existing unapproved wording requires
`--strategy not-approved`; repeating missing-only sync skips it. Approved text
needs an explicit decision and must never be silently unapproved. Pull again after
corrections. Report unresolved questions and `review_status: not_requested` honestly.

### Choose how to handle unapproved sources

Pushing saves text without approving it. Interactive sync offers **Review sources with AI (recommended)** or **Skip source approval and translate**. A current passing AI review unlocks translation automatically; findings remain visible and unresolved concerns still block both paths.

Agents make the choice explicitly:

When the project has multiple source languages, sync asks interactive users to choose one before paid review. Noninteractive runs require `--primary-language <code>`; a single configured source is selected automatically. The same source is used for review and translation.

```bash
babli sync-and-translate --key 'checkout.*' --review-sources --max-credits 7.00 --json
babli sync-and-translate --key 'checkout.*' --allow-unapproved-sources --max-credits 7.00 --json
```

The cap covers review and translation together. Review submission uses a user login token (`babli login`); project API keys retain their existing inspection-only review access. Without a choice, JSON lists `blocked` keys and `source_approval_choices`, and sync exits 2. `blocked` and `partial` do not mean successful completion. Preview commands report blockers without spending.

`phases.source_review` includes the run ID, charge, and `resume_with` flags. On timeout, rerun the same scoped sync with `--source-review-run <id>` and the original total cap. This inspects the existing run without resubmitting and accounts for its charge. If submission itself is interrupted, reuse the printed `--source-review-request-id` with identical arguments and the same user login. The CLI retrieves the original receipt before estimating or submitting, even if some or all sources have already passed. Review does not automatically apply suggested corrections or bypass concerns.

For a separate source review, use `babli quality check --sources --translation-id <source-translation-id> --estimate --json`, then submit the same selection with `--max-credits` and `--wait`.

### Answer questions from an agent

```bash
babli questions --json
babli questions --job <job-id> --json
babli questions --namespace checkout --languages de,fr --json
babli questions --answers-file answers.json --json --no-interaction
```

JSON listing never prompts. It includes unanswered generation, human, and AI-review questions, with `questionId`, `origin`, `keyId`, `languageId`, `languageCode`, `keyName`, and `question`. Build `answers.json` from those identifiers:

```json
{
  "answers": [{
    "questionId": "<question UUID from questions>",
    "keyId": "<key UUID from questions>",
    "languageId": "<language UUID from questions>",
    "questionText": "<exact question text>",
    "answer": "Use formal address."
  }]
}
```

Answer submission requires a user token from `babli login`; project API keys can list questions but cannot submit answers. A batch of up to 500 answers is validated and saved atomically. Unknown questions, duplicate entries, and blank answers are rejected. Include `questionId` to distinguish questions with identical text. Older answer files without it remain supported when exactly one question matches.

The response contains remaining questions, exact `affected_pairs`, safe `next_actions`, and the legacy `retranslationRequired` hint. Inspect or review the affected wording with the new answers; regenerate only when needed and explicitly authorized. Answering a human or AI-review question records the reply without clearing scores or requesting regeneration. Generation answers clear cached scores; earlier jobs cannot restore those scores without the saved answers in their input. Answers apply only to their key and language.

Generation and saving do not run programmatic syntax or placeholder checks. Use AI review or human review to assess wording and placeholder correctness. Missing source wording, required source approvals, and unresolved blocking concerns still affect translation eligibility.

### Request human review

Use `--source` to choose the source language in projects with multiple sources:

```bash
babli human-review request --key checkout.title --language de --source en --reason "Description updated"
```

### Review translations through your coding agent

After resolving generation questions, estimate and request linguistic review of the exact job or selected existing translations:

```bash
babli quality check --job <translation-job-id> --estimate --json
babli quality check --job <translation-job-id> --max-credits 2.00 --wait --json --no-interaction
babli quality check --namespace checkout --languages de,fr --source en --estimate --json
babli quality show <run-id> --wait --json
```

Review uses Gemini 4 Argon only. `--model gemini-4-argon` remains accepted; other reviewer models are disabled. It checks source meaning, descriptions, instructions, glossary, saved answers, usages, and supported technical constraints. It does not generate missing translations. A current no-issues result is sufficient approval, with human approval as an alternative. The first release supports default-type translations in stored-key projects. Ambiguous source selection requires `--source`.

Each batch costs 1 credit (100 units). Review shares translation's token accounting and two-stage packer: group targets by locale, pack using the standard 8,000-token key-size heuristic, then check the complete prompt and split oversized groups. All message parts, context, and the response schema are counted with 30% headroom. The reviewer performs all six checks but returns only clean-key IDs and detailed findings. Output estimates assume 5% of fresh keys have findings (a planning heuristic, not a measured defect rate); rechecks reserve full finding detail. There is no fixed key-count limit per batch. Each batch must fit the shared 100,000 estimated input tokens and Argon's 32,768-token output allowance. One quarter of that output allowance is reserved for reasoning. Oversized inputs or reports are skipped with a reason. Partially filled batches still cost the full batch price. Estimates include `credit_units_per_batch`, total credits, and `batch_estimates` with target counts, token estimates, reasoning reserves, and limits. Use the estimate for the actual scope; the number of keys alone does not determine the price.

Argon can resume a truncated response once using its native continuation token, within a total 32,768-token allowance. Missing IDs, duplicate IDs, and unfinished output never count as a pass. Historical runs from disabled reviewers or older prompt contracts remain readable, but cannot execute or be retried. Estimate a new Argon review to recheck their translations.

Technical failures are reported before paid linguistic review. Estimate first; `--max-credits` is mandatory for submission. Track the overall translation/review/recheck budget yourself and pass the remaining allowance to each paid command. Preserve the printed request ID and reuse it with identical arguments after an uncertain submission; `show` resumes existing work without another charge.

Inspect each finding against repository evidence. A suggestion is a claim to evaluate. Apply supported corrections, dismiss evidenced false positives with reasons, clarify unknown product meaning, or defer judgments you cannot substantiate. Do not invent product facts, silently unapprove existing wording, or claim that model agreement proves correctness.

Record decisions in a JSON file using identifiers, `inputHash`, and `decisionRevision` from `quality show`:

```json
{
  "decisions": [{
    "requestId": "<new UUID retained for retries>",
    "resultId": "<review result UUID>",
    "expectedRevision": 0,
    "inputHash": "<exact 64-character input hash>",
    "findingIds": ["<finding ID>"],
    "action": "apply",
    "value": "Corrected translation",
    "reason": "The description establishes that this action removes membership.",
    "evidence": ["src/team/removeMember.ts: membership is deleted; the account is retained"]
  }]
}
```

```bash
babli quality decide --file decisions.json --json --no-interaction
babli quality check --recheck <result-id> --estimate --json
babli quality check --recheck <result-id> --max-credits 1.00 --wait --json --no-interaction
```

Use one final replacement per translation even when addressing several findings. `dismiss`, `clarify`, and `defer` require a reason; `clarify` also requires `answer`. Decisions are guarded by input hash and decision revision. A changed version or context requires a recheck. Decision request IDs are scoped to their result. Identical decision request IDs return the original receipt; a different payload with that ID is rejected. Batch decisions return per-target receipts and errors.

Applying wording creates an unapproved version. Dismissal preserves the reviewer's report and records the agent's separate judgment. Review-only clarifications reach explicit rechecks of that result; to inform future independent reviews or generation, deliberately save the fact in appropriate existing context. Rechecks can retain valid wording. Propose one correction/recheck cycle per target by default, then report persistent uncertainty or request a deliberate next step within budget.

Provider execution retries are bounded and successful results are retained. Permanently failed items refund their allocated charge once. `babli quality retry <run-id> --wait --json` permits the original requesting user one additional execution attempt without another debit; refunds already issued remain. A different model or changed inputs requires a new quoted run. Questions/defects in a valid review are billable results.

Final reports must distinguish reviewer outcome (`no_issues_found`, `issues_found`, `needs_context`), agent decisions, stale/unavailable evidence, incomplete execution, unanswered generation questions, and publication approval. Review findings do not change exit code 0; execution failure/timeout or rejected batch decisions return 2. The new web Review tab is read-only and shows reports, findings, decisions, and scoped CLI guidance. Approval requires a current AI pass or human approval. Scores do not grant approval, and pulls include every value.

### Write key descriptions from code context

Export active keys with one language's text and current descriptions:

```bash
babli key export --language en --output keys.json --json --no-interaction
```

The export has `version`, `projectId`, `language`, and `keys`. Each key contains
`keyId`, `key`, `namespace`, `source`, `sourceText`, `sourceVersionId`, and
`description`. `source` is the file-placement value used by `{{source}}` paths.
It is distinct from `sourceText`, which is the source-language translation.
Missing source translations have null text/version fields and need source text
before drafting. Export reads pages of up to 500 keys, without loading other
languages. Pages are read separately; export again if keys change during the run.

Agents must inspect local code usages and prepare descriptions for new or changed
keys before translating them. Existing accurate descriptions can be retained.
Write missing or outdated descriptions in a descriptions file:

```json
{
  "version": 1,
  "projectId": "<project UUID from export>",
  "language": "en",
  "items": [
    {
      "keyId": "<key UUID from export>",
      "expectedDescription": null,
      "expectedSourceVersionId": "<source version UUID from export>",
      "description": "Button that submits the booking and opens the payment step.",
      "status": "drafted"
    },
    {
      "keyId": "<another key UUID from export>",
      "status": "unresolved",
      "reason": "No reliable usage context found."
    }
  ]
}
```

Copy both expected values exactly from the export. Keep existing descriptions
unless deliberately revising them. Describe where the text appears, what it
means, and any placeholders or wording constraints. Skip keys whose meaning is
unclear; absence of collected usages does not establish that a key is unused.
Code excerpts, evidence paths, and other drafting metadata stay local.

```bash
babli key update --file descriptions.json --dry-run --json --no-interaction
babli key update --file descriptions.json --json --no-interaction
```

The CLI validates the complete file and project before sending changes, skips
unresolved entries, and sends descriptions in batches of at most 100. Each batch
is atomic: a changed source version or unexpected description rejects that whole
batch. Earlier successful batches remain saved. Dry-run checks current state
without reserving it; applying checks again.

On failure, the command exits with code 2 and reports completed batches and the
error. After resolving conflicts, rerun the file: descriptions already set to the
requested value are unchanged, provided their source version still matches.
Saving descriptions does not start translation jobs or upload local code usages.

These commands require the key-context export and description-batch API routes.
Deploy the updated Babli server before releasing the CLI version that includes
them. Existing single-key commands continue to work.

### Rename keys in bulk

Build an explicit manifest from the export. One manifest contains 1–1,000 keys
for the configured project. The command updates the existing key records, so
translations, approvals, history, and descriptions stay attached to the same IDs.

```bash
babli key rename --file renames.json --dry-run --json --no-interaction
babli key rename --file renames.json --json --no-interaction
```

`--file -` reads the same JSON from stdin. `--file` cannot be combined with
`--key`, `--key-id`, `--namespace`, or `--to`. Single-key rename still uses
`--to`.

```json
{
  "version": 1,
  "projectId": "<project UUID from export>",
  "items": [
    {
      "keyId": "<key UUID from export>",
      "expectedKey": "vouchers.title",
      "expectedNamespace": "",
      "expectedSource": "datatable/vouchers",
      "to": "commerce.vouchers.title",
      "toNamespace": "",
      "toSource": "commerce/vouchers"
    }
  ]
}
```

Copy export `key` to `expectedKey`, `namespace` to `expectedNamespace`, and
`source` to `expectedSource`. Leave `description`, `sourceText`, and
`sourceVersionId` off the manifest. `to` is required. Omit `toNamespace` or
`toSource` to preserve that field; set either to `""` to clear it. Unknown
fields are rejected as `invalid_rename_file`. Values are stored exactly,
without trimming.

The operation is atomic. Duplicate IDs, blank names, archived keys, stale
expected state, and a final namespace/key pair already used by another key —
including an archived key — reject the whole manifest. Names can swap or form
chains such as `a → b`, `b → c`. Uniqueness is project, namespace, and key.
Source chooses the file and does not create a second identity.

A retry is `unchanged` only when the key already has the complete requested
name, namespace, and source. Dry-run does not reserve those names. If the
network fails after apply starts, the outcome is unconfirmed; rerun the same
manifest. Validation and application errors exit 2.

With `--json`, success and failure are separate documents. Success `status` is
`dry_run` or `renamed`. A completed retry shows `counts.unchanged` and
`items[].status` of `unchanged`; the top-level status stays `renamed` or
`dry_run`. Each item uses `key_id` and `from` / `to` objects with `key`,
`namespace`, and `source`. `file_changes` is taken from the manifest before the
request, and each `key_id` there is lowercase. On a retry, `items[].from` is
the state already stored, while `file_changes[].from` still lists the paths
from that manifest.

```json
{
  "version": 1,
  "command": "key_rename",
  "status": "renamed",
  "project_id": "<project UUID>",
  "dry_run": false,
  "counts": { "total": 1, "renamed": 1, "would_rename": 0, "unchanged": 0 },
  "items": [
    {
      "index": 0,
      "key_id": "<key UUID>",
      "status": "renamed",
      "from": {
        "key": "vouchers.title",
        "namespace": "",
        "source": "datatable/vouchers"
      },
      "to": {
        "key": "commerce.vouchers.title",
        "namespace": "",
        "source": "commerce/vouchers"
      }
    }
  ],
  "file_changes": [
    {
      "index": 0,
      "key_id": "<key UUID>",
      "from": ["<paths for the expected placement>"],
      "to": ["<paths for the requested placement>"]
    }
  ]
}
```

A failure uses the error envelope. Conflicts are at `error.details.conflicts`.

```json
{
  "version": 1,
  "status": "error",
  "error": {
    "message": "Conflict",
    "code": "rename_conflict",
    "http_status": 409,
    "details": { "conflicts": [] }
  }
}
```

The command changes remote records. Follow one order: push, rename, pull. Push
first so every local key and translation is on the server; the command refuses
to run while `babli status` reports unpushed changes, unless you pass
`--allow-unpushed`. Update application references from the same manifest, apply
the remote rename, then pull. Do not push between those steps: sync matches keys
by namespace and name, so a push would recreate the old names as new records.
Pull writes the new names and source placements, removes the old names as
local-only keys, and deletes a source or namespace file when every key in that
file moved. Full pulls also remove never-pushed local keys, including keys in
files with no remaining server keys. Push local content you want to retain
before pulling, or use `pull --keep-local-only`.

Manifest renames preview the resulting standard-file output before changing
the server. They reject parent/child key collisions in nested output (such as
`title` and `title.short`) and destination paths differing only by case or
Unicode normalization. The path restriction applies on all platforms.

Custom transforms are not covered by this output validation or old-key
cleanup. A pull through a transform can retain the old names after a rename.
Update the transformed content manually to remove those names, then check
`babli status` before pushing.

## Install

```bash
npm install -g babli
```

## Workspace development

Start local dev (links globally + watches for changes):

```bash
pnpm cli:watch-and-link
```

`babli --version` should show a `-dev` suffix while you are using the local watch build, plus the repo root folder name so you can tell which worktree is linked.

When done, restore the published npm version:

```bash
pnpm cli:unlink
```

If you only need a one-time local install snapshot, use:

```bash
pnpm cli:install-local
```

## Release

The canonical release process is the **`/release` skill** (see `.claude/skills/release/`).
It curates the `CHANGELOG.md`, bumps the version, promotes `develop` → `main`, pushes the
`cli-v*` tag (which triggers the npm publish below), and syncs the public mirror at
[`babli-ai/babli-cli`](https://github.com/babli-ai/babli-cli). Releases are maintainers-only.

If you need to release manually, the underlying steps are:

1. Bump `apps/cli/package.json` version and add a `CHANGELOG.md` entry.
2. Land it on `main`.
3. Create and push a tag that matches the CLI version:

```bash
git tag cli-v0.5.1
git push origin cli-v0.5.1
```

The publish workflow:

- only runs for `cli-v*` tags
- verifies the tag matches `apps/cli/package.json`
- runs CLI and shared-package checks
- publishes `apps/cli` to npm from CI

Before this works, configure npm trusted publishing for the `babli` package to trust:

- repository: this repo
- workflow file: `publish-cli.yml`
- environment: `npm-publish`

If the version is a prerelease such as `0.1.0-beta.1`, CI publishes it under the matching npm dist-tag such as `beta`.

## Use in CI

- set `BABLI_API_KEY` env variable (find it in your project settings)
- run `babli sync-and-translate --json --no-interaction` to safely push, wait, and pull

## Manage metadata and glossaries

```bash
babli organization list
babli organization get --organization ORG_ID
babli organization update --organization ORG_ID --name "Acme"
babli organization update --organization ORG_ID --instructions-file ./company-instructions.md
babli project get --project PROJECT_ID --include-inherited
babli project update --project PROJECT_ID --name "Customer portal"
babli project update --description-file ./project-description.md --instructions-file ./project-instructions.md

babli glossary list --include-inherited
babli glossary list --organization ORG_ID
babli glossary upsert --term "Workspace" --source-language en --translation cs="Pracovní prostor"
babli glossary upsert --organization ORG_ID --term "Babli" --source-language en --description "Do not translate."
babli glossary update TERM_ID --translation de="Arbeitsbereich"
babli glossary update TERM_ID --remove-translation de
babli glossary remove TERM_ID
babli glossary move-to-organization TERM_ID
babli glossary export --output ./glossary.json
babli glossary import --file ./glossary.json --dry-run
babli glossary import --file ./glossary.json
```

Project commands default to `babli.json`; `--project` selects another project. Glossary commands accept either `--project` or `--organization`, and explicit selectors work without a config. Organization commands require a user token from `babli login`; project API keys can manage only their project. Organization editors can edit company instructions and glossary terms; renaming requires owner permissions.

Metadata updates preserve omitted fields. Text fields also accept `--instructions-file` or `--description-file`, with `-` for stdin. An empty string clears instructions or descriptions. Organizations have a name and instructions; projects also have a description. `project get --include-inherited` shows company instructions alongside project instructions.

Glossary upserts merge supplied target languages and preserve omitted notes and languages. Use `update --remove-translation` to delete a translation, or `--description ""` to clear a note. Project terms override company translations for the same term, source language, and target language. `list --include-inherited` labels each term's owning scope. Moving a project term to its organization requires organization management permissions and fails on a duplicate term/source pair.

Exports contain owned terms only, using `{ "version": 1, "terms": [{ "term": "Workspace", "sourceLanguageCode": "en", "description": null, "translations": { "cs": "Pracovní prostor" } }] }`. Imports validate the whole file and merge atomically, preserving unrelated terms and omitted translations. `--dry-run` also checks write permissions. All commands support `--json` and `--no-interaction`.

## Create a project from the CLI

Create a new Babli.ai project without leaving the terminal:

```bash
babli project create --name "My App" --organization <organizationId>
```

Then add the returned `projectId` to your `babli.json` (see Manual Setup below).

## Manual Setup

1. Create a `babli.json` or `babli.yaml` file in the root of your project
2. Create an empty project in [babli.ai](https://www.babli.ai/app) and get your projectId
3. Add your projectId and translation file path pattern
   ```json
   {
     "projectId": "<your projectId>",
     "translationFiles": [{ "path": "src/translations/{{lang}}.json" }]
   }
   ```
4. Then you can push your keys from your project `babli push`

### Empty translation placeholders

If local translation files represent untranslated values with a sentinel, set
`emptyValueString` so Babli synchronizes that value as an empty placeholder:

```json
{
  "projectId": "<your projectId>",
  "translationFiles": [{ "path": "src/translations/{{lang}}.json" }],
  "emptyValueString": ""
}
```

The empty string is supported, as are non-empty sentinels such as
`"NOT_TRANSLATED"`. This setting applies to local file values; approved
non-empty server translations are never overwritten automatically.

### Use your own agent for translation and review

Push source changes and prepare key descriptions first. Then export the same context Babli prepares for hosted models:

```bash
babli agent prepare translation --source en --languages cs,de --output .babli/work/translation
# Ask your agent to follow .babli/work/translation/instructions.md.
babli agent validate .babli/work/translation
babli agent import .babli/work/translation
babli agent prepare review --source en --languages cs,de --output .babli/work/review
# Ask fresh review workers to follow .babli/work/review/instructions.md.
babli agent validate .babli/work/review
babli agent import .babli/work/review
```

Use repeatable `--key-id` to scope preparation. Translation defaults to missing values. Use `--replace-existing` to request replacements and `--allow-unapproved-sources` to translate before source approval. Review defaults to items with missing or stale approvals. Pass `--include-approved` to review approved items again.

For source-wording review, use `--source-wording --source en` or name the source languages with `--source-wording --languages en,cs`. Use `--recheck <result-id>` to carry forward a prior review's findings, concern identities, and clarifications. Agent batches contain up to 60 items by default. Override the limit with `--batch-size <n>` (1–200).

`prepare` prints a request UUID before submission. Reuse `--request-id` after an uncertain response, or use `babli agent download <run-id> --output <directory>` to resume export. Matching files are preserved; different package content is rejected. `babli agent status <directory>` fetches server receipts and batch freshness. All commands support `--json --no-interaction`.

Workers write one result envelope per batch with the supplied identities, input hash, provenance, and output schema. Report the actual worker's observable model/tool/reasoning settings; unknown settings must remain unknown. Coordinators can pass known worker defaults with `--tool`, `--tool-version`, `--provider`, `--model`, `--model-alias`, `--reasoning-effort`, `--thinking-mode`, `--thinking-budget`, or `--metadata <path>` (per-batch JSON overrides); CLI defaults backfill only `unknown` fields as `cli_reported` and never overwrite explicit `agent_reported` worker fields. The CLI version is recorded automatically. Client-reported settings are attribution, not verified provider claims. Never include credentials or private reasoning traces.

Example `--metadata` JSON file (all fields optional, camelCase):

```json
{
  "defaults": {
    "tool": "claude-code",
    "provider": "anthropic",
    "model": "claude-sonnet-4-6",
    "reasoningEffort": "high"
  },
  "batches": {
    "<batch-uuid>": {
      "model": "claude-opus-4-6",
      "thinkingBudget": 8192
    }
  }
}
```

Validation checks shape and exact coverage locally; imports additionally validate evidence, current versions and context on the server. Valid current external passes grant AI approval without a separate approval action. Translation receipts distinguish `applied` entries from retained `candidates` (and report format warnings); translation imports alone do not approve wording. Stale reviews require fresh preparation. Exact imports are idempotent; changed output or provenance conflicts. Missing, invalid, stale, or conflicted batches are isolated per batch and reported with exit code 2 while valid batches still import. Hosted inference credits are not charged for external execution; your agent's usage limits apply.
