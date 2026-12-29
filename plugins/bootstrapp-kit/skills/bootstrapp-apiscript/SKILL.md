---
name: bootstrapp-apiscript
description: Write and check ApiScripts, the small TypeScript dialect that implements BootstrApp actions, shared scripts and class event scripts (run when an object is created or updated) - the grammar, the execution model (input global, return value), the per-app function surface from platform.d.ts (filterX, createX, updateXById, updateManyX, updateOneX, shared scripts, other actions), reusable code in shared scripts, atomic multi-write scripts with @system.mongodb transactions, and whether a script runs elevated or with the caller's access. Use whenever writing, reviewing, fixing or porting server logic into a BootstrApp action script.
license: Proprietary. Copyright (c) 2026 Crochik Software Solutions, LLC. Use requires agreement to its license terms and its prior written authorization; see LICENSE.
---

# Writing ApiScripts

An ApiScript is the body of one action, a shared script (reusable code
the app's other scripts call as a function), or a class event script (run
after an object of a class is created or updated). It runs on the server
with the action's request body (the caller's argument, or the event's run
context) in a global named `input`, may call only the functions declared in
the app's platform definitions, and returns the action's output (or the
function's result).

## Ground truth, in order

1. **The app's `bootstrapp/generated/platform.d.ts`**: every module, type and
   function the script may use, generated from the app's registered classes,
   actions and shared scripts. Regenerate it (`generate_platform_definitions`,
   save the URL's content to that path) whenever those changed since it was
   saved, or if it is missing. Grep it; don't read it whole. It follows the
   app's default profile (scripts with the caller's access). For a script that
   runs elevated to the account (`elevated: true`, or a class event script
   with no profile), or as a profile, generate it with `runAs: "account"` or
   `runAs: "<profile>"` to `bootstrapp/generated/platform.<account|profile>.d.ts`:
   saving checks those scripts with that access, not the default profile's.
2. **The server's rule book**: `bootstrapp://reference/api-script.md`, and
   the grammar `api-script.g4`. It is the only copy of the language rules
   and of how shared scripts, action calls, transactions, elevated scripts,
   class event scripts, users, organizations, files and HTTP calls behave. **Read it
   before writing a script**, and the section for any of those you use.
3. **The server's `platform-notes.md`**, "Script runtime" and "Filtering and
   reading data".

If a script needs something the `.d.ts` doesn't declare (email, for example),
say so and stop on that part. Never invent a module or function.

## Shape of every script

```ts
import * as app from "app.expense_tracker";
import * as actions from "app.expense_tracker.actions";

function execute(input: ApproveExpenseInput): ApproveExpenseOutput {
  const found = app.filterExpense(
    [{ field: "_id", operator: "Eq", value: input.id }],
    ["_id", "status"]
  );
  if (found.length == 0) {
    throw { code: "NOT_FOUND", message: "Expense not found" };
  }
  if (found[0].status != "submitted") {
    throw { code: "INVALID_STATE", message: "Only submitted expenses can be approved" };
  }
  app.updateExpenseById(input.id, { status: "approved" });
  return { approved: true, expenseId: input.id };
}

return execute(input);
```

The mistakes that matter most (the rule book has the rest):

- `execute` is not called for you: **end with `return execute(input);`**.
- An action's `input` is the same however it runs (API, flow,
  `actions.<name>()`, `invoke_action`): the request's fields at the top,
  plus `input.Object` (the record an instance action runs on) and
  `input.Event`. The record's id is `input.Event.TargetId`, always set.
  `input.id` exists only when the action's input class declares `id` and
  the caller sends it (never a run id), so a script on an action with no
  input class (a form, or a flow step) reads the record from `input.Object`
  / `input.Event.TargetId`, never `input.id`. Ids and dates are strings. Write one script for every path, and don't
  name request fields `Object`, `Event`, `Objects`, `InitialObject` or
  `InitialEvent` (the rule book's "An action's input").
- Import every namespace you use; bare type names resolve only through
  imports. Platform modules are `@system.<name>`, plugins
  `@plugin.<name>`, and class modules are named after their namespace
  (`app.shop`; `@objects` for classes without one, and
  `@objects.app.shop` works as another name for `app.shop`).
- `filterX` conditions and `orderBy` use indexed fields only, and `fields`
  names everything you read. Conditions are ANDed; for an either/or use a
  group, `{ operator: "Or", conditions: [...] }` (`"And"` to nest one
  inside an `Or`), with no `#text` or related-object fields inside it.
  `updateManyX`'s and `updateOneX`'s filters take groups too.
- `updateXById` is a patch: send only the changed fields.
- The same change to every record matching a filter (archive all open
  tasks of a project, `Inc` a counter, `AddToSet` a tag) is one
  `updateManyX(filter, operations, max?)` call, not a loop of `updateXById`.
  It isn't paged: every match changes, not the first 100 (that's
  `filterX`'s default `top`; pass a larger `top` or page with `skip`). It updates only what the caller's constraints
  allow and fails whole (nothing written) on a field it can't change or
  over `max` matches (1000 by default; pass more when the set can be
  bigger). Rule book, "Update many".
- When one record's new value depends on its stored one (`Inc` a counter,
  `AddToSet` a tag) or the script needs the record after the write, use
  `updateOneX(filter, operations, options?)`: `updateManyX` for one record
  (filter on `_id` or a unique field; when several match only the first
  changes, `options.orderBy`/`reverseOrder` pick which, e.g. a job queue;
  `options.returnBefore` returns the record as it was),
  one atomic find-and-update, and it returns the updated record (`null`
  when nothing matches, so an extra condition on the current status works
  as a compare-and-set). Not a `filterX` + `updateXById` pair. Rule book,
  "Update one".
- A transaction still open when the script ends is aborted: commit before
  returning.
- Arrow functions work (`x => x * 2`, `(a, b) => { … }`, closures), and so
  do the array methods that take one: `forEach`, `map`, `filter`, `find`,
  `findIndex`, `some`, `every`, `flatMap`, `reduce`, `sort` (plus their
  `findLast*` forms). Their parameters and results are typed from the
  array, so `orders.map(o => o.total)` is a `number[]`.
- Strings have `length` but no methods: the usual ones are functions of
  `@system.string` that take the string first
  (`import * as str from "@system.string";`, then `str.trim(s)`,
  `str.toLowerCase(s)`, `str.startsWith(s, "x")`, `str.substring(s, 0, 3)`,
  `str.split(s, ",")`, `str.padStart(s, 6, "0")`, …). Don't name the alias
  `string`. Regular expressions are string patterns with doubled
  backslashes (`str.test(s, "^INV-\\d+$", "i")`, `str.match`,
  `str.matchAll`, `str.replaceRegex`, `str.splitRegex`), each match capped
  at 100 ms. The list is in `api-script.md`, "Strings and property names".
- No `try`/`catch`, no `async`/`await`, `++`, `===`, `?.` or template
  literals. `switch` (with fallthrough), `for…of`, `break` and `continue`
  work as in TypeScript.
- Numbers are decimals in scripts, like `number` fields (`0.1 + 0.2` is
  exactly `0.3`). `@system.math` rounds and totals them
  (`import * as math from "@system.math";`, then `math.round(x, 2)` (ties
  away from zero), `math.floor(x, 2)`, `math.toFixed(x, 2)`, `math.sum(xs)`,
  `math.split(total, 3)`, `math.min(a, b)`, …). There is no global `Math`.
  See `api-script.md`, "Numbers".
- `@system.json` is JavaScript's `JSON` (`import * as json from "@system.json";`):
  `json.stringify(x, null, 2)`, `json.parse(s)` (invalid JSON fails the run)
  and `json.tryParse(s)` (`null` instead; there is no `try`/`catch`). There is
  no global `JSON`. `@system.console`'s `log`/`error`/`critical` take one
  string and go to the server log only, never to `invoke_action`'s result:
  log an object as `console.log("order " + json.stringify(order))`. See
  `api-script.md`, "JSON and logging".
- Dates are ISO 8601 strings; `@system.date` adds, compares, diffs,
  formats and converts them (`date.addDays(d, 7)`, `date.isBefore(a, b)`).
  See `api-script.md`, "Dates".

## Where scripts live

| Kind | File | Pushed with |
|---|---|---|
| Action script | `bootstrapp/scripts/<actionName>.ts` | `replace_action_script`, with `elevated` from the action manifest |
| Shared script | `bootstrapp/shared/<name>.ts` + `<name>.json` (`scriptName`, `description`, optional `inputObjectType`, `outputObjectType`, `profiles`) | `replace_script`, before the scripts that call it |
| Class event script | `bootstrapp/events/<fullObjectType>.<created\|updated>.<scriptName>.ts` | `replace_class_event_script` |

Pushing any of them (or deleting one, or setting its network policy) also
takes your record access to the scripts class `openapi.AppScript`: Create
for a new script, Update for an existing one, Delete to remove one, within
that class's constraints (see the `bootstrapp-access` skill, "Script
access"). A refusal there is the account's setting: tell the user, don't
work around it.

Formats: the `bootstrapp` skill's `references/manifests.md`. Shared
scripts' payload classes follow the action ones: embedded classes in
`app.<app>.actions` named `<ScriptName>Input` / `<ScriptName>Output`, or a
domain class when it returns records.

## Choosing the tool for reused or follow-up logic

- **Logic two scripts need** goes in a shared script both call, never
  copied and never in an action registered only so scripts can call it.
- **Call another action** only when that action itself must run (its
  access check, its input validation, its own `elevated` setting), for
  example one checked step the caller's profile can't do freely.
- **Work that must follow every create or update** of a class, whichever
  client made it, is a class event script, one per behavior. It runs after
  the write with access to all of the app's data (or a profile's, with
  `runAsProfile`), so it can't reject the write; validation a client must not skip stays in an action.
- **Writes that must happen together** go in one `@system.mongodb`
  transaction; to include a shared script's writes, pass it the transaction
  (rule book, "Shared scripts").

## Elevated or the caller's access

A script always runs with the caller's access. The action manifest can
grant it more: `"elevated": true` (the account's) or `"runAsProfile"` (a
profile's, below; never with `elevated: true`); `"elevated": false` grants
nothing. The grant is used only by the calls the script wraps in
`session.elevated(() => …)` (`import * as session from "@system.session";`),
which returns what its function returns:

```typescript
const mine = app.filterOrder([...]);                          // the caller's access
const total = session.elevated(() => app.filterOrder([...]).length); // the grant
```

Keep everything else, above all the reads that decide what the caller may
do, outside it. A script calling `session.elevated` without a grant is
rejected on save, and `bootstrapp-state.mjs check` flags it (and warns
about a grant the script never uses). The save type checks the whole
script with the grant's access, so a call outside `session.elevated` that
only the grant allows saves fine and fails at run time. Shared scripts
called inside it run elevated throughout; class event scripts are
elevated throughout and don't need it. Decide the grant for each action;
don't copy it.

Pick `false` (the caller's access) unless the action needs what the
caller's profile doesn't give: a total, count or uniqueness check over
records the caller can't see; a write to a class or field the caller may
only read (a balance, a status only the action sets); a controlled change
to someone else's record (accepting an invite). A permission error a
profile should allow is fixed with access (the `bootstrapp-access` skill),
never by elevating.

Code inside `session.elevated` is the only guard on what it touches: filter by
`@system.session` (`getUserId()`, `getOrganizationId()`) wherever the
profile has a constraint, check the record before changing it wherever it
has an update or delete constraint, return only what the caller may see, and say in
the action's `actionDescription` what it checks. Elevated also reaches
every record of classes shared from other apps. Rule book: "Elevated
scripts".

`@system.session.getClaim(name)` reads any claim of the caller's token
(`getClaimValues`, `getClaimNames` too), such as the app's calculated
claims from `auth.json`; it is the caller's in elevated scripts and `null`
in class event scripts. Use only claims the token is known to carry. Rule
book: "Reading the caller's claims".

Prefer running as a profile to `elevated` (which runs as the account): add
`"runAsProfile": "<Profile>"` instead of `elevated` to the action manifest (or
`events/<name>.json` for a class event script) and the code inside
`session.elevated` runs with that profile's access, still as the caller: its constraints (written with
`{{context "UserId"}}`, `{{context "OrganizationId"}}` as for any profile)
resolve to the caller's user and organization, and `@system.session` is the
caller. So a run-as profile with `organizationId Eq {{context
"OrganizationId"}}` keeps each caller to their own organization's records
without the script checking it.
Make the profile for the step with just the access it needs
(`profiles/<Profile>.json` plus `access/<Profile>/`, the
`bootstrapp-access` skill) and give it to no user, so a bug in the script
can't reach beyond it. It can call only the actions and shared scripts
that profile may run. Rule book: "Running as a profile".

## Files

Scripts never carry file contents: an action calls `@system.files`
`create(...)` and returns the presigned `uploadUrl` the client `PUT`s to
(rule book, "Uploading files" and "Downloading files"). Keep the bucket and
path in the script, never from `input`; set up the bucket and folder with
the MCP tools (`get_buckets`, `create_folder`, `replace_folder_access`) and
never ask for bucket keys. Store the file id on the domain object
(`receiptFileId`). The client side is in the `bootstrapp-client` skill.

While building, a file the developer has on their computer (seed data, a
template) goes into a folder with `add_file` when that tool is in your
tool list (the client supports MCP file uploads); otherwise use the
designer. That's for the developer only: the app's users upload through
the app as above.

## HTTP calls

A script calls another service with `@system.http.fetch(url, init?)`,
shaped like `fetch` but returning the finished response with the body in
`res.text` and `res.json` (rule book, "Calling HTTP APIs"). Check
`res.ok`; error statuses don't throw. A run can only call what the
network policy of the script that started it allows, and that policy
binds the whole run: a shared script or a called action uses its
caller's. Write `network/<name>.json` with the hosts, schemes and
methods needed, and list the actions and class event scripts that start
those runs (manifest formats in the `bootstrapp` skill). Allow only the
hosts and methods the run uses. A policy allows nothing until someone
activates it outside the MCP server, so tell the user it needs approval. API keys never come from `input` or the script source:
keep them in a record only elevated scripts read, and call the API from
an elevated action that checks the caller. Prefer the client calling a
public API itself when nothing secret or server-side is involved.

## Integrations

`@system.integration` stores credentials for one of the account's
integrations on the user running the script (`"user"`) or their
organization (`"organization"`, changed only by a manager or an elevated
script) (rule book, "Integrations"). Providers are platform wide (the
same `id` in every account) or the account's own (`add_integration_provider`),
and the account adds the ones it uses first with `add_integration`. Calls take the `id` or the name, so name it in the
script, never take it from `input`: `integration.set("twilio", ...)`. `values`
integrations take `set(id, level, values)` (a list field takes an array of strings); OAuth ones (`oauth2`, `oidc`)
take `connect(id, level, { scopes?, offline?, returnUrl? })`, which returns
a `url` the client sends the browser to within 10 minutes (`returnUrl`
must be on one of the app client's origins). `get` and `list` say only
whether each secret is set, so a script can't read a credential back.
Plugins use them (below: `@plugin.github`, integration plugins); a
script calling the service with `@system.http` itself still needs its
key per "HTTP calls" above.

## Optional plugins

Besides the `system.*` modules, the platform provides optional plugins:
modules under `@plugin.<name>` an app adds when it needs them (rule
book, "Optional plugins"). Look for one with `get_plugins` (pass a
`query`) before writing an integration by hand, and read its functions
with `get_plugin` (`declarations`, `settings`, `hosts`, `setup`). To use
one, write `plugins/<name>.json` (`{ "name": "<name>", "settings": { ... } }`,
settings only when the plugin has them, never secrets), apply it
(`add_plugin`), regenerate `generated/platform.d.ts`, then import it:
`import * as github from "@plugin.github";`. A script can import only
plugins its app added; the server refuses to save it otherwise.

`add_plugin` (and `get_plugin` once added) returns the plugin's `setup`
instructions and `pending`, what is still missing before it works for
the app: an integration to create or connect, a setting, a network
policy rule. Work through `pending` with the developer until it is
empty; connecting credentials happens in the browser or through
`set_account_integration`, never by pasting secrets into manifests.
A plugin that calls an API makes script HTTP calls: the network policy
of the scripts that use it (`network/<name>.json`) must allow its
`hosts`, and someone activates the policy outside MCP.

Plugins with `source: "integration"` in `get_plugins` are defined from
an API's operations rather than written in code, by the platform owner
(`@plugin.<name>`) or by an account admin for the account's own apps
(name `api.<name>`, so `plugins/api.<name>.json` and
`import * as acme from "@api.acme"`); an app adds and imports them the
same way. Every function takes `(params, body)`: `params` holds the
operation's path, query and header parameters by name, `body` the JSON
body (only for operations that take one), both typed in
`platform.d.ts`. It returns the response's JSON and throws on a non-2xx
status, which ends the run, so check inputs first when you need your
own error (rule book, "Integration plugins"). Their `setup` usually
asks to add and connect the plugin's integration and to allow its host
in the network policy. An account's own plugins only use the account's
own providers.

Code plugins today: `sample` (an example with no side effects),
`o365.email`, `google.push`, `llm` (below), `google.places` (no script
functions: it only puts address autocomplete in the app's spec, see
`bootstrapp-client`) and `github`
(GitHub REST API with a token from the account's `github` integration,
always that provider, so it has no settings;
rule book, "@plugin.github"). With nobody connected, `github` calls go
out as the integration's GitHub App (the bot) once the developer pastes
the app's private key in the designer (`integration.github.Setup`). A
connection wins unless the script calls `github.asApp()`, which sends
the rest of the run as the bot (`asApp(false)` goes back, and it returns
the previous value). The bot can't call `github.user()`. In
GitHub's JSON, `number` is a keyword in scripts: read it as
`issue["number"]`.

`o365.email` and `google.push` are service plugins: each call runs an
action of another BootstrApp service and waits for it (30 s at most), so
nothing leaves the script's host and they need no network policy. Each
call counts as one of the run's action calls, is recorded in the run's
flow run, and throws on a failure. Text goes out as given: `{{...}}` is
not a template there, so build the text in the script.

- `@plugin.o365.email` (`plugins/o365.email.json`): `sendEmail(email)`
  and `saveDraft(email)` send, or save as a draft, from a Microsoft 365
  mailbox through the O365Mail service's `SendEmailO365` action, and
  return `{ status, id, webLink, runId }` (`status` is `sent`, `draft`,
  or `skipped` when the lead is inactive or opted out; `webLink` opens a
  draft in Outlook on the web). `to` is an address or `lead`, `assignedEntity`,
  `entity`, `account` read from `objectType`/`objectId`. The mailbox
  defaults to the user the script runs for, so a script with no caller
  (a class event script) passes `assignedEntity` or an address. It needs
  the tenant's consent (an account admin, once) or, with
  `credentials: "user"`, the mailbox user's own Microsoft connection;
  `pending` says which is missing.
- `@plugin.google.push` (`plugins/google.push.json`): `registerToken(token,
  clientId?)` / `unregisterToken(token)` register the device token of the
  user the script runs for (a script without a signed-in user can't; the
  app itself registers with the `RegisterPushToken` operation the plugin
  puts in its spec, see `bootstrapp-client`, so don't write an action just
  for that), and
  `sendToUser(userId, n)`, `sendToUserClient(userId, clientId, n)`,
  `sendToToken(token, n)` send a push notification (Firebase) and record
  it for the user, `n = { title, body, url, action, category, data,
  objectType, objectId, firebaseApp, silent, channel, sound, badge,
  timeToLive }`. They return `{ status: "sent" | "notSent", notificationId,
  successCount, failureCount, runId }`; an unknown token, inactive user or
  missing title and body throws. `silent: true` sends data only: nothing is
  shown or recorded (no `notificationId`), title and body are optional and
  go in the data, and `channel`, `sound` and `badge` are refused.
  `channel` (an Android channel the app created), `sound` (`default` or a
  bundled file), `badge` (iOS) and `timeToLive` (seconds, 0 = now or never)
  tune a shown one. Any script of the account can notify any active user of
  the account.
  Devices go through the platform's Firebase apps unless the account's
  apps use their own Firebase project: then the account adds the
  `firebase` integration (`add_integration firebase`,
  `set_account_integration` with `projectId` and `clientIds`, the app
  clients whose devices use it, none = every device), and the developer
  types `serviceAccountJson` in the designer (`integration.firebase.Connection`),
  never in chat. The app's side (Firebase project, token registration on
  sign-in, sign-out, message handlers) is in `bootstrapp-client`'s
  `references/push-notifications.md`.

### LLMs (`@plugin.llm`)

`plugins/llm.json` (settings, all optional: `defaultProvider`,
`defaultModel`, `allowedModels` like `"claude-*,gpt-5"`,
`maxOutputTokens`) gives scripts OpenAI, Anthropic and Gemini with the
account's own keys; there is no platform key. Setup (`pending` says
what is missing): `add_integration` for each provider used
(`anthropic`, `openai`, `gemini`), a key (account wide:
`set_account_integration`, then the developer types `apiKey` in the
designer, never in chat; users or organization managers can set their
own with `@system.integration.set`, the most specific wins), and the
network policy of every script that calls it allowing the provider's
host (`api.anthropic.com`, `api.openai.com`,
`generativelanguage.googleapis.com`). Calls take seconds: give the
action a `timeoutSeconds` (60 s by default).

- `llm.complete({ prompt | messages, system, provider, model,
  maxOutputTokens, effort, schema })` → `{ text, json, usage, ... }`
  (`json` is the parsed answer when you pass a JSON `schema`).
- `llm.classify(input, labels, { instructions, multiple, includeReason })`
  → `{ label, labels, reason }`; the label is always one of `labels`.
- `llm.extract(input, "app.<app>.Lead")` → an object of that class's
  plain fields (no ids or references), ready for its `create`.
- `llm.request(provider, method, path, body?)` → `{ ok, status, json,
  text }` for any other endpoint (embeddings, token counts); not metered.

Chats the user sees as they are written stream to the app, not to the
script: the script calls `llm.startChat({ assistant | system, values,
name })` and returns `chat.id`; the app streams each turn from the
spec's `StreamLlmChatTurn` (`bootstrapp-client`, "LLM chats"). A chat
is an `ai.Chat` the calling user owns: only they can read it or take
turns, whatever their profile, so start it from an action the user
calls (not a class event script). `llm.nextMessage(chatId, text)` takes
a turn in the script instead, `getChat` / `updateChat` read and rename
it. Reusable prompts are assistants (`assistants/<name>.json`). Each
call is recorded as LLM usage for the account.

Read the exact types with `get_plugin` (`declarations`) or in
`platform.d.ts` once added.

## Workflow

1. Read the action manifest, its input/output class manifests, and the
   classes it touches (property names, `indexedFields`).
2. Make sure `generated/platform.d.ts` is current, then grep it for the
   functions you need (`grep -n "function filterExpense" ...`).
3. Write the script file (only the script; no Markdown). Logic another
   script already has, or that a second one will need, goes in a shared
   script.
4. Run the checker from this skill's folder:
   `node <this skill's folder>/scripts/check-apiscript.mjs <file>`.
   It flags syntax outside the published grammar, imports and functions not
   in `platform.d.ts`, a missing `return execute(input);`, and a
   transaction that is never committed. It is a lint, not the real type
   checker; fix what it reports, then reason through the rest.
5. Push it as `bootstrapp-state.mjs plan` lists it (shared scripts first).
   The server type-checks against the real classes and modules and returns
   errors with line and column instead of saving a broken script; fix and
   push again. Record it (`record script <actionName>`, `record
   shared-script <name>`, `record event-script <file name without .ts>`).
6. Run an action once with `invoke_action` (real writes; pick input that is
   safe to create; an instance action needs the record's `id` in the input,
   and its script gets the record as `input.Object`; `profileName` runs it with a restricted profile's
   access). A class event script runs when you create or update an object
   of its class. A runtime error names the line, the source and the call
   stack.

## Porting existing server code

Translate the logic, not the syntax: ORM queries become `filterX` calls on
indexed fields, `async`/`await` plain calls (calls are synchronous),
`try`/`catch` up-front checks and `throw`, database transactions a
`@system.mongodb` transaction passed to every write, helpers several
handlers use shared scripts, model hooks and triggers class event scripts.
Examples and a cheatsheet: [references/examples.md](references/examples.md).
