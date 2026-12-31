---
name: bootstrapp
description: Core guide for any work on an app whose backend is (or is moving to) the BootstrApp PaaS (bootstrapp.cloud) - the mental model, the bootstrapp/ project folder, the MCP tools, and how to pick the next step from the app's current state. Load it first whenever BootstrApp, the bootstrapp MCP server, classes (also called object types or ObjectTypes), ApiScripts, or a bootstrapp/ folder comes up.
license: Proprietary. Copyright (c) 2026 Crochik Software Solutions, LLC. Use requires agreement to its license terms and its prior written authorization; see LICENSE.
---

# Working with BootstrApp

BootstrApp is a backend PaaS. An app on it is defined by five things, and this
kit has one skill for each:

| Concern | What it is | Skill |
|---|---|---|
| Data + API model | **Classes**: JSON Schemas stored as MongoDB collections. The same schema is the API model: the platform generates CRUD + filter endpoints from it. | `bootstrapp-classes` |
| Operations | **Actions**: named server operations on a class, each with a typed input class and output class. | `bootstrapp-actions` |
| Logic | **ApiScripts**: the body of an action, in a small TypeScript dialect, calling only the functions the platform exposes for the app's classes. Code several scripts reuse is a **shared script** they call as a function. A **class event script** runs after an object of a class is created or updated. | `bootstrapp-apiscript` |
| Access | **Profiles** (roles), what each may do on every class, field, relation and action, which records it sees and may change or delete (constraints), and how users sign in. | `bootstrapp-access` |
| Client | A strongly typed client generated from the OpenAPI spec the MCP server produces. | `bootstrapp-client` |

Call them **classes** when talking to the user. The platform stores each one as
an `ObjectType` record, which is why tool arguments and manifest keys keep that
name (`objectType`, `fullObjectType`, `baseObjectType`, `referenceObjectType`, ...) and the
designer says "object type"; use those names only where a tool or file needs
them. Users who know the platform may still say "object type" or "ObjectType":
they mean a class, so treat the words as the same thing and answer in terms of
classes.

Moving an existing app onto BootstrApp has its own skill:
`bootstrapp-migration`. A class's **flow** (steps that run on its events,
configured rather than coded) is edited with the designer plugin's tools:
`bootstrapp-flows`.

There is **no required order** beyond real dependencies (the app must be
initialized with `init_app` before any other tool that takes an app name;
a class must exist before an action targets it; scripts are written against definitions that
include the classes they touch; the client reflects whatever is registered
when the spec is generated). Work on whatever the user asks for, from
whatever state the project is in.

## The `bootstrapp/` folder

Everything this kit writes lives in one folder, `bootstrapp/`, at the root of
the user's repository (new or existing). It sits next to the app's own code
and never requires an empty directory. If an `app.json` already exists
somewhere else (`find . -name app.json -path '*bootstrapp*'`), use that folder
instead.

```
bootstrapp/
  app.json                      app identity (+ client generation settings)
  classes/<fullObjectType>.json one file per class = the add_object_class payload
  actions/<actionName>.json     one file per action = the register_action payload
  scripts/<actionName>.ts       one ApiScript per action
  shared/<scriptName>.json      a shared script's replace_script arguments (description, classes, profiles)
  shared/<scriptName>.ts        the shared script itself, called as scripts.<scriptName>(args)
  events/<fullObjectType>.<created|updated>.<scriptName>.ts   one behavior run after an object of the class
                                is created or updated (several per class and event)
  webhooks/<name>.json          an inbound webhook = replace_webhook (secrets as ${env:NAME})
  assistants/<name>.json        an assistant for @plugin.llm chats = replace_assistant ({ name, ...assistant })
  network/<name>.json           a network policy (HTTP calls @system.http may make) and the actions/class
                                event scripts whose runs it binds
  plugins/<name>.json           an optional plugin the app adds = add_plugin ({ name, settings? }), so scripts can import @plugin.<name> (@api.<name> for plugins/api.<name>.json)
  profiles/<Profile>.json       one file per profile = the add_profile payload
  access/<Profile>/<fullObjectType>.json   a profile's access to one class = replace_class_access
  access/actions/<actionName>.json         profiles that run an action = replace_action_access
  auth.json                     sign-in providers and sign-up = replace_app_auth
  generated/platform.d.ts       script function surface (downloaded, never edited)
  generated/openapi.yaml        API spec (downloaded, never edited)
  applied.json                  ledger of what has been pushed to the backend
  MIGRATION.md                  only for existing apps being migrated
```

The JSON manifests are **exactly the MCP tool arguments**, so applying them is
mechanical and reviewing them is a normal code review. Formats are in
[references/manifests.md](references/manifests.md).

Why local files at all: the backend only gives back the API form of a class
(`get_object_class`), with generated fields mixed in and no record of what was
applied when, so the manifests (plus the ledger) are the record of intent.
Classes, actions and scripts can all be read back (`get_object_class`,
`get_actions`, `get_action_script`), which helps when adopting an app that was
built without this folder.

## Find the current state before acting

Run the state helper from the repo root (Node 18+):

```bash
node <this skill's folder>/scripts/bootstrapp-state.mjs status
```

(Use the absolute path of the folder this `SKILL.md` lives in; in Claude
Code that is `${CLAUDE_PLUGIN_ROOT}/skills/bootstrapp`. Pass `--dir <path>`
if the app folder is not `./bootstrapp`.) It prints the app, every local
class/action/script, which ones are new, changed, or already applied, and
manifest problems. `check` validates manifests only; `plan` prints the exact
tool calls a sync would make; `record` marks items as applied. If Node is not
available, read the folder and `applied.json` by hand; the rules are the same.

Typical states and sensible next steps (suggest, don't force):

- **No `bootstrapp/` folder, empty repo** → new app: settle name and scope,
  then model the first classes. For a guided path all the way to a running
  UI, use `/bootstrapp-kit:new-app` (in Claude Code) or follow its steps.
- **No `bootstrapp/` folder, existing codebase** → migration: analyze the
  current backend first (`bootstrapp-migration`).
- **Manifests exist, nothing applied** → review, then sync.
- **Applied, no client** → generate the spec and client.
- **Actions without scripts** → write the scripts.
- **Changed after applying** → see "Changing things already applied" below.

## The MCP server

The `bootstrapp` MCP server (streamable HTTP, OAuth; the first call opens a
browser login) is the only way to change the backend. Tool names below are
the server's own; your harness may prefix them (for example
`mcp__bootstrapp__add_object_class`). Full argument reference and observed
behavior: the server's `bootstrapp://reference/tools.md` resource.

**Finding tools.** Your tool list may hold only the server's core tools
(when the server URL ends in `?tools=core` or `?tools=<toolsets>`). If a
tool named here isn't in your list, look it up with `tool_search`
(`select:<name>`, or `toolset:<name>` to see a group), then call it directly
if your client added it, otherwise through `call_tool` (`name` +
`arguments`; `call_read_tool` for read-only tools). Same access checks and
results either way. Toolsets: `data` (records and actions as the user),
`classes` (classes, drafts, validation), `actions` (actions, shared and class
event scripts, network policies), `access` (profiles, class/action access,
claims, sign-in), `users`, `files`, `integrations` (integrations, plugins,
webhooks, GitHub), `flows`, `apps` (`init_app`, spec/`.d.ts` generation,
publish/deploy, assistants, form themes).

| Tool | Use |
|---|---|
| `init_app` | Create the app (once), before any other call for it. Provisions the OIDC client named after the app. If `applied.json` has no `app` entry, call it (with `app.json`'s name, title, description) and record it before the first other backend call. |
| `add_object_class` | Register one class. Fails if it already exists. |
| `replace_object_class` | Replace an existing class's definition (same arguments as `add_object_class`). Stored records are not migrated. |
| `update_class_draft` | Edit an existing class outside `app.<app_name>` as a draft: pass only the fields, relations or settings to add, change, rename or remove (a base class's field is overridden in the class, not changed in the base). Everything else stays as it is, and it adds to your pending draft for the class. The one to use for any change to a class your app didn't propose; no manifest needed. |
| `add_class_draft`, `replace_class_draft`, `get_class_drafts`, `remove_class_draft` | Classes outside `app.<app_name>` (a namespace several apps share, another app's class, a `system.*` class, one no app owns or with no namespace): propose a new class, or the literal replacement of one (its result lists the fields and relations it removes), as a draft (same arguments as `add_object_class`, `appName` optional: leave it out for a class no app uses yet, so only you get access, plus optional `collectionName`/`databaseName` to pick where its records are kept; no inline objects; a top-level class without a base always gets `_id` with initial value `{{new UUID}}`; a draft may join a discriminated base, e.g. a platform `IntegrationConfiguration` class picked by `IntegrationId`, or start a base's discriminator with its first class's `discriminatorField`, including `_t` (the type field the base needn't declare; values are what the records store, e.g. the C# model's name, not necessarily the class name), and the base may be your own pending draft, applied first; a draft can't make an existing class a discriminated one). Nothing changes until the user applies the draft in the BootstrApp designer, signed in as themselves; list your pending drafts (`includeDefinition: true` adds each draft's class as `get_object_class`' stored view, to check before Apply), or discard one. |
| `register_action` | Register one action. Refuses a name the class already has. |
| `replace_action` | Change a registered action's input/output classes, scope, summary, description. |
| `remove_action` | Take an action away from the app: no profile can see or run it any more, and it leaves `get_actions`, the spec and the client. Nothing is deleted (id and script stay); `register_action` with the same name brings it back. |
| `get_actions` | List a class's actions (input/output, scope, whether it has a script, the statuses it is limited to). |
| `replace_action_statuses` | Limit an action to objects in some of its class's statuses (empty: every status); see `bootstrapp-actions`, "Statuses". |
| `replace_action_script` | Validate a script on the server, then store it and wire it to run, with the caller's access, `elevated` (as the account) or as an app `profile`. Rejects an invalid script with line/column errors. Safe to repeat. (`update_action_script` is the older name for the same call.) |
| `get_action_script` | Read the script stored on an action (to pull one written elsewhere into `scripts/<actionName>.ts`). |
| `get_scripts`, `get_script`, `replace_script`, `update_script`, `delete_script` | The app's shared scripts (`app.<app>.scripts`): list them, read one, validate and save one (safe to repeat), change part of one, delete one (its callers then fail). |
| `get_class_event_scripts`, `get_class_event_script`, `replace_class_event_script`, `remove_class_event_script` | Scripts a class runs after one of its objects is created or updated (`classEvent` `Created` or `Updated`, several per event, each by `scriptName`): list them, read one, validate and save one (safe to repeat), remove one (the others stay). Nothing to register first. |
| `get_network_policies`, `replace_network_policy`, `set_script_network_policy` | Which HTTP calls `@system.http` may make: list the policies (with the scripts using each), create one or change an inactive one (rules of host, schemes, methods; safe to repeat; a change to an active one is saved as a new inactive policy), point an action or class event script at one by id or take its network access away. Policies allow calls only once activated outside the MCP server. The policy binds the whole run the script starts (called actions and shared scripts included); a run whose script has none can't make HTTP calls. |
| `get_plugins`, `get_plugin`, `add_plugin`, `remove_plugin` | Optional plugins: script modules the platform provides (`@plugin.<name>`) that an app adds when it needs them. Search the catalog (`query`), read one's functions (`declarations`), settings, hosts and the app's scripts importing it, add one (safe to repeat; `settings` replaces its per-app settings), remove one (refused while a script imports it). `add_plugin`/`get_plugin` return `setup` (how to configure it) and `pending` (what's still missing for this app): follow them. A script can import only plugins its app added. `source` tells code plugins (`platform`) from ones defined from an API's operations (`integration`); both are used the same way. The account's own API plugins (defined by an account admin) are named `api.<name>` and imported as `@api.<name>`. `designer`, `forms` and `dataviews` have no functions: they only add operations to the generated spec (`forms`/`dataviews` take an optional `profiles` setting). |
| `get_app_form_themes`, `replace_app_form_theme`, `remove_app_form_theme` | How the app's forms look when a user opens them in the chat (`open_object_form`, `open_action_form`): a few settings, not CSS (`accent` #rrggbb, `radius` 0–20, `density`, `font` from system stacks, `header`, `sections`, `fields` filled (default, labels inside filled boxes) or outlined, `mark`). One theme for the app, plus optional overrides for a class and/or a profile that set only what differs; `theme` replaces that theme's settings. A short label field alone on its row is a section heading. Published with the app. See the form themes section in `tools.md`. |
| `validate_action_scripts` | Check every action, shared and class event script of the app against the current classes; changes nothing. Run it after changing classes or deleting a shared script. |
| `invoke_action` | Run an action's stored script now, as the owner (real writes), optionally with a profile's access (`profileName`) or another time limit (`timeoutSeconds`, default 60, at most 600; 3600 when the client supports MCP tasks). From such a client a run longer than a few seconds comes back as a task the client polls; `run_object_action`, `publish_app` and `deploy_app` do the same. |
| `get_object_class` | Read one class in full: type, base, indexed fields, foreign keys (with `criteria`), and its API schemas (read/create/update plus dependencies). `view: "stored"` returns the class document as saved instead (own fields with their stored types, relations with criteria, unique indexes, collection, initial flow/status), with no profile; a class no app owns (`o365.*`, `system.*`, ...) is always read that way when `appName` is left out. |
| `set_class_full_text_search` | Turn a class's `#text` search on or off without sending the class again. |
| `set_class_aliases` | Replace a class's `aliases` (other names people use for it, matched by class searches) without sending the class again; needs `Class` in its design permissions, on your own apps' classes too. |
| `get_namespaces`, `get_object_classes` | List what exists (names only, paged); `search` finds classes by words in their name, label, aliases or description. |
| `generate_platform_definitions` | URL of the `.d.ts` describing every function a script may call. |
| `generate_openapi_spec` | URL of the OpenAPI spec for client generation; `profileId` builds it for another profile than the default (the app's, or any of the account's by id or unique name); `requiredFields` `outputRequired` (default) or `inputOnly` (response models list no required fields, for a client several profiles share); `routes` `current` (default) or `legacy` (the pre-PI.OpenAPI app routes, for an existing client; plugin operations stay current); `emptySubclassPlaceholders` `false` drops the placeholder property of subclasses with no fields of their own. |
| `get_platform_operations`, `replace_profile_platform_operations` | The platform operations (generic forms, user action form/run/menu, lookups, tags, data view, the account's own) a profile opts into for its generated spec; none by default. |
| `add_oidc_client_redirect` | Allow a login redirect URL. |
| `get_profiles`, `add_profile`, `replace_profile`, `remove_profile` | Profiles (roles). |
| `get_class_access`, `replace_class_access`, `remove_class_access`, `replace_action_access` | What a profile may do and see, on classes of your apps or ones no app owns; changing it needs `GrantAccess` in the class's design permissions. |
| `get_class_design_access`, `replace_class_design_access` | Who may change a class (definition, actions, flow): its design permissions; see the `bootstrapp-access` skill. |
| `get_class_views`, `replace_class_view`, `remove_class_view` | A class's saved views as named filters ("Open proposals"): a name, a description in the business's words and criteria, shown by `describe_class` to the profiles they are for so an assistant filters by the right thing, and in the app's lists. Save one when the user explains such a term. Default views are never listed or changed. Not part of the `bootstrapp/` record. See "Views" in `tools.md`. |
| `replace_class_access_draft` | A profile's access to a class no app owns (`system.*` included): same arguments as `replace_class_access`, added to your class draft for it, which the user applies in the designer. |
| `get_app_auth`, `replace_app_auth`, `add_oidc_client_origin` | Sign-in providers, sign-up, browser origins. |
| `get_calculated_claims`, `add_calculated_claim`, `replace_calculated_claim`, `remove_calculated_claim` | Extra token claims from the user, organization and account records (`get_calculated_claims` lists the fields they can read). |
| `get_users`, `invite_user`, `assign_user_profile`, `remove_user_access`, `get_organizations`, `add_organization`, `set_user_organization`, `set_organization_primary_user` | People. They change real access: confirm each call. |
| `get_buckets`, `add_bucket`, `update_bucket`, `get_folders`, `create_folder`, `get_folder_access`, `replace_folder_access` | Where `@system.files` stores files. Buckets are added without credentials (the platform owner sets keys outside MCP); never ask for or handle bucket keys. Confirm before adding or changing a bucket. |
| `add_file`, `get_file` | Move a file between the user's computer and a folder of an app bucket through the MCP files extension: `add_file(appName, bucket, path, file, name?, downloadProfiles?)` stores a file the user attaches (the folder must exist), `get_file(appName, fileId)` hands one back as a download. Listed only when the client supports the extension (`get_file` only when it also downloads); the bytes go through the server, never through the conversation. If they aren't in your tools, files go the app's way instead (an action with `@system.files`, or the bucket in the designer). The same goes for `import_integration_operations`' `specFile`: when it's offered, pass the user's OpenAPI document as a file instead of pasting it into `spec`. |
| `get_integration_providers`, `add_integration`, `update_integration`, `remove_integration`, `get_account_integrations`, `set_account_integration`, `remove_account_integration`, `connect_account_integration` | The account's integrations (shared by all its apps): platform-wide providers of third-party services (`twilio`, `sendgrid`, `slack`, `googlechat`, `zoom`, `firebase`, `microsoft`, `google`, `okta`, `salesforce`, `typeform`, `github`, `bootstrappgithub`, and any root adds), each with the same `id` in every account and named by `id` or name; `bootstrappgithub` is the platform's own (`publish_app`, `deploy_app`, backups, the designer's repositories), set up on the server for every account: never add it, and apps never use it. An account admin can also define the account's own providers (`add_integration_provider`, `replace_integration_provider`, `remove_integration_provider`; `get_integration_providers` shows each one's `scope`) for a service the platform has none for, used through the account's own API plugins. The account adds the ones it uses with `add_integration` (an OAuth one with the account's `clientId`, leaving `clientSecret` out for the developer to type in the designer, in the `integration.<provider>.Setup` class the result's `account.designerClasses` names; `account.missing` lists what is still needed; `okta` also its `authority`; `github` optionally a GitHub App, `appId?` / `installationId?`, whose private key the developer pastes in the designer, `integration.github.Setup`, never in chat: GitHub calls then go out as the bot when nobody is connected, or when a script calls `github.asApp()`). A `values` provider's fields can be `multiline` (edited as several lines in the designer), `list` (an array of strings, never a secret) or `referenceObjectType` (a list of record ids, e.g. `AppClient`, picked in the designer; implies `list`); `add_integration_provider` takes the same options. Attach credentials to the account (`set_account_integration` for `values` ones, a list field taking an array of strings, and a required secret left out saved as the placeholder `TBD`, which counts as not set, for the developer to type in the designer's `Connection` class; `connect_account_integration`'s browser link for OAuth ones); users and organizations attach their own from scripts (`@system.integration`). Secrets are never returned: prefer the designer classes for them (`Setup` for the client secret, `Connection` for a `values` provider's secret fields) so they never go through the conversation; if the user still hands you one, only pass it to a tool, never write it to a file, and don't repeat it back. Confirm before adding, changing or removing one. |
| `connect_github`, `set_publish_repository`, `publish_app`, `deploy_app`, `install_github_app`, `link_github_installation`, `list_github_installations`, `unlink_github_installation` | Move apps between accounts or servers through a GitHub repository, read and written through `bootstrappgithub` (set up on the server), as the developer or as the platform's bot. As the developer: they first run `connect_github` once and open its link, and GitHub then limits publishing and deploying to the repositories they can reach (its GitHub App must be installed on the repository's owner). As the bot: `install_github_app` gives the link that installs the platform's GitHub App on an organization or user (repositories chosen in GitHub), then an account admin who is that GitHub user or an admin of that organization runs `link_github_installation(owner)` once (checked through their own `connect_github` connection); `list_github_installations` shows what the bot can reach. `publish_app` and `deploy_app` take `identity`: `auto` (default: the developer's own connection if they have one, else the bot), `user` or `bot`. Linking and unlinking change what the account can write to: confirm first. `publish_app` opens a pull request with the apps you own (`apps/<name>/`, plus `account/` for account admins); `dryRun` defaults to `true`. `deploy_app` plans that repository at a `ref` into the signed-in account: it matches each class, profile, flow, script, app, client and plugin by an earlier deploy or by name, rewrites ids to this account's, and lists create, update (field before/after), unchanged (`verbose`) and blocked, plus manual steps. `environment` reads `environments/<name>.json` (per app `clientId`, `redirectUris`, `corsOrigins`). Only the dry run exists: apply isn't built yet. Show the user the plan's `summary`. |
| `get_current_user` | Who is signed in (user, account, role, claims). |
| `list_classes`, `describe_class`, `find_object`, `filter_objects`, `create_object`, `update_object` | Read and write records (the app's included) with the signed-in user's own access: look at real data, or seed a few records while building. Writes are real. Describe first and use its keys (`describe_class` is the user's view of a class's records, with the `relations` their profile can read, one class at a time: a related record's field is addressed by joining prefixes, e.g. `lead_user_isActive`, only through the relations listed; what is inside a collection is described in its `children` and can't be filtered on; for its definition use `get_object_class`; its `views` say what the account means by words like "open proposals", with criteria `filter_objects` takes as they are); see "Object data tools" in `tools.md`. Clients use the generated API instead. |
| `open_object_form` | Show the user the platform's own add, edit or view form for a record (their profile's fields and layout), prefilled with `values`; the user saves it and you are told the outcome. A view form also offers Edit (when the user may edit the record), the record's actions that have a form, and related records, each opened in place; you are told when the user switches forms. Only for clients that show interactive pages (MCP Apps); otherwise use `create_object` / `update_object`. See "Forms" in `tools.md`. |
| `open_action_form` | Show the user an action's own form (an action `list_object_actions` returns with input fields), on a record (`id`) or, for a Class action, on the class; the user runs it from the form and you are told the outcome. Only for MCP Apps clients; otherwise use `run_object_action`. See "Forms" in `tools.md`. |
| `list_object_actions`, `run_object_action` | List and run the actions the signed-in user's profile was granted (`replace_action_access`), through the class flow as the API runs them, with the user's own access (elevated / run-as actions keep theirs). Runs are real. For the app's users; while building, test scripts with `invoke_action`. See "Running actions" in `tools.md`. |

List tools return one small page at a time (`limit` default 20,
`filter_objects` 10, at most 100; `skip`): read `total` and, while the
result has `nextSkip`, call again with `skip: nextSkip` before concluding
something doesn't exist. Prefer their filters (`search`, `profileName`,
`prefix`, `namespace`, ...) to reading every page. See "Paged list tools" in
`tools.md`.

Only the app's owner can call the tools that take an app (or a class or
action of it); see the `bootstrapp-access` skill for the access tools.
Every tool above except `get_current_user`, the object data tools and the
two action tools also
needs **developer access**: a `profile_mcp_bootstrapp` claim of `developer` that a
platform administrator sets on the profile the user signs in to the MCP
with (`get_current_user` shows it). Without it those tools aren't listed: if
only the object data tools show up, tell the user to ask for developer
access and sign in again, rather than working around it.

With `readonly` in that claim the MCP is **read-only**: only read-only tools are
listed, so `create_object`, `update_object` and `run_object_action` are
hidden and refused, whatever the user's profile allows (the record forms
ignore it and only follow the user's data access). `write`
(or `enabled`) opens them without the app tools; `developer` opens both.
Without the claim the server refuses every call and says to ask an
administrator.

The platform facts live on the server, so they always match the deployed
version. Read the resource before relying on a detail it covers:

| Resource (`bootstrapp://reference/…`) | What it covers |
|---|---|
| `platform-notes.md` | How the platform behaves beyond the tool descriptions: classes, actions, script runtime, filtering, auth, access, known gaps. |
| `tools.md` | Every tool's arguments, results and behavior. |
| `schema-conventions.md` | Class schemas: documentation, `_id`, indexes, references, inheritance, naming. |
| `api-script.md`, `api-script.g4` | The ApiScript language and modules (rule book and grammar). |
| `access-control.md` | Profiles, permissions, constraints, recipes. |
| `filter-operators.json`, `action-scopes.json`, `auth-config.json` | Filter operators, action scopes, sign-in settings. |

Where a tool result lands in this kit: `get_object_class` is the API form of
a class (drop the generated `{field}|Name` and relation fields before using
it as a manifest, and keep each foreign key's `relationName` and `criteria`; a criteria
group (`{ operator: "Or" | "And", conditions }`) was set in the designer
and is read only: MCP refuses to write one, and a foreign key sent
without it clears it, so change that class in the designer; read the local manifest first when there is one);
`set_class_full_text_search` changes `isFullTextSearchable` and
`set_class_aliases` changes `aliases`, so update the manifest to match.

Download URLs from the generate tools are single use. Fetch them straight to
disk (`curl -fsSL -o <path> <url>`) and do not print the files: they are large
and you can grep them when needed.

## Principles

- **Discover, don't guess.** Field names, endpoints, script functions, and
  auth settings come from the manifests, `generated/platform.d.ts`,
  `generated/openapi.yaml`, or the server's resources. Never invent them.
- **Default to the client; use actions when forced.** The generated client can
  chain CRUD and filter calls across classes. An action is for server-side
  side effects, atomic multi-write work, or computation over data the client
  should not fetch. Authorization is never the reason: the backend enforces
  access on every CRUD, filter, and action call.
- **One model for storage and API.** Design each class as the document
  you want in MongoDB *and* the shape the client receives. No separate DTO
  layer unless an action needs a different payload.
- **Namespaces are rooted at `app.<app_name>`.** Domain classes live directly
  in `app.<app_name>`; action input/output classes in `app.<app_name>.actions`.
  Action payload classes are never domain classes. A class outside it (shared
  by several apps, or another app's) is a class draft the user approves.
- **Users and organizations are platform records.** Reference users with
  a `*Id` uuid field (`ownerId`) and organizations with `organizationId`;
  never define `User`, `Organization` or `Group` classes in the app
  namespace.
- **Secrets stay out of git.** `.env.example` committed, `.env` ignored.
- **Ask, don't stall.** When something is ambiguous, propose a default, say
  which one, and continue unless the step cannot be undone (registering an
  action, renaming the app).

## Changing things already applied

When the state helper reports something changed after it was applied, `plan`
lists the replace call for it:

- **Script changed**, or its action's `elevated`, `runAsProfile` or `timeoutSeconds` → `replace_action_script` again.
- **Class event script changed** → `replace_class_event_script` again;
  **deleted** → `remove_class_event_script`.
- **Network policy changed** → `replace_network_policy` (with the
  ledger's `id`) and `set_script_network_policy` for its scripts with the
  id it returns; a script dropped from it gets an empty policy. An active
  policy is never changed: the change comes back as a new, inactive
  policy someone has to activate outside the MCP server, and the server
  moves the scripts on the old one to it. Replacing a
  script keeps its policy.
- **Shared script changed** (script or manifest) → `replace_script` again. If
  its classes changed, run `validate_action_scripts` to find the callers
  it broke.
- **Action changed** → `replace_action`. It keeps the action's id and script.
- **Action manifest deleted** → `remove_action`. The action is taken away
  from every profile, not deleted; `record` drops its script and action
  access from `applied.json`. Delete `scripts/<actionName>.ts` and
  `access/actions/<actionName>.json` with it. Older ledgers don't record the
  action's class, so `plan` asks for it.
- **Class changed** → `replace_object_class`. Records already stored are not
  migrated: a removed property stays in old documents, and a new required
  property is missing from them until they are updated. Tell the user what
  changes for existing data before replacing a class that already has
  records, and never switch a class between `TopLevel` and `Embedded` (the
  server refuses; add a new class instead).

There are no delete tools for classes. Renaming a class means adding the new
one and leaving the old one in place; renaming an action means registering
the new one and `remove_action` on the old one.

Known platform gaps and behaviors worth knowing before you rely on something:
the server's `platform-notes.md` resource.

## Applying (sync)

When the user wants local definitions pushed:

1. `bootstrapp-state.mjs check` must report no errors.
2. `bootstrapp-state.mjs plan` lists the calls. Show the user what will be
   registered (registrations cannot be undone through MCP) unless they
   already asked you to apply.
3. If the app is not initialized, call `init_app` with `app.json`'s name,
   title, and description.
4. Make the calls in the order `plan` lists them: profiles, classes (base
   and embedded classes first), class access, actions, action access,
   plugins to add (before the scripts that import them), shared scripts (the ones others call first), action scripts, class
   event scripts, plugins to remove (after the scripts stop importing them),
   network policies (after the scripts they list), `auth.json`. Actions don't depend on each other and can go in
   parallel; so can access calls. Access shown as `recheck` is applied again
   because its class changed. Each class is one call, recorded on
   success: the server saves a class whose base, embedded classes or
   foreign key targets don't exist yet and lists them as missing
   references, so classes that reference each other need no second pass
   and class calls can go in parallel. Make sure every listed class gets
   added; the class isn't usable until they exist. Once the class calls
   are done, run `validate_object_class` on each class you sent (it walks
   the classes they depend on too, pending drafts included) and fix what
   it reports before moving on.
   Classes outside `app.<app_name>` show up as `add_class_draft` /
   `replace_class_draft` with `record: null` and `recordAfterApply`: they
   only propose the class. `replace_class_draft` makes the class exactly what
   the manifest says: before sending it for a class that is also edited
   elsewhere (its designer, another app), send only your change with
   `update_class_draft` instead, and record the class the same way. Run
   `validate_object_class` on it too: it checks the class as applying the
   draft would leave it. Tell the user the draft is waiting for them in
   the BootstrApp designer (Object Type Drafts, Design, Apply; the
   designer still says "object type" for a class). Classes
   and drafts that use a drafted class are sent too (their `note` says so)
   but can't be used until it is applied; a draft that extends a drafted
   base must be applied after it. Once
   `get_class_drafts` no longer lists the draft, record it
   (`record class <name>`) and run `plan` again.
5. Record each success right away: `bootstrapp-state.mjs record <kind> <name>`
   (kinds: `app`, `profile`, `class`, `access`, `action`, `action-access`,
   `plugin`, `shared-script`, `script`, `event-script`, `network-policy`, `auth`; an access item's name is
   `<Profile>/<fullObjectType>`, an event script's its file name without
   `.ts`).
   A network policy is several calls; only its last one carries `record`,
   with `--id` set to the `id` `replace_network_policy` returned, which the
   `set_script_network_policy` calls take too. Policies are saved
   inactive and allow no call until someone activates them outside the
   MCP server; tell the user. When the result has `replacesId`, the policy
   was active and the change is a new policy: the server already moved
   the scripts on the old one to it (`movedScripts`), and their runs make
   no HTTP call until the developer activates it, so tell them it needs
   approval. Still make the `set_script_network_policy` calls `plan`
   lists (they are harmless repeats). Record only
   what succeeded.
6. If any class or action changed, regenerate `generated/platform.d.ts`
   (`generate_platform_definitions`) so scripts are checked against the new
   surface, then push changed shared scripts with `replace_script` and
   changed action scripts with `replace_action_script` and class event
   scripts with `replace_class_event_script`, and record them.
   Regenerate it again after adding shared scripts, so the local check
   sees them.
7. Regenerate the OpenAPI spec and client if the API surface changed.
