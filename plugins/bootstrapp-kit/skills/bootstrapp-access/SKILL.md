---
name: bootstrapp-access
description: Decide who can do what in a BootstrApp app - profiles (roles), per-class, per-field and per-relation permissions, row constraints such as "only their own records", update and delete constraints such as "everyone reads, only the owner edits", which profiles run each action, sign-in providers and sign-up, the app's users and organizations, and giving an app access to another app's classes. Use when the user talks about roles, permissions, access, visibility, multi-tenant or per-company data, login/sign-up, or inviting users.
license: Proprietary. Copyright (c) 2026 Crochik Software Solutions, LLC. Use requires agreement to its license terms and its prior written authorization; see LICENSE.
---

# Access control in a BootstrApp app

Read the `bootstrapp` skill first for the folder layout and sync. The server
publishes the authoritative reference as the `access-control.md` resource
(`bootstrapp://reference/access-control.md`); read it when a detail below
matters, since **the server's copy wins**.

## The model in six lines

- An app has **profiles** (roles). Each user holds **one profile per app**.
- `init_app` creates the **`Admin`** profile. It always has full access to
  everything (every permission on the classes it adds) and can't be restricted; the app owner has it. Every other
  profile starts with **no access** until it is granted.
- No profile gets more than you (the developer) have on a class; the
  server refuses it. Your apps' classes give you every permission; on a
  class no app owns, `system.*` included (granted with `profileApp`), it's
  your own access there.
- An app that needs platform classes (`User`, `ObjectType`, ...) can start
  its default profile with another profile's access to them:
  `copyAccessFrom` in `app.json` (`init_app`), e.g. a new account's `Admin`
  profile. Sign-ups get that access too until `auth.json` points sign-up at a
  restricted profile.
- `replace_class_access` changes a class whose design permissions give you
  `GrantAccess` (see "Design permissions"), your own apps' classes included.
  Otherwise access to a class no app owns (outside `app.*`,
  `system.*` included) is proposed with `replace_class_access_draft` (same
  arguments) as a class draft, which the user applies in the BootstrApp
  designer.
- Per profile and class: class permissions (`Read`, `Create`, `Update`,
  `Delete`), field permissions (a field can be hidden or read-only),
  relation permissions, **constraints**: row filters such as
  `ownerId Eq {{context "UserId"}}`, and **update/delete constraints**,
  which narrow which of the visible records it may change or delete.
- Per action: the list of profiles that can run it (`Admin` always can).
- Sign-in: which identity providers, whether sign-up is **open** (anyone who
  signs in gets the **signup profile**) or **invite only**.

The backend enforces all of it on every CRUD, filter and action call, so the
client never needs actions "for security". The client should still hide
controls a profile can't use. Action scripts follow the same rules, except a
script saved `elevated`, whose calls inside `session.elevated` ignore the
caller's profile, so it does its own checks; when a profile is denied something only so an action can do it in a
controlled way, that action is elevated (the `bootstrapp-apiscript` skill).
Instead of elevating (running as the account), a script can run as a profile
(`runAsProfile`): a profile no user gets, holding exactly the access the step
needs, is the narrowest way to let an action do what the caller can't.

## Interview before writing anything

Ask, in plain words, and propose defaults:

1. **Who uses the app?** One line per kind of person ("employees submit
   expenses", "managers approve", "finance sees everything"). Each becomes a
   profile, named in PascalCase (`Member`, `Manager`, `Finance`). The app's
   developer already has `Admin`; don't create a profile for them.
2. **What may each see and change, per class?** Fill a small table:
   class × profile → none / read / read-write / full, plus any field that is
   hidden or read-only for someone (salary, internal notes, status that only
   managers set).
3. **Which records?** All of them, only their own, only their organization's,
   by a status, or the ones whose parent they can see ("tasks of the projects
   I'm on", an `Exists` constraint below). "Only their own" needs an owner field on the class
   (`ownerId`, a uuid set to `{{context "UserId"}}`); "their company's" needs
   `organizationId` (`{{context "OrganizationId"}}`). Add the field to the
   class manifest *before* writing the constraint.
   Ask separately **which of those records each may change or delete**:
   "everyone sees the team's tasks, only the owner edits them" or "members
   can't touch a submitted order" is an update constraint, not a row one.
   A multi-tenant app (each customer sees only its own data) makes every
   tenant an organization: every tenant class gets `organizationId` and every
   tenant profile the constraint on it, tenants never use the default
   profile, and onboarding creates the organization and invites the first
   user into it (the tools, or an elevated script with
   `@system.user.createOrganization` + `invite`). Read "Multi-tenant apps" in
   the server's `access-control.md` for the limits.
4. **Which actions** each profile may run.
5. **How do people get in?** Providers (Microsoft, Google, Salesforce,
   GitHub), open sign-up or invite only, and which profile new users get.
   Open sign-up with `Admin` gives strangers full access: always pick a
   restricted signup profile.

Show the resulting table to the user before writing manifests.

## Manifests

All under `bootstrapp/`, each the exact arguments of one tool call
(`appName` comes from `app.json`; `$`-keys are notes). Formats with examples
are in the `bootstrapp` skill's [references/manifests.md](../bootstrapp/references/manifests.md).

| File | Tool | Holds |
|---|---|---|
| `profiles/<Profile>.json` | `add_profile` / `replace_profile` | `profileName`, `description`, `inheritsFrom?` |
| `access/<Profile>/<fullObjectType>.json` | `replace_class_access` | everything one profile has on one class |
| `access/actions/<actionName>.json` | `replace_action_access` | profiles that run the action, besides `Admin` |
| `auth.json` | `replace_app_auth` | providers, sign-up mode, signup profile, tenants, claims |

Rules worth knowing while writing them:

- **One file states the whole access** of a profile on a class; applying it
  replaces what was there. `permissions: []` removes the profile's access.
- **Fields not listed follow the class**: `Read` if the class grants Read,
  `Update` if Update, `SetOnCreate` if Create. List only exceptions:
  `"salary": []` hides it, `"status": ["Read"]` makes it read-only,
  `"approvedBy": ["Read", "SetOnCreate"]` lets it be set only on create.
  `defaultFieldPermissions` changes the default for the unlisted ones.
- **Base-class fields are set on the base class**: write a second access file
  for the base class.
- **A field holding an embedded class needs that class granted too.** A
  `$ref` to an embedded class, an array or dictionary of one, or an inline
  object (stored as the embedded class `<parent>.<property>`, e.g.
  `app.shop.Order.meta`) is read and written with the profile's access to
  the embedded class, not only the field's. Without `Read` on it, reads
  leave the field out; writes, on create *and* update, keep only the
  embedded fields the profile can `SetOnCreate` and drop the rest, with no
  error. So write `access/<Profile>/<embedded class>.json` as well, with
  `ReadWrite` (its `Create` gives the fields `SetOnCreate`) wherever the
  profile edits the object, `ReadOnly` where it only reads it, and the same
  for embedded classes nested inside it. Field permissions hide or lock its
  fields as usual; constraints don't apply to embedded classes. `check`
  warns about a granted field whose embedded class the profile can't read
  or set, and `replace_class_access` says so in its result.
- **Constraints**: operators `Eq, Ne, Gt, Gte, Lt, Lte, In, Nin`, and the
  bitwise `BitsAllSet, BitsAnySet, BitsAnyClear, BitsAllClear` on a number
  field (value: a mask, a number, numbers or `"1, 4"`); values are
  literals or `{{context "Key"}}` (`UserId`, `OrganizationId`, `AccountId`,
  `EntityId`, `ProfileId`, `ClientId`, the lists `AllProfileIds`,
  `AllUserIds`, `AllOrganizationIds`, `AllEntityIds`, and `Claims.<name>`
  from `auth.json`'s `calculatedClaims`). `In`/`Nin` take a list or an `All*`
  key. On a flag field (`BitwiseFlagField`, made in the designer) `Eq`,
  `In`, `Ne`, `Nin` take a set of flags (a mask, flag names, a list or
  `"Read, Update"`) and mean has all / any / not all / none of them; such
  an `Eq` doesn't stamp the field on create. Constraints apply to top-level
  classes only.
- **Or / And groups**: a profile's constraints are ANDed; for "any of
  these" use `{ "operator": "Or", "conditions": [...] }` (`"And"` to nest
  inside an `Or`), no `fieldName` or `value`, at most 4 deep and 50
  conditions. Record sharing, for example: `readerUsers In {{context
  "AllEntityIds"}}` or `readerProfiles In {{context "AllProfileIds"}}` or
  `readerUsers Null` (public). Inside a group, conditions are on the class's
  own fields, with `Null` (empty or missing) and `Exists` (set) on a field;
  `Exists` on a relation can't be inside one. Every field in a group counts
  as constrained, so the profile can't change it (a reader can't add itself
  to `readerUsers`): share through another profile or an action. A group
  stamps nothing on create and a new record isn't checked against it, so set
  the fields (e.g. `readerUsers` to the creator) when creating. It only
  offers alternatives within one profile: the constraints of the profiles it
  inherits from still apply too. Update and delete constraints take groups
  as well.
- **Calculated claims** put values from the user's, their organization's or
  the account's record into the token (`{{Objects.Organization.Name}}`), for
  constraints (`Claims.<name>`) and scripts (`session.getClaim`). Only the
  fields those account-wide classes declare are reachable (list them with
  `get_calculated_claims`); a reference gives only its id, and the app's own
  classes can't be read, so per-user app data stays in app records and a
  constraint or `Exists` on them. Platform claims (`sub`, `role`, `pi_*`,
  `mcp_*`, ...) can't be calculated. A change reaches a user at their next
  sign in or token refresh.
- **`Exists` follows a relation**: `{ "fieldName": "Project",
  "operator": "Exists" }` (no value) shows a task only when its project
  exists and the profile can see it, so the project's constraints decide.
  `fieldName` is a relation name: a string foreign key creates one named
  by its `relationName`, or, without one, after the referenced class
  without its namespace (`Project` for `app.tasks.Project`). When two
  reach classes with the same name, or the name is taken, it is the field
  without `Id` (`project`), then with a `Relation` suffix. A relation never
  has dots and never matches a field or another relation of the class, its
  base classes or the classes extending it (ignoring case): the server
  refuses such a `relationName`, and a property named like an existing
  relation. `check` prints the names it expects. A class
  added before that rule keeps names like `app.tasks.Project` until it is
  replaced (`get_class_access` shows the current ones); re-apply its
  manifest with `replace_object_class` first, which renames them and moves
  their access along. The profile needs `Read` on the relation and on the related
  class. Update and delete constraints take it too (edit a task only when
  its project is visible); writes check it by loading the record first, and
  `updateMany` then goes one record at a time. Writes don't check the
  reference, so make
  `projectId` `["Read", "SetOnCreate"]` and create through an action when a
  member must not file tasks into projects they can't see. Loading one
  record by id checks only the first relation of a chain; lists check all.
- **An `Eq` constraint also stamps the field on create**: `ownerId Eq
  {{context "UserId"}}` limits the profile to its records *and* fills
  `ownerId` on the records it creates. The client doesn't send it. The
  profile also can't change a field its row constraints test, so it can't
  move a record to another owner or organization: an update (or CSV
  import) that tries just drops that change, with no error, and saves the
  rest; `updateMany` still refuses an operation on such a field.
- **Update and delete constraints** (`updateConstraints`,
  `deleteConstraints`) narrow, within what the profile sees, which records it
  may update and delete. A delete must match the row, update *and* delete
  constraints. They need the `Update`/`Delete` permission (they never grant
  it), take top-level fields (or `Exists` on a relation) only, and stamp
  nothing on create.
- **They test the record as stored, before the change**, not the new values.
  A profile that can update `ownerId` can give the record away, and one that
  can update `status` can move it out of a `status Eq Draft` constraint (fine
  for "submit locks it"). Make the fields they test read-only with
  `fieldPermissions` when that must not happen. With an update constraint
  on `ownerId` and no row constraint, nothing stamps the owner: the client
  sends it (`["Read", "SetOnCreate"]`) or a create action sets it from
  `@system.session`.
- **Inheritance is first match, constraints are AND.** For a profile with
  `inheritsFrom: [A, B]`, each class, field and relation permission comes
  from the first of [profile, A, B] that has an entry, without merging; the
  constraints (row, update, delete) of all three apply together. So a `Manager` inheriting from a
  constrained `Member` is still constrained; give `Manager` its own access
  file for that class instead of relying on inheritance there.

`bootstrapp-state.mjs check` validates all of this offline (unknown
permissions, fields, operators, context keys, profiles; `Admin` misuse;
embedded classes a granted field needs).

## Applying

Through the normal sync (`bootstrapp` skill). `plan` orders the calls:
profiles, classes, class access, actions, action access, scripts, auth.
After a class is replaced, its access files show as `recheck` and are applied
again: new fields would otherwise be hidden from every profile but `Admin`.

To see what the backend has: `get_profiles`, `get_class_access`,
`get_actions` (its `profiles` list), `get_app_auth`. Use them to adopt an
app whose access was set elsewhere, writing what they return into manifests.

Removing things is not a manifest change, because deleting a file does
nothing on the server. Confirm with the user, then call `remove_class_access`
or `remove_profile` (`reassignUsersTo` when the profile has users) and delete
the file and its `applied.json` entry.

For a deployed web client, also allow its origin (`add_oidc_client_origin`)
and redirect URL (`add_oidc_client_redirect`).

## Classes from another app

An app can use classes it doesn't own: another of the developer's apps'
classes, or classes no app owns (`system.*`, or created outside the MCP
server). The app that uses them holds the grant, in its own `access/`
folder, with `"profileApp": "<this app>"` (format in
[references/manifests.md](../bootstrapp/references/manifests.md)):

- A class no app owns gets access through a class draft: `plan` sends
  its access file as `replace_class_access_draft`, the user applies it in the
  designer, and it's recorded once `get_class_drafts` no longer lists it.
  The change is added to your pending draft for that class, and
  `update_class_draft` adds to the same draft; a later `replace_class_draft`
  starts again from the stored class, so send that first and the access
  after. When `get_class_design_access`
  shows `GrantAccess` in `yours`, `replace_class_access` with the same
  arguments applies it at once instead (ask the user which they want; `plan`
  still lists the draft call).

- Grant **`Admin` first**. `generate_platform_definitions`,
  `generate_openapi_spec` and script validation include every class the
  app's `Admin` profile can create, read or update, whatever its namespace
  (scripts elevated to the account are checked with the account's access,
  ones run as a profile with that profile's),
  and `Admin` has no access to a class it doesn't own until granted. Then
  grant each restricted profile that needs it.
- Regenerate `platform.d.ts` and the OpenAPI spec after the grant; read the
  class with `get_object_class(fullObjectType, appName: "<this app>")`.
  Discover it first: `get_object_classes(namespace)` lists other apps'
  classes, and an account admin can list namespaces outside `app.*`.
- Only an account admin can share a class, and must own both apps. The
  server refuses a class whose records aren't limited to the account. The
  grant is stored on the class, so the owning app's
  `get_class_access` shows it under `otherEntries` with `app` and `profile`.
- Ask the user before granting: the other app's records become visible to
  this app's users, as far as the grant allows. Prefer `ReadOnly`, and hide
  fields this app doesn't need.
- Constraints can't be added to a class created outside the MCP server that
  has none: its first one would replace the platform's default record filter
  for every user of the class. Such a class may also grant access by role
  (`otherEntries`), which applies to this app's users too.
- Actions of that class: `access/actions/<actionName>.json` with
  `profileApp`, listing this app's profiles (`Admin` included).
- Scripts can import the class's module. An elevated script (or a shared
  script it calls) ignores the grant and reaches every record of the class.

## Design permissions

Who may change a class (its definition, actions, flow) is separate from who
may use its records: each class's design permissions, entries keyed like
record permissions (profile, user, organization or role) and resolved the
same way, first match on your own sign-in (usually your MCP profile).

- Flags: `Class` (`replace_object_class`, `set_class_full_text_search`,
  `set_class_aliases`, the class's saved views, which account admins may change too),
  `GrantAccess` (`replace_/remove_class_access`, `replace_action_access`, up to
  your own access), `GrantDesign` (change these entries, up to your own),
  `ActionScripts` (actions and their scripts), `ClassEvents` (event scripts,
  together with `Elevated`, since they run as the account or a profile),
  `Elevated` (a script that runs elevated or as a profile, even a code-only
  change), `Steps` (other flow steps), `All`. Every change to an existing
  class checks them, in the MCP tools and in the designer (Apply, flow
  builder). A class with no entries allows nobody.
- Owning an app gives nothing special except adding classes to it:
  `add_object_class` gives your MCP sign-in's profile `All` on the new class.
  Older app classes were given to their owners' MCP profiles once by the
  platform. If a tool says the design permissions don't give you a flag on
  your own app's class, someone with `GrantDesign` there grants it.
- Every flag also needs Read and Update on the `ObjectType` class (write
  access to classes), and the class has to be within that access's
  constraints (an account can limit you to some namespaces). Account admins
  get nothing special.
- Reading a class's actions, event scripts or flow takes owning its app or
  any design permission on it.
- `get_class_design_access(fullObjectType)` shows the entries and yours;
  `replace_class_design_access(fullObjectType, permissions, grantee?, kind?)`
  sets one (`grantee` left out = your own sign-in's profile; `permissions: []`
  removes it). Changing who may design a class is account-wide and outside
  the app record: confirm with the user first, and don't keep it in
  `bootstrapp/`.
- On existing classes the first entries are set outside the MCP server
  (the `DesignRBAC` field of the `ObjectType` records, e.g. by a new
  account's `Designer` profile). Class drafts never carry them.

## Script access

Scripts (shared, action and class event scripts) are records of the class
`openapi.AppScript`, so who may write them is that class's record access:
Create to add one, Update to change one, Delete to delete one, and the
stored script within its constraints and update / delete constraints (e.g.
`Name` starting with `app.<app>.` keeps a developer to one app). It comes on
top of owning the app and the class's design permissions. It is set by an
account admin on that class, not by the kit: don't change it unasked.

## Users and organizations

People are data, not design, so there are no manifests for them. Users and
organizations belong to the app's account, which the developer's other apps
share.

| Tool | Use |
|---|---|
| `get_users` | Who has access: id, profile, organization, active or invited |
| `invite_user` | Give an email a profile by creating an invitation, even if the account already has users with that email (no email is sent, so tell the user to share the app's URL) |
| `assign_user_profile` | Change someone's profile |
| `remove_user_access` | Take the app away (the user stays in the account) |
| `get_organizations`, `add_organization`, `set_user_organization` | Group users, which `{{context "OrganizationId"}}` constraints use |
| `set_organization_primary_user` | Pick one of an organization's users as its primary user (`get_organizations` shows it). Only when it has none yet, by the current primary user, or by an admin |

One email can belong to several users: the developer's own admin user and
a tenant user, or the same person in two organizations. `invite_user`
always creates a new invitation and the person picks which user to be when
they sign in; it refuses only when one of them already has the app in the
same organization (use `assign_user_profile` for that one). When an email
matches more than one user of the app, pass the `id` from `get_users` as
`userId` to the other user tools.

Admin users can't belong to an organization: `set_user_organization` and
`@system.user.invite(..., organization)` refuse them. To give an admin a
tenant login, use `invite_user` with their email and the organization;
that makes a separate user.

These change who can get into a real app: **confirm each call with the user**,
naming the person and the profile. Changes apply from the person's next sign
in. Invite-only apps need an invitation for everyone, including testers.

Only the app's owner can use the access, auth and user tools; anyone else
gets an error saying so. Like every app tool, they also need the user's
developer access (see the `bootstrapp` skill).

When the app itself must do this (a sign-up action that creates the
customer's organization and invites its first user), an action script can:
`@system.user` has `getOrganizations`, `createOrganization`,
`updateOrganization`, `setOrganizationPrimaryUser(organization, user?)`
and `invite(email, profile, name?, organization?)`. The primary user rule
is checked on the caller, even in an elevated script.
They need the caller's permission on users and organizations, so they are
usually elevated scripts that check the caller first (see the
bootstrapp-apiscript skill).

## Checking it works

Sign in to the client as a test user with each restricted profile (invite a
second address) and try one read and one write that should succeed and one
that should fail. A spec generated with `generate_openapi_spec` reflects
the default `Admin` profile's (full) access unless `profileId` names a
restricted profile (its own grants only, not what it `inheritsFrom`).
`invoke_action` with `profileName` tries an action with a restricted
profile's access without signing in as someone else. Users without
developer access can list and run the actions their profile was granted
with `list_object_actions` / `run_object_action`; through the MCP server
that is the profile they were given for it (their `MCP` profile), not their
app profile. That profile also says what they may do on the MCP server, with a
claim a platform administrator sets on it (`profile_mcp_bootstrapp`):
running actions and writing records needs
`write` or `developer`. With `readonly` the user only reads, whatever the
profile grants, so a read-only MCP user needs no per-class changes. Without
the claim the server refuses them.
