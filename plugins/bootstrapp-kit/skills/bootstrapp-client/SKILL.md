---
name: bootstrapp-client
description: Generate and wire a strongly typed API client for a BootstrApp app from the OpenAPI spec the MCP server produces, including the thin wrapper module, OIDC login, and regeneration after model changes. Use when the user wants the client generated or refreshed, or when an existing frontend needs to start calling BootstrApp.
license: Proprietary. Copyright (c) 2026 Crochik Software Solutions, LLC. Use requires agreement to its license terms and its prior written authorization; see LICENSE.
---

# Generating the typed client

The OpenAPI spec reflects whatever classes and actions are **registered** on
the backend right now, so generate it after registering. Local manifests that
were never applied won't be in it.

## Steps

1. **Spec.** Call `generate_openapi_spec` with the app name. Download the URL
   straight to disk: `curl -fsSL -o bootstrapp/generated/openapi.yaml "<url>"`
   (single-use URL; don't print the file, it is large). Confirm it is
   non-empty and starts with `openapi:`. The spec covers what the app's
   default profile can reach; for a client used by one kind of user only,
   pass `profileId` (that profile's id or name) to build it from that
   profile's grants instead. For an app registered over an existing client
   (its profiles aren't assigned to that client, so `get_profiles` may list
   only the default), any profile of the account works, by id or by a name
   only one profile has.

   Pass `requiredFields` too, from `client.requiredFields` in `app.json`.
   It decides what the spec's response models mark as required:
   - `outputRequired` (the default): the required fields the spec's profile
     can read. Only right for a client that this one profile uses.
   - `inputOnly`: required fields only in what the client sends (create
     bodies, `X--input` models, action forms). Response models list none
     except a readable discriminator, and a class the profile can't read is
     split into `X--input` (requests) and `X` (responses). Use it when
     several profiles sign in through the app's client (it has one client
     id), since a filter returns only the fields the caller can read, and a
     strict client (`dart`, `flutter`, C# with nullable reference types)
     would otherwise fail to read a response without one of them.
   When `client.requiredFields` isn't set, choose `inputOnly` if the app has
   more than one profile that users sign in with, else `outputRequired`, and
   write the choice back. The result's `requiredFields` (also in the spec as
   `info.x-bootstrapp-required-fields`) says which one was used; keep the
   same one on every regeneration, because switching renames or splits
   models and changes which properties are optional, so the wrapper and call
   sites may need fixes. The API's `GET /openapi/v1/Generate/Profile/{id}`
   takes the same value as `?requiredFields=`.

   Pass `routes` from `client.routes` too, when it is set. `current` (the
   default) lists PI.OpenAPI's routes (`/openapi/api/objects|forms|dataviews|push/...`).
   `legacy` lists the routes specs had before the app routes moved there:
   the API's `/app/api/Object/{class}({id})/...`,
   `/openapi/api/Object/.../CustomAction(...)` for script actions, and
   `/files/api/File({id})/...`. Use `legacy` only for an existing client that
   has to keep calling those routes. New clients leave it unset. Plugin
   operations (designer, places, LLM chats) keep their current routes
   either way. The result's `routes` (also in the spec as
   `info.x-bootstrapp-routes`) says which one was used. Keep the same value
   on every regeneration. The REST endpoint takes it as `?routes=`.

   Pass `emptySubclassPlaceholders: false` when `client.emptySubclassPlaceholders`
   is `false`. By default a class that extends another and has no fields of
   its own gets a made-up object property (`_` and 8 hex digits) because some
   generators refuse an empty class. Turn it off only when the client's
   generator accepts empty classes. The REST endpoint takes it as
   `?emptySubclassPlaceholders=false`.
2. **Settings.** Read `client` in `bootstrapp/app.json`; if missing, pick
   defaults from the app's stack and write them back:
   - `language`: `typescript` for web/Node, `flutter` for Dart, otherwise the
     app's language.
   - `outputDir`: a dedicated folder used only for generated code
     (`src/generated/bootstrapp`, `lib/generated/bootstrapp`). It is permanent;
     every regeneration targets the same path.
   - `wrapper`: the hand-written module the rest of the app imports
     (`src/lib/bootstrapp.ts`, `lib/bootstrapp/client.dart`).
3. **Generate** with the BootstrApp generator, `openapi-gen` (a
   self-contained executable, no .NET needed):
   - **Get it.** Skip this when `openapi-gen` is on `PATH` or already
     installed. Otherwise run
     `bash <this skill's folder>/scripts/install_generator.sh`: it
     downloads the latest package from the BootstrApp MCP host
     (`https://kit.bootstrapp.cloud/ClientGenerator/`, no sign-in) for this
     machine
     (linux-x64, linux-arm64 or osx-arm64), unpacks it under
     `~/.local/share/openapi-gen/<version>/` and prints the executable's
     path. `--update` gets the newest one; `OPENAPI_GEN_URL` (or a url
     argument) points it at another archive. Never put the generator in the
     repository. Write the installed version (the folder name) to
     `client.generator.version`, for the record.
     Without the script (a session that has the skill's text but not its
     folder), download it yourself: a plain `GET` of
     `https://kit.bootstrapp.cloud/ClientGenerator/openapi-gen-<platform>.tar.gz`
     (`<platform>`: `linux-x64`, `linux-arm64` or `osx-arm64`), e.g.
     `curl -fsSL -o /tmp/openapi-gen.tar.gz <url>`, then
     `tar -xzf` it into `~/.local/share/openapi-gen/<version>/` (the archive
     holds `openapi-gen/openapi-gen` and `openapi-gen/VERSION`) and
     `chmod +x` the executable. It is the same host as the MCP server, so a
     cloud session that reaches the MCP server reaches it too. Only that
     path serves the archive: other paths on the host (`/client`, `/`)
     answer a GET with 405, which says nothing about the download, and a
     `HEAD` of the archive answers 405 too, so check it with a GET.
   - **Run it.**
     `bash <this skill's folder>/scripts/generate_api.sh --clean "$(pwd)/bootstrapp/generated/openapi.yaml" <outputDir> <build>`
     (spec path must be absolute; add `--namespace <ns>` or
     `--client-name <name>` to override the build's). `--clean` empties
     `outputDir` first so files for removed classes or actions don't
     linger; it is safe because that folder holds only generated code (the
     script refuses a repository root). `<build>` is
     `client.generator.build`, by default the language: `typescript`,
     `typescript-dts` (types only), `dart`, `flutter` (Dart + Riverpod),
     `csharp`, `pi` (the stock builds are the `build-*.yaml` files next to
     the installed executable); or the path of a build file of the
     repository (see "Custom builds and templates"). Set
     `OPENAPI_GEN_VERSION=<version>` when several versions are installed.
     To preview, generate into a temporary folder and look at a file or
     two before writing to `outputDir`.
   - Dart builds check required keys when reading JSON (`fromJson` throws
     on a missing one). A repository build file can set
     `strictRequiredKeys: false` to accept responses that leave a required
     property out (a nullable one reads as null), but prefer an `inputOnly`
     spec, which fixes it for every language.
   - If there is no package for the platform or the download fails (a
     cloud session's network policy must allow `kit.bootstrapp.cloud`, as
     for the spec), fall back to a
     standard OpenAPI generator for the language. Ask before adding the dependency, and
     record the exact command in `app.json` as `client.command` so
     regeneration is one step.
4. **Wrap.** Create or update the wrapper module: base URL from env, access
   token injection, error mapping, and a few typed helpers the app needs.
   App code imports only the wrapper. Never edit, move, or reformat files in
   `outputDir`; customizations go in the wrapper so regeneration stays a
   drop-in replacement.
5. **Compile.** Run the project's type check or build and fix the wrapper or
   call sites, not the generated code.

## Regenerating

After classes, actions, access or plugins change: steps 1 and 3 again,
with the same `client.requiredFields`, `client.routes`,
`client.emptySubclassPlaceholders`, `outputDir` and
`client.generator.build`, then step 5. The spec is saved in
`bootstrapp/generated/openapi.yaml`, so a regeneration without backend
changes (a newer generator, an edited template) only needs step 3. To pick
up a newer generator, `install_generator.sh --update`, then update
`client.generator.version`. Review the diff in git and commit the spec
and the generated code together; nothing opens a pull request for you.

## Custom builds and templates

Everything the generator does is driven by a build YAML and the templates
and language files it names, so a client can be changed without touching
the generator:

- **Options.** Copy the stock `build-<name>.yaml` from the installed
  package (`~/.local/share/openapi-gen/<version>/openapi-gen/`) into the
  repository (e.g. `bootstrapp/client/build-app.yaml`), edit it, and set
  `client.generator.build` to that path. Options worth knowing:
  `includeTags` / `excludeTags` (lists of tags as the spec spells them, to
  narrow a big API), `readOperations` / `writeOperations` (`*`/`?`
  patterns on operationId, method name, path or `METHOD /path`: a POST
  search that should be a Riverpod read provider, a GET that is a
  mutation), `generateInlineModels`, `steps` (which files are made, from
  which template, to which path).
- **Templates.** `templatePath` and the `languages/` folder are resolved
  from the build file's folder. A local templates folder replaces the stock
  one as a whole (no per-file fallback): copy the package's
  `templates/<set>/` folder (the set is the build's `templateLanguage`,
  else its `language`) next to the build file, keep `templatePath:
  templates`, and edit only the `.hbs` files you need. A `languages/`
  folder next to it also replaces the stock one as a whole, so copy every
  `language-*.yaml` the build uses before changing naming or type
  mappings; leave it out to keep the stock ones.
- Commit the build file and its folder; every regeneration uses them. A
  templates folder shared by several repositories is a git submodule or a
  copy: the script reads local files only. Newer generator versions may
  change the stock templates, so compare against the new package after
  `--update`.

## What the API looks like

- The spec has the app's classes with filter, create, update and delete,
  plus the actions; every platform model an operation uses (`Form`,
  `DataFormActionRequest`/`Response`, `Menu`, `ReferenceValue`, ...) comes
  with it. The rest is opt in per profile, only for a client that needs it
  (one that renders server-driven forms or views; a hand-built UI needs
  none of it):
  - class forms: `add_plugin` `forms`; each class's recent and data view
    operations: `add_plugin` `dataviews`. Their optional `profiles`
    setting (profile names or ids, comma separated) limits them to some
    profiles.
  - platform operations (forms and user actions by name, action menus,
    reference lookups, tags, top values, the generic data view, and the
    account's own platform operations): `get_platform_operations`, then
    `replace_profile_platform_operations` with the ones the profile needs.
  Regenerate the spec and the client after either. The API's
  `Generate/Profile/{id}` follows the same rules, so a client that used it
  keeps the same spec only after both plugins are added and every listed
  platform operation is assigned.
- Every class is named after its full name, so the app's `app.todo.Task`
  is `app-todo-Task` (`AppTodoTask` in the client) and `otg.User` is
  `OtgUser`. A client generated before this change renames its classes
  when regenerated: fix the wrapper's imports, not the generated code.
- Per top-level class: filter, create, update and delete operations. Filter
  takes `{ conditions: [{ field, operator, value? }], fields: [...] }`,
  ANDed, on indexed fields; for an either/or a condition can be a group,
  `{ operator: "Or" | "And", conditions: [...] }` (nestable, no `#text` or
  related-object fields inside); regenerate the client if its condition
  type has no `conditions` yet. The response contains only the listed fields plus
  `_id`, so always pass every field the screen shows. Operators and value
  rules: the server's filter-operators resource.
- Update is a `PATCH`: send only the fields the user changed, not the
  whole record (a form diffs against what it loaded). Fields left out or
  `null` keep their value, so a field can't be cleared back to null;
  `0`, `""` and `false` are written; an embedded object or array is
  replaced whole, so send all of it when it changes. Posting the full
  record back would overwrite whatever another user or action changed
  since it was read.
- Per action: two operations taking the input class. The plain one streams
  the run as server-sent events; the `/Result` one answers once with the
  output class as JSON. Use `/Result` unless the screen shows the progress
  of a long action. Instance and bulk actions take the object id in the
  path.
- Filter results have no total. Page with `top` and `skip` (at most 99 per
  page) until a page comes back short. Array fields: `Eq` with `[x]` is
  "contains x", `In` is "holds any". Full text search is the condition
  `{ field: "#text", operator: "Eq", value: "words" }` (any word matches).
  The rest: the server's `platform-notes.md`, "Filtering and reading data".
- Sort parameters: use them only if the generated signature has them.
- Discriminated classes (variants with `discriminatorValue`, see
  `bootstrapp-classes`): list and filter
  through the base to show all variants together, and switch on the
  discriminator field to render each row. Read one record by id through
  the base or its variant. Create and update through the variant's
  operations, sending its discriminator value (the server stores that
  value whatever is sent). Filter through a variant to list only that
  variant.

## Reading data well

- Never load a whole class to filter, count or search on the client. Scope
  every query with conditions, page lists, and name only the fields shown
  (`["_id"]` to count).
- Per-user privacy is a profile constraint (`ownerId Eq UserId`), set with
  the `bootstrapp-access` skill; the backend then filters every read. Don't
  filter by owner on the client as a security measure.
- Which records a profile may *edit or delete* can be narrower than what it
  sees (update and delete constraints). Mirror them in the UI (hide Edit on
  someone else's task, Delete on a submitted order) and still handle the
  server refusing the write.
- Nothing is pushed to the client: refresh what a write affects.

## Uploading files

File bytes never go through an action. When the app uploads files:

1. Call the app's upload action (a script using `@system.files`, written
   with the `bootstrapp-apiscript` skill). It returns the file id and a
   presigned `uploadUrl`.
2. `PUT` the raw bytes to `uploadUrl` with `fetch`, no `Authorization`
   header, and the file's real `Content-Type` (the confirm stores it). The url
   expires 10 minutes after it is created, so request it right before
   uploading.
3. Confirm with `PUT /files/api/File({id})/Upload` using the user's token,
   or call the confirm action if the app has one.

Show the file later with the user's token: `GET
/files/api/File({id})/Download` redirects to a short-lived url, and `GET
/files/api/File({id})/Redirect` returns `{ Success, Message, Url }` with
that url, for an `<img src>` or a download link (which can't send the
token; request a fresh one each time, it expires in 10 minutes). An action
whose script returns `files.getDownloadUrl(id)` works too. Only the
uploader and the profiles the upload action listed in `downloadProfiles`
may read it. These file routes are platform endpoints, not in the app's
generated spec, so call them through the wrapper with the same token.

## Push notifications

For an app that receives push notifications (Firebase), follow
[references/push-notifications.md](references/push-notifications.md):
the Firebase project and the account's `firebase` integration, then
registering the device token after sign-in, refreshing it, unregistering
it on sign-out, and handling foreground, background, tapped and silent
messages. Adding `google.push` puts the operations that register and unregister a
device in the generated client; the scripts that send are in
`bootstrapp-apiscript`.

## Address autocomplete

For address fields (`format: "address"` in the class, see
`bootstrapp-classes`), the app suggests street addresses as the user
types and fills the sibling fields from the pick. Set up:

1. **Key.** The account's Google Maps Platform key with the Places API
   (New) enabled: `add_integration` with provider `googlemaps`, then
   `set_account_integration` with no `apiKey`, and the developer types the
   key in the designer (`integration.googlemaps.Connection`). Never ask for
   it in chat; the key never reaches the client.
2. **Plugin.** `add_plugin` `google.places` (`plugins/google.places.json`,
   no settings). It puts `GetAddressPredictions` and `GetGooglePlace` (tag
   `AppAddress`) in `generated/openapi.yaml` for every profile the app has
   then; `pending` lists the missing key. After adding a profile call
   `add_plugin` again. Regenerate the spec and the client.

In the client:

- Make a session token (a UUID) when the user starts typing in the field
  and pass it to every `GetAddressPredictions(search, center, sessionToken)`
  and to the `GetGooglePlace(id, sessionToken)` of the pick, then start a
  new one: Google bills the suggestions and the pick as one session.
  Debounce (about 300 ms) and wait for 3 characters.
- `center` is `"longitude,latitude"`: the device's position when the user
  allows it (geolocator in Flutter, `navigator.geolocation` on the web);
  leave it out otherwise and the server biases to the user's
  organization's `Location`.
- Show each prediction's `mainText` with `secondaryText` under it. On a
  pick, set the field to the street line (`streetNumber` + `street`) and
  the siblings to `city`, `state`, `country`, `postalCode` (long names,
  e.g. "California") and the location field to `coordinates` (a GeoJSON
  point, `[longitude, latitude]`). Siblings are the fields named `city`,
  `state`, `country`, `postalCode` and `location` (ignoring case) next to
  the field (the same embedded object), or the ones its `x-address` names
  (in the class manifest). Keep what the
  user typed when they don't pick: the field is free text.
- A failure is a 400 with the reason (no key, Google's error): show it
  under the field and let the user type the address.

## LLM chats

When the app added `@plugin.llm`, `generated/openapi.yaml` has the chat
operations (tag `LlmChat`): `add_plugin` assigns them to every profile the
app has then, so after adding a profile call `add_plugin` for `llm` again
and regenerate the spec and the client. An action's script starts the chat
and returns its id. Use the generated client's methods and types for all
of them: `ListLlmChats` (the user's chats), `GetLlmChat` (a chat with its
messages, for history), `TakeLlmChatTurn` (one whole turn) and
`StreamLlmChatTurn`, which the BootstrApp generator makes a streaming method
(`async *streamLlmChatTurn(chatId, { message })` yielding
`LlmChatStreamEvent`s in TypeScript, a `Stream<LlmChatStreamEvent>` in
Dart). Switch on each event's `event`: `welcome` (a new chat's welcome
message, in `content`), `content` (the next piece of the answer: append
it), `error` (`message`), then always `end` (`chatId`). Only the user who
started a chat can call these on it; a turn is refused while another is
generating, so disable sending until `end`. With a standard OpenAPI
generator instead, the stream method waits for the whole body: write that
one call in the wrapper with a streaming fetch on the operation's path
(`EventSource` can't POST or send the token) and parse each `data:` line
as an `LlmChatStreamEvent`.

## Designer API

For a client that edits the account's design (an admin tool, not an
end-user app), add `@plugin.designer` to the app (`add_plugin`): it has no
script functions, it puts the designer's operations (PI.OpenAPI's
`/openapi/api/designer/` routes, tags `ObjectTypeDesigner`, `FlowBuilder`,
`FormDesigner` and `ObjectType`) in `generated/openapi.yaml` for every
profile the app has then. After adding a profile, or after a server update
that added designer routes, call `add_plugin` for `designer` again, then
regenerate the spec and the client.

What it covers:

- **Classes:** `classes` (the list, optionally one `namespace`),
  `classes/{class}` (a definition), `classes/{class}/draft` (your draft of
  it, created when there is none), `classes/duplicate`, and `profiles` (the
  profile names that permissions use, besides the roles).
- **Drafts:** `drafts/{id}` (the draft's own settings: label, description,
  base class, collection, ...), `fields`, `fields/{name}`,
  `fields/{name}/remove`, `relations`, `profiles`, `profiles/remove`,
  `profiles/{profileOrRole}/forms/{formName}` (the form as that profile
  sees it), `.../layouts` (its current layouts, the draft's or else the
  saved ones), `.../layout` (save them), `discard` and `apply`.
- **Flows:** `flows/{id}` (the tree: per status, its triggers and their
  steps), `statuses`, `statuses/add` and `statuses/{id}` (the class's
  statuses, its lanes), `events?type=User|Scheduled` and `events/{id}` (its
  user and scheduled events; system events can't change), the step forms
  under `events/{id}/actions`, `steps/{id}` (edit, or `Delete`),
  `steps/{id}/move?direction=Up|Down` (steps of a trigger run in order),
  copy, cut, paste, `placeholders` and `outputs/{eventTypeId}`. A trigger a
  step uses can't be deleted.
- **Form designer:** `forms`, `forms/fields/{fieldClass}`, `forms/actions`.

Most are forms: a GET returns the `Form` to render, the POST takes the
form's action and values (`Action`, `Parameters`) and returns a
`DataFormActionResponse` whose `nextUrl` says what to show next. The class
definition, the draft, the flow tree, the layouts and the class list are
typed by the plugin's own classes (`api.plugin.designer`: `DesignerObjectType`,
`DesignerFieldTemplate`, `DesignerRelatedObjectType`,
`DesignerObjectTypeDraft`, `FlowTree`, `BreakpointLayouts`,
`SaveFormLayoutsRequest`, `DesignerClassSummary`); the rest are the
platform's own classes (`Form`, `DataFormActionRequest`,
`DataFormActionResponse`, `FieldTemplate`, ...). Only an admin user of the
account can call them; drafts still need Apply to change a class. The plugin
also turns on the MCP's flow tools for the app (`bootstrapp-flows`).

## Named views

A query the app runs again and again (open orders, my tasks) is a **named
view**: a typed helper in the wrapper, such as `openOrders()`, that bundles
the filter conditions, the `fields` it returns, an optional label field, and
sort and limit. List screens call views, not raw filters, so each query lives
in one place. Every condition field must be in the class's `indexedFields`;
if a view needs another one, add it to the class manifest and sync before
writing the view. One-off queries can call the filter operation directly
under the same rules.

## Auth

Read the server's auth-config resource first; it is authoritative. In short:
OIDC authorization code with PKCE on every platform, request `openid`, plus
`offline_access` for a refresh token so the user stays signed in past the
one-hour access token (`init_app`'s clients allow it), no `email` or
`profile`: read user info from the access token's claims, `client_id` is the app's
client id (`init_app`'s result or `get_app_auth`; the app name unless
`app.json` sets `clientId`) loaded from env on every platform, so a copy of
the app in another account can use its own, tokens in platform-appropriate
secure storage, and always a user-initiated login entry point. Register every
redirect URL (dev and deployed) with `add_oidc_client_redirect`, or login
fails there. Surface authorization errors from the backend; don't re-implement
access rules on the client.

A screen or page that people use without signing in (a contact, lead or
waitlist form) doesn't go through the client or a token: it posts to a public
webhook's `url`, with a Firebase App Check token (Flutter) or a captcha token
(web). Set it up per "public webhook" in `bootstrapp-actions`.

## New frontends

For an app with no UI yet, use the stack's own scaffolder in the
repository (web defaults to React + TypeScript with Vite, mobile to
Flutter), then:

1. Generate the client into it and write the wrapper (steps above).
2. Wire sign-in first (see Auth above) and confirm login, logout and an
   authenticated call work.
3. Add one real read screen (a named view) and one real write against live
   data. No stubs.
4. Document how to run it and the env variables in the README.

## Existing frontends

When the app already has an API layer (fetch calls, axios services, a
GraphQL client, repositories), keep its interface and swap the
implementation behind it to the wrapper, one feature at a time. The
`bootstrapp-migration` skill's plan says which features move first.

## Secrets

`.env.example` documents the variables (API base URL, client id where
applicable); `.env` stays out of git.
